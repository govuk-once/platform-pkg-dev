import { parseDocument } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderConfig, renderDetachedConfig } from './pre-commit.js';

type Config = { repos: { hooks: { id: string; entry?: string; always_run?: boolean }[] }[] };

const hooks = (yaml: string) =>
  (parseDocument(yaml).toJSON() as Config).repos.flatMap((repo) => repo.hooks);

// DEV_BIN overrides the dev binary in hook entries, and is set when the tests run
// from a git hook or the dev shim; these assert the default.
beforeEach(() => {
  vi.stubEnv('DEV_BIN', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the dev-bruno hook', () => {
  it('runs `dev bruno --stage` on every commit, first of the dev hooks', async () => {
    const all = hooks(await renderConfig(undefined, 'connect-org'));
    const ids = all.map((hook) => hook.id);
    const bruno = all.find((hook) => hook.id === 'dev-bruno');

    expect(bruno?.entry).toBe(
      './connect-org/node_modules/.bin/dev bruno --stage --cwd connect-org',
    );
    expect(bruno?.always_run).toBe(true);
    expect(ids.indexOf('dev-bruno')).toBe(ids.indexOf('dev-docs-arch') - 1);
  });

  it('is followed by dev-docs-arch, which renders docs/aws-dac.yaml only when it changes', async () => {
    const all = hooks(await renderConfig(undefined, 'connect-org'));
    const ids = all.map((hook) => hook.id);
    const arch = all.find((hook) => hook.id === 'dev-docs-arch') as
      | { entry?: string; files?: string; always_run?: boolean }
      | undefined;

    expect(arch?.entry).toBe(
      './connect-org/node_modules/.bin/dev docs:arch --stage --cwd connect-org',
    );
    expect(arch?.files).toBe('^connect-org/docs/aws-dac\\.yaml$');
    expect(arch?.always_run).toBeUndefined();
    expect(ids.indexOf('dev-docs-arch')).toBe(ids.indexOf('dev-bruno') + 1);
    expect(ids.indexOf('dev-docs-arch')).toBe(ids.indexOf('dev-format') - 1);
  });

  it('is dropped from a detached config, which has no dev CLI to run it', async () => {
    const ids = hooks(await renderDetachedConfig()).map((hook) => hook.id);

    expect(ids).not.toContain('dev-bruno');
    expect(ids).not.toContain('dev-docs-arch');
    // The rest of the dev block runs the tools directly instead.
    expect(ids).toEqual(expect.arrayContaining(['format', 'lint', 'typecheck', 'test']));
  });
});
