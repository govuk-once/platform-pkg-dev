import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withPackageBins } from './package-bins.js';

let root: string | undefined;
afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

describe('withPackageBins', () => {
  const bins = join('/repo', 'node_modules', '.bin');

  it("puts the package's node_modules/.bin first on PATH", () => {
    expect(withPackageBins('/repo', { PATH: `/usr/bin${delimiter}/bin` }).PATH).toBe(
      `${bins}${delimiter}/usr/bin${delimiter}/bin`,
    );
  });

  it('keeps the rest of the environment, and does not add it twice', () => {
    const env = { PATH: `${bins}${delimiter}/usr/bin`, CDK_DEFAULT_REGION: 'eu-west-2' };
    expect(withPackageBins('/repo', env)).toEqual(env);
  });

  it('works with no PATH at all', () => {
    expect(withPackageBins('/repo', {}).PATH).toBe(bins);
  });

  it("lets a CDK app command like `tsx bin/main.app.ts` find the package's tsx", () => {
    // What cdk does with cdk.json's app: run it through the shell.
    root = mkdtempSync(join(tmpdir(), 'dev-bins-'));
    mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '.bin', 'tsx'), '#!/bin/sh\necho "tsx $1"\n');
    chmodSync(join(root, 'node_modules', '.bin', 'tsx'), 0o755);

    const bare = spawnSync('/bin/sh', ['-c', 'tsx bin/main.app.ts'], {
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    const withBins = spawnSync('/bin/sh', ['-c', 'tsx bin/main.app.ts'], {
      env: withPackageBins(root, { PATH: '/usr/bin:/bin' }),
      encoding: 'utf8',
    });

    expect(bare.status).toBe(127);
    expect(withBins.stdout.trim()).toBe('tsx bin/main.app.ts');
  });
});
