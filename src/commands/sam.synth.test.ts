import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  step: vi.fn(),
  warn: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info } from '../lib/log.js';
import { SAM_USAGE, runSamSynth } from './sam.js';

let root: string;

/**
 * A stand-in for the CDK CLI: writes the two stack templates a SAM app would
 * synthesise into the -o directory - an API Lambda wrapped by the SAM aspect
 * (TARGET_HANDLER) with a queue it sends to, and a second stack - recording
 * the SAM_LOCAL it was run with.
 */
function fakeCdk(): void {
  const bin = join(root, 'node_modules', '.bin', 'cdk');
  mkdirSync(join(bin, '..'), { recursive: true });
  const api = {
    Resources: {
      WorkQueue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'work' } },
      ApiFn: {
        Type: 'AWS::Lambda::Function',
        Properties: {
          Handler: '.sam/wrapper.handler',
          Environment: {
            Variables: {
              TARGET_HANDLER: 'src/sam/api.handler.ts',
              QUEUE_URL: { Ref: 'WorkQueue' },
            },
          },
        },
        Metadata: { 'aws:asset:path': 'asset.wrapper' },
      },
    },
    Outputs: { Url: { Value: 'x' } },
  };
  const other = { Resources: { OtherTable: { Type: 'AWS::DynamoDB::Table' } } };
  writeFileSync(
    bin,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs'); const path = require('node:path');",
      "const out = process.argv[process.argv.indexOf('-o') + 1];",
      'fs.mkdirSync(out, { recursive: true });',
      `const api = ${JSON.stringify(api)};`,
      'api.Metadata = { samLocal: process.env.SAM_LOCAL, repoRoot: process.env.SAM_REPO_ROOT };',
      "fs.writeFileSync(path.join(out, 'ApiStack.template.json'), JSON.stringify(api));",
      `fs.writeFileSync(path.join(out, 'OtherStack.template.json'), ${JSON.stringify(JSON.stringify(other))});`,
      '',
    ].join('\n'),
  );
  chmodSync(bin, 0o755);
}

const template = (file: string) =>
  JSON.parse(readFileSync(join(root, 'cdk', '.aws-sam', file), 'utf8')) as {
    Resources: Record<
      string,
      { Properties?: Record<string, unknown>; Metadata?: Record<string, unknown> }
    >;
    Metadata?: Record<string, unknown>;
  };

beforeEach(() => {
  vi.clearAllMocks();
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dev-sam-synth-')));
  mkdirSync(join(root, 'cdk'), { recursive: true });
  mkdirSync(join(root, 'src', 'sam'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'src', 'package.json'), '{}');
  writeFileSync(
    join(root, 'src', 'sam', 'api.handler.ts'),
    "export const handler = async () => ({ statusCode: 200, body: 'ok' });\n",
  );
  fakeCdk();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('runSamSynth', () => {
  it('prints its usage for --help', async () => {
    expect(await runSamSynth(['--help'], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(SAM_USAGE);
  });

  it('synthesises with SAM_LOCAL, points SDK refs at LocalStack and merges the stacks', async () => {
    expect(await runSamSynth([], { cwd: root })).toBe(0);

    const api = template('ApiStack.template.json');
    expect(api.Metadata).toEqual({ samLocal: 'true', repoRoot: root });
    expect(api.Resources['ApiFn']?.Properties?.['Environment']).toMatchObject({
      Variables: { QUEUE_URL: 'http://localstack:4566/000000000000/work' },
    });
    // Hot reload: still the wrapper, bundling on each request.
    expect(api.Resources['ApiFn']?.Properties?.['Handler']).toBe('.sam/wrapper.handler');

    const combined = template('sam-combined.template.json');
    expect(Object.keys(combined.Resources).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'ApiFn',
      'OtherTable',
      'WorkQueue',
    ]);
  });

  it('with --built, bundles each Lambda once and points the template at the bundle', async () => {
    expect(await runSamSynth(['--built'], { cwd: root })).toBe(0);

    const fn = template('ApiStack.template.json').Resources['ApiFn'];
    expect(fn?.Properties?.['Handler']).toBe('index.handler');
    expect(fn?.Metadata?.['aws:asset:path']).toBe(join('built', 'ApiFn'));
    expect(existsSync(join(root, 'cdk', '.aws-sam', 'built', 'ApiFn', 'index.js'))).toBe(true);
    // The merged template serves the built Lambda too.
    expect(template('sam-combined.template.json').Resources['ApiFn']?.Properties?.['Handler']).toBe(
      'index.handler',
    );
  });

  it('fails without a CDK directory', async () => {
    rmSync(join(root, 'cdk'), { recursive: true });
    await expect(runSamSynth([], { cwd: root })).rejects.toThrow('cdk/ does not exist');
  });
});
