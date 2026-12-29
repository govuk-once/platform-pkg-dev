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
import { delimiter, join } from 'node:path';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBin } from '../lib/testing/fake-bin.js';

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

import { info, warn } from '../lib/log.js';
import { SAM_USAGE, runSamMigrate, runSamStart } from './sam.js';

let root: string;

/** A port nothing is listening on. */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === 'object' && address !== null ? address.port : 0),
      );
    });
  });
let bin: string;

/** A Lambda the SAM aspect wrapped, optionally marked as a migrator. */
const lambda = (migrator?: Record<string, unknown>) => ({
  Type: 'AWS::Lambda::Function',
  Properties: {
    Handler: '.sam/wrapper.handler',
    Environment: { Variables: { TARGET_HANDLER: 'src/sam/api.handler.ts' } },
  },
  Metadata: { 'aws:asset:path': 'asset.wrapper', ...(migrator && { 'sam:migrator': migrator }) },
});

/** Stand-in CDK CLI: writes one stack template, recording the env it ran with. */
function fakeCdk(resources: Record<string, unknown>): void {
  const path = join(root, 'node_modules', '.bin', 'cdk');
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(
    path,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs'); const path = require('node:path');",
      "const out = process.argv[process.argv.indexOf('-o') + 1];",
      'fs.mkdirSync(out, { recursive: true });',
      `const tpl = { Resources: ${JSON.stringify(resources)} };`,
      'tpl.Metadata = { region: process.env.AWS_DEFAULT_REGION, awsRegion: process.env.AWS_REGION };',
      "fs.writeFileSync(path.join(out, 'AppStack.template.json'), JSON.stringify(tpl));",
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
}

/**
 * Stand-in SAM CLI on PATH. `local invoke` answers with FAKE_SAM_RESPONSE (a
 * Lambda response) and FAKE_SAM_STATUS; every call is logged with its event file.
 */
function fakeSam(): () => { args: string[]; event?: unknown }[] {
  const log = join(bin, 'sam.calls.json');
  const path = join(bin, 'sam');
  writeFileSync(
    path,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      `const log = ${JSON.stringify(log)};`,
      "if (args[0] === '--version') { console.log('SAM CLI, version 1.0.0'); process.exit(0); }",
      "const e = args.indexOf('--event');",
      "const event = e === -1 ? undefined : JSON.parse(fs.readFileSync(args[e + 1], 'utf8'));",
      "const calls = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];",
      'calls.push({ args, event });',
      'fs.writeFileSync(log, JSON.stringify(calls));',
      "if (args[1] === 'invoke') console.log(process.env.FAKE_SAM_RESPONSE ?? '{\"applied\":1}');",
      "process.exit(Number(process.env.FAKE_SAM_STATUS ?? '0'));",
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
  return () => (existsSync(log) ? (JSON.parse(readFileSync(log, 'utf8')) as never) : []);
}

beforeEach(async () => {
  vi.clearAllMocks();
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dev-sam-start-')));
  bin = join(root, 'path-bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'cdk'));
  mkdirSync(join(root, 'src', 'sam'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'src', 'package.json'), '{}');
  writeFileSync(
    join(root, 'src', 'sam', 'api.handler.ts'),
    'export const handler = async () => ({});\n',
  );
  fakeBin(join(bin, 'docker'));
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env['PATH'] ?? ''}`);
  // A free port: sam:start refuses one already in use (say, a real `sam:start`).
  vi.stubEnv('SAM_PORT', String(await freePort()));
  for (const name of ['AWS_DEFAULT_REGION', 'AWS_REGION', 'FAKE_SAM_RESPONSE', 'FAKE_SAM_STATUS']) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const template = () =>
  JSON.parse(readFileSync(join(root, 'cdk', '.aws-sam', 'AppStack.template.json'), 'utf8')) as {
    Metadata: Record<string, string>;
  };

describe('runSamStart', () => {
  it('runs the migrators in order, then serves the API on SAM_PORT', async () => {
    fakeCdk({
      SeedFn: lambda({ order: 1, event: { seed: true } }),
      MigrateFn: lambda({ order: 0, event: { direction: 'up' } }),
      ApiFn: lambda(),
    });
    const calls = fakeSam();
    // From .env, so not the free port the environment would otherwise set.
    vi.stubEnv('SAM_PORT', undefined);
    writeFileSync(join(root, '.env'), 'SAM_PORT=3100\n');

    expect(await runSamStart([], { cwd: root })).toBe(0);

    const [first, second, api] = calls();
    expect(first?.args.slice(0, 3)).toEqual(['local', 'invoke', 'MigrateFn']);
    expect(first?.event).toEqual({ direction: 'up' });
    expect(first?.args).toEqual(expect.arrayContaining(['--docker-network', 'sam-local']));
    expect(second?.args[2]).toBe('SeedFn');
    expect(api?.args.slice(0, 2)).toEqual(['local', 'start-api']);
    expect(api?.args).toEqual(expect.arrayContaining(['--port', '3100']));
    expect(api?.args).not.toContain('--warm-containers');
    // A deploy app's region-specific stacks synthesise without credentials.
    expect(template().Metadata).toEqual({ region: 'eu-west-2', awsRegion: 'eu-west-2' });
  });

  it('with --built, serves warm containers; with --skip-migrations, runs no migrator', async () => {
    fakeCdk({ MigrateFn: lambda({}), ApiFn: lambda() });
    const calls = fakeSam();

    await runSamStart(['--built', '--skip-migrations'], { cwd: root });

    expect(calls().map((c) => c.args[1])).toEqual(['start-api']);
    expect(calls()[0]?.args).toEqual(
      expect.arrayContaining(['--warm-containers', 'EAGER', '--port', process.env['SAM_PORT']]),
    );
  });

  it('keeps a region that is already set', async () => {
    fakeCdk({ ApiFn: lambda() });
    fakeSam();
    vi.stubEnv('AWS_REGION', 'us-east-1');

    await runSamStart([], { cwd: root });

    expect(template().Metadata).toEqual({ region: 'us-east-1', awsRegion: 'us-east-1' });
  });

  it('stops before the API when a migrator returns an error', async () => {
    fakeCdk({ MigrateFn: lambda({}), ApiFn: lambda() });
    const calls = fakeSam();
    vi.stubEnv('FAKE_SAM_RESPONSE', '{"errorType":"Error","errorMessage":"relation exists"}');

    await expect(runSamStart([], { cwd: root })).rejects.toThrow('A migrator failed');
    expect(warn).toHaveBeenCalledWith('Migrator MigrateFn failed: Error: relation exists');
    expect(calls().map((c) => c.args[1])).toEqual(['invoke']);
  });

  it('fails when LocalStack does not start', async () => {
    fakeCdk({ ApiFn: lambda() });
    fakeBin(join(bin, 'docker'), { status: 1 });
    await expect(runSamStart([], { cwd: root })).rejects.toThrow('Failed to start LocalStack.');
  });

  it('prints its usage for --help', async () => {
    expect(await runSamStart(['--help'], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(SAM_USAGE);
  });
});

describe('runSamMigrate', () => {
  /** Synthesise as `dev sam:start` leaves it, without starting anything. */
  async function synthesised(resources: Record<string, unknown>): Promise<void> {
    fakeCdk(resources);
    const { runSamSynth } = await import('./sam.js');
    await runSamSynth([], { cwd: root });
  }

  it('re-runs the migrators against the running stack', async () => {
    await synthesised({ MigrateFn: lambda({}), ApiFn: lambda() });
    const calls = fakeSam();

    expect(await runSamMigrate([], { cwd: root })).toBe(0);
    expect(calls().map((c) => c.args.slice(1, 3))).toEqual([['invoke', 'MigrateFn']]);
  });

  it('says so when there is nothing to run', async () => {
    await synthesised({ ApiFn: lambda() });
    fakeSam();

    expect(await runSamMigrate([], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('No Lambdas with sam:migrator metadata'),
    );
  });

  it('fails when sam local invoke itself fails', async () => {
    await synthesised({ MigrateFn: lambda({}) });
    fakeSam();
    vi.stubEnv('FAKE_SAM_STATUS', '2');

    expect(await runSamMigrate([], { cwd: root })).toBe(1);
    expect(warn).toHaveBeenCalledWith('Migrator MigrateFn failed: sam local invoke exited 2');
  });

  it('needs a synthesised app, and the SAM CLI', async () => {
    await expect(runSamMigrate([], { cwd: root })).rejects.toThrow('No synthesised SAM app.');

    await synthesised({ MigrateFn: lambda({}) });
    vi.stubEnv('PATH', bin);
    await expect(runSamMigrate([], { cwd: root })).rejects.toThrow('SAM CLI is not installed.');
  });

  it('prints its usage for --help', async () => {
    expect(await runSamMigrate(['--help'], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(SAM_USAGE);
  });
});
