import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  info: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info } from '../lib/log.js';
import { BUNDLE_PREFIX, CDK_APP_USAGE, runCdkApp } from './cdk-app.js';

let cdk: string;
let report: string;

/**
 * A stand-in CDK app laid out like a package's: bin/app.ts imports a stack from
 * lib/stacks/, which builds the repo root from its own import.meta.dirname.
 */
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SAM_LOCAL', undefined);
  // Real path: macOS's tmpdir is behind a /var -> /private/var symlink.
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'dev-cdk-app-')));
  cdk = join(repo, 'cdk');
  report = join(repo, 'report.json');
  mkdirSync(join(cdk, 'bin'), { recursive: true });
  mkdirSync(join(cdk, 'lib', 'stacks'), { recursive: true });
  writeFileSync(
    join(cdk, 'lib', 'stacks', 'thing.stack.ts'),
    [
      "import path from 'node:path';",
      "export const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');",
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(cdk, 'bin', 'app.ts'),
    [
      "import { writeFileSync } from 'node:fs';",
      "import { REPO_ROOT } from '../lib/stacks/thing.stack.js';",
      `writeFileSync(${JSON.stringify(report)}, JSON.stringify({ root: REPO_ROOT, execArgv: process.execArgv }));`,
      '',
    ].join('\n'),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(join(cdk, '..'), { recursive: true, force: true });
});

const result = () =>
  JSON.parse(readFileSync(report, 'utf8')) as { root: string; execArgv: string[] };

describe('runCdkApp', () => {
  it('prints its usage for --help', async () => {
    expect(await runCdkApp(['--help'])).toBe(0);
    expect(info).toHaveBeenCalledWith(CDK_APP_USAGE);
  });

  it('bundles and runs the app, each file keeping its own import.meta.dirname', async () => {
    expect(await runCdkApp([join(cdk, 'bin', 'app.ts')])).toBe(0);

    // lib/stacks/ + three levels is the repo root - not cdk/bin/'s parent's parent.
    expect(result().root).toBe(join(cdk, '..'));
    expect(result().execArgv).not.toContain('--import');
    // The temporary bundle is gone.
    expect(readdirSync(join(cdk, 'bin')).filter((f) => f.startsWith(BUNDLE_PREFIX))).toEqual([]);
  });

  it('on a SAM_LOCAL synth, preloads the NodejsFunction entry capture', async () => {
    vi.stubEnv('SAM_LOCAL', 'true');

    expect(await runCdkApp([join(cdk, 'bin', 'app.ts')])).toBe(0);

    const { execArgv } = result();
    expect(execArgv[execArgv.indexOf('--import') + 1]).toMatch(/capture-entries\.(js|ts)$/);
  });

  it('fails for an entry that does not exist', async () => {
    await expect(runCdkApp([join(cdk, 'bin', 'missing.ts')])).rejects.toThrow(
      'CDK app entry not found',
    );
  });
});
