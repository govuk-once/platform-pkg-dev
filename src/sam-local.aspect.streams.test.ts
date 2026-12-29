import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Aspects, Stack } from 'aws-cdk-lib';
import { Stream, StreamMode } from 'aws-cdk-lib/aws-kinesis';
import {
  ApplicationLogLevel,
  Code,
  Function as LambdaFunction,
  LoggingFormat,
  Runtime,
} from 'aws-cdk-lib/aws-lambda';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMLocalAspect } from '../sam/sam-local.aspect.js';

let repo: string;

beforeEach(() => {
  vi.stubEnv('SAM_LOCAL', 'true');
  repo = mkdtempSync(join(tmpdir(), 'dev-sam-streams-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});

type Template = {
  Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
};

function synth(build: (stack: Stack) => void): { template: Template; manifest: unknown[] } {
  const outdir = join(repo, 'cdk.out');
  const app = new App({ outdir, context: { 'aws:cdk:bundling-stacks': [] } });
  build(new Stack(app, 'CdcStack'));
  Aspects.of(app).add(new SAMLocalAspect(app, { repoRoot: repo }));
  const template = app.synth().getStackByName('CdcStack').template as Template;
  const manifest = readFileSync(join(outdir, 'local-resources.json'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
  return { template, manifest };
}

const byType = (template: Template, type: string) =>
  Object.entries(template.Resources).filter(([, r]) => r.Type === type);

describe('SAMLocalAspect and Kinesis streams', () => {
  it('names each stream by its logical id and has init-local-resources create it', () => {
    const { template, manifest } = synth((stack) => {
      new Stream(stack, 'CdcStream', { shardCount: 2 });
      new Stream(stack, 'OnDemand', { streamMode: StreamMode.ON_DEMAND });
    });

    const streams = byType(template, 'AWS::Kinesis::Stream');
    for (const [id, stream] of streams) expect(stream.Properties['Name']).toBe(id);
    const [cdcId] = streams.find(([id]) => id.startsWith('CdcStream')) ?? [];
    const [onDemandId] = streams.find(([id]) => id.startsWith('OnDemand')) ?? [];
    expect(manifest).toEqual(
      expect.arrayContaining([
        { type: 'kinesis-stream', localName: cdcId, shardCount: 2 },
        // On-demand streams have no shard count; one is plenty locally.
        { type: 'kinesis-stream', localName: onDemandId, shardCount: 1 },
      ]),
    );
  });

  it("points each function's Kinesis client at LocalStack", () => {
    const { template } = synth((stack) => {
      new Stream(stack, 'CdcStream');
      const fn = new LambdaFunction(stack, 'CdcHandler', {
        runtime: Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: Code.fromInline('exports.handler = async () => ({})'),
      });
      fn.node.addMetadata('sam:source-entry', 'src/events/cdc/cdc.handler.ts');
    });

    const [[, fn] = []] = byType(template, 'AWS::Lambda::Function');
    expect(fn?.Properties['Environment']).toMatchObject({
      Variables: {
        AWS_ENDPOINT_URL_KINESIS: 'http://localstack:4566',
        // Readable local logs, pretty-printed.
        POWERTOOLS_DEV: 'true',
      },
    });
    // TZ is a Lambda reserved key, which CloudFormation refuses in Environment.
    expect(fn?.Properties['Environment']).not.toMatchObject({
      Variables: { TZ: expect.anything() },
    });
  });

  it('logs text locally, keeping the application log level for Powertools', () => {
    const { template } = synth((stack) => {
      new Stream(stack, 'CdcStream');
      const fn = new LambdaFunction(stack, 'CdcHandler', {
        runtime: Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: Code.fromInline('exports.handler = async () => ({})'),
        loggingFormat: LoggingFormat.JSON,
        applicationLogLevelV2: ApplicationLogLevel.DEBUG,
      });
      fn.node.addMetadata('sam:source-entry', 'src/events/cdc/cdc.handler.ts');
    });

    const [[, fn] = []] = byType(template, 'AWS::Lambda::Function');
    // JSON format would wrap each pretty-printed entry in an escaped string.
    expect(fn?.Properties['LoggingConfig']).toBeUndefined();
    expect(fn?.Properties['Environment']).toMatchObject({
      Variables: { POWERTOOLS_LOG_LEVEL: 'DEBUG' },
    });
  });
});
