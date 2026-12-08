import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** The package root, which a consumer's node_modules/@govuk-connect/dev links to. */
const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let consumer: string;

beforeEach(() => {
  consumer = mkdtempSync(join(tmpdir(), 'dev-pipeline-'));
  // As pnpm installs it: node_modules/@govuk-connect/dev is a symlink.
  mkdirSync(join(consumer, 'node_modules', '@govuk-connect'), { recursive: true });
  symlinkSync(PACKAGE, join(consumer, 'node_modules', '@govuk-connect', 'dev'));
});
afterEach(() => {
  rmSync(consumer, { recursive: true, force: true });
});

/** `node .../scripts/pipeline.js gitHooks` as the git hook runs it; exit 0 means "skip". */
function gitHooksSkipped(script: string, ci: string | undefined): boolean {
  const env = { ...process.env };
  delete env['CI'];
  if (ci !== undefined) env['CI'] = ci;
  const result = spawnSync(process.execPath, [script, 'gitHooks'], { env });
  return result.status === 0;
}

describe('scripts/pipeline.js as a command', () => {
  const linked = () =>
    join(consumer, 'node_modules', '@govuk-connect', 'dev', 'scripts', 'pipeline.js');

  it("runs the hooks on a developer's machine, through pnpm's symlink", () => {
    expect(gitHooksSkipped(linked(), undefined)).toBe(false);
    expect(gitHooksSkipped(linked(), 'false')).toBe(false);
  });

  it('skips them in a pipeline, through the symlink too', () => {
    expect(gitHooksSkipped(linked(), 'true')).toBe(true);
  });

  it('behaves the same from its real path', () => {
    const real = join(PACKAGE, 'scripts', 'pipeline.js');
    expect(gitHooksSkipped(real, undefined)).toBe(false);
    expect(gitHooksSkipped(real, 'true')).toBe(true);
  });
});
