import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

import type { IConstruct } from 'constructs';
import { Construct } from 'constructs';
import { type IAspect, type App, AssetHashType, DockerImage, Stack } from 'aws-cdk-lib';
import { Code, Function as LambdaFunction, type CfnFunction } from 'aws-cdk-lib/aws-lambda';
import type { Asset } from 'aws-cdk-lib/aws-s3-assets';
import { type CfnTable, Table } from 'aws-cdk-lib/aws-dynamodb';
import { type CfnQueue, Queue } from 'aws-cdk-lib/aws-sqs';
import { type CfnStream, Stream } from 'aws-cdk-lib/aws-kinesis';
import { type CfnKey, Key } from 'aws-cdk-lib/aws-kms';

import type {
  LocalResourceTable,
  SharedAssetCachedS3,
  LocalResourceSharedEnv,
  SamMigratorOptions,
  LocalResourceKinesisStream,
} from './types.js';

const WRAPPER_SCOPE_ID = 'SAMWrapperCode';
const __compiledDir = path.dirname(fileURLToPath(import.meta.url));
// The raw sam/ files (wrapper.mjs): beside this file when it runs from source,
// two levels up from the compiled dist/sam/.
const __samDir = fs.existsSync(path.join(__compiledDir, 'wrapper.mjs'))
  ? __compiledDir
  : path.resolve(__compiledDir, '../../sam');

const ASSET_EXCLUDES = [
  '.git',
  '.github',
  '.nx',
  'build',
  'dist',
  'coverage',
  'cdk.out',
  '.aws-sam',
  'sam/.aws-sam',
  'e2e',
  'performance',
  'docs',
  '**/*.test.ts',
  '**/*.unit.test.ts',
  'sam/tests',
];

export class SAMLocalAspect implements IAspect {
  private sharedEnv: LocalResourceSharedEnv;
  private sharedCode!: Code;
  private manifestOut: string;
  private sharedAssetCachedS3?: SharedAssetCachedS3;
  private assetPath?: string;
  private collectedTables: LocalResourceTable[] = [];
  private collectedQueues: Map<string, string> = new Map();
  private collectedStreams: LocalResourceKinesisStream[] = [];
  private collectedDsqlSchemas: { type: 'dsql-table'; localName: string; schemaSql: string }[] = [];
  private collectedKeys: { type: 'kms-key'; localName: string }[] = [];
  private repoRoot: string;
  private wrapperHandler: string;

  constructor(app: App, props: { sharedEnv?: LocalResourceSharedEnv; repoRoot?: string } = {}) {
    this.sharedEnv = props.sharedEnv ?? {};
    this.repoRoot = props.repoRoot ?? process.env['SAM_REPO_ROOT'] ?? process.cwd();
    this.manifestOut = path.join(app.assetOutdir, 'local-resources.json');
    this.wrapperHandler = this.ensureShortWrapperPath();
    this.createSharedCode();

    app.node.addValidation({
      validate: () => {
        this.writeManifest();
        this.rewriteQueueUrls(app);
        return [];
      },
    });
  }

  visit(node: IConstruct): void {
    if (process.env['SAM_LOCAL'] !== 'true') return;

    if (node instanceof LambdaFunction) {
      // SAM's Lambda images run on Docker's own architecture; an arm64 function
      // does not run under the x86_64 Linux VM SAM uses, so locally every
      // function takes the default.
      (node.node.defaultChild as CfnFunction).addPropertyDeletionOverride('Architectures');
      this.wrapLambda(node);
    }

    if (node instanceof Table) {
      this.collectTable(node);
    }

    if (node instanceof Key) {
      const cfn = node.node.defaultChild as CfnKey;
      this.collectedKeys.push({ type: 'kms-key', localName: Stack.of(cfn).getLogicalId(cfn) });
    }

    if (node instanceof Queue) {
      this.collectQueue(node);
    }

    if (node instanceof Stream) {
      this.collectStream(node);
    }
  }

  private ensureShortWrapperPath(): string {
    const wrapperSrc = path.join(__samDir, 'wrapper.mjs');
    const shortDir = path.join(this.repoRoot, '.sam');
    const shortPath = path.join(shortDir, 'wrapper.mjs');

    fs.mkdirSync(shortDir, { recursive: true });
    fs.copyFileSync(wrapperSrc, shortPath);

    return '.sam/wrapper.handler';
  }

  private writeManifest(): void {
    const resources: unknown[] = [
      ...this.collectedTables,
      ...this.collectedDsqlSchemas,
      ...this.collectedKeys,
      ...this.collectedStreams,
      ...[...this.collectedQueues.entries()].map(([, url]) => ({
        type: 'sqs-queue' as const,
        // oxlint-disable-next-line typescript/no-non-null-assertion
        localName: url.slice(url.lastIndexOf('/') + 1),
      })),
    ];
    if (resources.length === 0) return;
    const lines = resources.map((r) => JSON.stringify(r));
    fs.writeFileSync(this.manifestOut, lines.join('\n'));
  }

  private createSharedCode() {
    if (!this.sharedCode) {
      const root = this.repoRoot;
      this.sharedCode = Code.fromAsset(root, {
        exclude: ASSET_EXCLUDES,
        assetHash: 'sam-local-dev-v1',
        assetHashType: AssetHashType.CUSTOM,
        bundling: {
          image: DockerImage.fromRegistry('busybox'),
          local: {
            tryBundle(outputDir: string): boolean {
              fs.rmSync(outputDir, { recursive: true, force: true });
              fs.symlinkSync(root, outputDir, 'dir');
              return true;
            },
          },
        },
      });
    }
  }

  private collectTable(node: Table) {
    const cfn = node.node.defaultChild as CfnTable;
    const stack = Stack.of(cfn);
    const keySchema = (cfn.keySchema as { attributeName: string; keyType: string }[]).map((k) => ({
      AttributeName: k.attributeName,
      KeyType: k.keyType as 'HASH' | 'RANGE',
    }));
    const attributeDefinitions = (
      cfn.attributeDefinitions as { attributeName: string; attributeType: string }[]
    ).map((k) => ({
      AttributeName: k.attributeName,
      AttributeType: k.attributeType as 'S' | 'N' | 'B',
    }));
    const ttlSpec = cfn.timeToLiveSpecification as
      | { enabled?: boolean; attributeName?: string }
      | undefined;
    const localName = stack.getLogicalId(cfn);
    const ttlAttribute = ttlSpec?.enabled ? ttlSpec.attributeName : undefined;
    const table: LocalResourceTable = {
      type: 'table',
      localName,
      keySchema,
      attributeDefinitions,
      ...(ttlAttribute !== undefined ? { ttlAttribute } : {}),
    };

    this.collectedTables.push(table);
    cfn.addPropertyOverride('TableName', localName);
  }

  private rewriteQueueUrls(_app: App): void {
    // Queue URL rewriting is handled post-synth in the template merge step,
    // because CDK tokens are opaque during synthesis and SAM resolves
    // {Ref: QueueLogicalId} to just the logical ID (not a URL).
  }

  /** A Kinesis stream, named by its logical id locally, created by init-local-resources. */
  private collectStream(node: Stream) {
    const cfn = node.node.defaultChild as CfnStream;
    const localName = Stack.of(cfn).getLogicalId(cfn);
    cfn.addPropertyOverride('Name', localName);
    // On-demand streams have no shard count; one shard is plenty locally.
    const shardCount = typeof cfn.shardCount === 'number' ? cfn.shardCount : 1;
    this.collectedStreams.push({ type: 'kinesis-stream', localName, shardCount });
  }

  private collectQueue(node: Queue) {
    const cfn = node.node.defaultChild as CfnQueue;
    const stack = Stack.of(cfn);
    const localName = stack.getLogicalId(cfn);
    cfn.addPropertyOverride('QueueName', localName);
    this.collectedQueues.set(node.queueUrl, `http://localstack:4566/000000000000/${localName}`);
  }

  private wrapLambda(node: LambdaFunction) {
    // An explicit sam:source-entry wins; otherwise a NodejsFunction's own entry,
    // recorded by capture-entries as it was constructed.
    const entry =
      node.node.metadata.find((m) => m.type === 'sam:source-entry')?.data ??
      node.node.metadata.find((m) => m.type === 'sam:nodejs-entry')?.data;

    if (typeof entry !== 'string' || entry === '') return;
    const samSourceEntry = this.repoRelative(entry, node);

    const cfn = node.node.defaultChild as CfnFunction;
    const s3 = this.getSharedS3(Stack.of(node));
    const assetPath = this.getWrapperAssetPath(Stack.of(node));
    // Locally the runtime logs text: in JSON format it wraps each console line,
    // Powertools' pretty-printed entries included, in an escaped JSON string.
    // Its application log level carries over as Powertools' own.
    const logLevel = (cfn.loggingConfig as CfnFunction.LoggingConfigProperty | undefined)
      ?.applicationLogLevel;
    cfn.addPropertyDeletionOverride('LoggingConfig');
    const env: Record<string, string> = {
      // Local defaults a package's sharedEnv can override: Powertools' dev mode
      // pretty-prints each log entry across lines, readable in the sam:start
      // terminal. (TZ, reserved by Lambda and refused by CloudFormation, is set
      // inside the function instead - see wrapper.mjs and lambda-build.ts.)
      POWERTOOLS_DEV: 'true',
      ...(typeof logLevel === 'string' ? { POWERTOOLS_LOG_LEVEL: logLevel } : {}),
      ...this.sharedEnv,
      TARGET_HANDLER: samSourceEntry,
      AWS_ENDPOINT_URL_DYNAMODB: 'http://localstack:4566',
      AWS_ENDPOINT_URL_SQS: 'http://localstack:4566',
      AWS_ENDPOINT_URL_S3: 'http://localstack:4566',
      AWS_ENDPOINT_URL_KMS: 'http://localstack:4566',
      AWS_ENDPOINT_URL_KINESIS: 'http://localstack:4566',
      DSQL_LOCAL_ENDPOINT: 'sam-dsql-emulator',
    };

    const schemaSql = node.node.metadata.find((m) => m.type === 'sam:dsql-schema')?.data;
    if (typeof schemaSql === 'string') {
      this.collectedDsqlSchemas.push({
        type: 'dsql-table',
        localName: Stack.of(node).getLogicalId(cfn),
        schemaSql,
      });
    }

    const migratorData = node.node.metadata.find((m) => m.type === 'sam:migrator')?.data as
      | SamMigratorOptions
      | true
      | undefined;
    const migrator =
      migratorData === undefined ? undefined : migratorData === true ? {} : migratorData;
    Object.assign(env, migrator?.environment);

    cfn.addPropertyOverride('Handler', this.wrapperHandler);
    // The first request bundles the handler, which alone can outlast the 3s default.
    // A migrator gets longer: it runs every migration in one invoke.
    cfn.addPropertyOverride(
      'Timeout',
      Math.max(cfn.timeout ?? 3, migrator === undefined ? 30 : 900),
    );
    cfn.addPropertyOverride('Code', {
      S3Bucket: s3.bucketName,
      S3Key: s3.objectKey,
    });
    for (const [key, value] of Object.entries(env)) {
      cfn.addPropertyOverride(`Environment.Variables.${key}`, value);
    }
    cfn.cfnOptions.metadata = {
      ...cfn.cfnOptions.metadata,
      'aws:asset:path': assetPath,
      'aws:asset:property': 'Code',
      // Read back from the template by `dev sam:start` / `dev sam:migrate`.
      ...(migrator === undefined
        ? {}
        : { 'sam:migrator': { event: migrator.event ?? {}, order: migrator.order ?? 0 } }),
    };
  }

  /**
   * The handler's path from the repo root, which is what the container mounts as
   * /var/task: an absolute entry (e.g. path.join(REPO_ROOT, ...)) has the repo
   * root stripped; a relative one is already from it.
   */
  private repoRelative(entry: string, node: LambdaFunction): string {
    if (!path.isAbsolute(entry)) return entry;
    // Real paths on both sides, so a symlinked checkout (or macOS's /var ->
    // /private/var) does not look like a file outside the repo.
    const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
    const relative = path.relative(real(this.repoRoot), real(entry));
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(
        `${node.node.path}: handler ${entry} is outside the repo root ${this.repoRoot}, so the SAM container cannot see it.`,
      );
    }
    return relative.split(path.sep).join('/');
  }

  private getWrapperAssetPath(stack: Stack) {
    if (this.assetPath) return this.assetPath;

    const scope =
      stack.node.tryFindChild(WRAPPER_SCOPE_ID) ?? new Construct(stack, WRAPPER_SCOPE_ID);

    const asset = scope.node.tryFindChild('Code') as Asset | undefined;
    if (!asset) throw new Error('Missing Code asset');

    this.assetPath = `asset.${asset.assetHash}`;
    return this.assetPath;
  }

  private getSharedS3(stack: Stack) {
    if (this.sharedAssetCachedS3) return this.sharedAssetCachedS3;

    const scope =
      stack.node.tryFindChild(WRAPPER_SCOPE_ID) ?? new Construct(stack, WRAPPER_SCOPE_ID);

    const bound = this.sharedCode.bind(scope);
    if (!bound.s3Location) throw new Error('S3 location does not exist in bound code');

    this.sharedAssetCachedS3 = bound.s3Location;
    return this.sharedAssetCachedS3;
  }
}
