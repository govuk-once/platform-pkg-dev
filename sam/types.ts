export interface SharedAssetCachedS3 {
  bucketName: string;
  objectKey: string;
}

export interface LocalResourceTable {
  type: 'table';
  localName: string;
  keySchema: { AttributeName: string; KeyType: 'HASH' | 'RANGE' }[];
  attributeDefinitions: {
    AttributeName: string;
    AttributeType: 'S' | 'N' | 'B';
  }[];
  ttlAttribute?: string;
}

export interface LocalResourceSQSQueue {
  type: 'sqs-queue';
  logicalId: string;
  localName: string;
}

export interface LocalResourceKinesisStream {
  type: 'kinesis-stream';
  localName: string;
  shardCount: number;
}

export type LocalResourceSharedEnv = Record<string, string>;

/**
 * `sam:migrator` metadata: a Lambda `dev sam:start` invokes once, after the local
 * databases are up and before the API starts (and `dev sam:migrate` re-runs).
 * A NodejsFunction runs from its own entry; give any other Lambda
 * `sam:source-entry` too. `true` takes the defaults.
 *
 *   migrator.node.addMetadata('sam:migrator', {
 *     environment: { DB_HOST: 'sam-dsql-emulator' },
 *   });
 */
export interface SamMigratorOptions {
  /** The event it is invoked with (default: {}). */
  readonly event?: unknown;
  /** Lower runs first (default 0); ties run by logical id. */
  readonly order?: number;
  /**
   * Local-only environment, set on top of the function's own. SAM_LOCAL synths
   * only - a deploy never sees these.
   */
  readonly environment?: Readonly<Record<string, string>>;
}
