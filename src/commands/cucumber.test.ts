import {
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
import { fakeBin } from '../lib/testing/fake-bin.js';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  info: vi.fn(),
  step: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info } from '../lib/log.js';
import { CUCUMBER_USAGE, STEPS_BUNDLE_PREFIX, runCucumber } from './cucumber.js';

let root: string;
let src: string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('BASE_URL', undefined);
  // Real path: macOS's tmpdir is behind a /var -> /private/var symlink.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dev-cucumber-')));
  src = join(root, 'src');
  mkdirSync(join(src, 'routes', 'thing'), { recursive: true });
  writeFileSync(join(src, 'package.json'), '{}');
  // Steps import with .js like the rest of src/, and @cucumber/cucumber stays external.
  writeFileSync(join(src, 'routes', 'thing', 'greeting.ts'), "export const GREETING = 'hi';\n");
  writeFileSync(
    join(src, 'routes', 'thing', 'thing.route.steps.ts'),
    [
      "import { When } from '@cucumber/cucumber';",
      "import { GREETING } from './greeting.js';",
      'When(GREETING, () => undefined);',
      '',
    ].join('\n'),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const cucumberBin = (dir: string, status = 0) =>
  fakeBin(join(dir, 'node_modules', '.bin', 'cucumber-js'), { status, envKeys: ['BASE_URL'] });

describe('runCucumber', () => {
  it('prints its usage for --help', async () => {
    expect(await runCucumber(['--help'], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(CUCUMBER_USAGE);
  });

  it('fails when the package has no cucumber-js', async () => {
    await expect(runCucumber([], { cwd: root })).rejects.toThrow('Cucumber is not installed');
  });

  it("runs the test package's own cucumber-js on every feature, with the steps bundled", async () => {
    const cucumber = cucumberBin(src);

    expect(await runCucumber(['--tags', '@smoke'], { cwd: root })).toBe(0);

    const [call] = cucumber.calls();
    const bundle = call?.args[1] ?? '';
    expect(call?.args).toEqual([
      '--import',
      bundle,
      '--strict',
      '**/*.feature',
      '--tags',
      '@smoke',
    ]);
    expect(bundle).toBe(join(src, `${STEPS_BUNDLE_PREFIX}${process.pid}.mjs`));
    expect(call?.existed[bundle]).toBe(true);
    expect(existsSync(bundle)).toBe(false);
    expect(call?.cwd).toBe(src);
    expect(call?.env['BASE_URL']).toBe('http://127.0.0.1:3000');
  });

  it('leaves paths to the package config when there is one, and keeps BASE_URL', async () => {
    writeFileSync(join(src, 'cucumber.mjs'), 'export default {};\n');
    const cucumber = cucumberBin(src);
    vi.stubEnv('BASE_URL', 'https://api.dev.example');

    await runCucumber([], { cwd: root });

    const [call] = cucumber.calls();
    expect(call?.args).toHaveLength(2);
    expect(call?.env['BASE_URL']).toBe('https://api.dev.example');
  });

  it('falls back to the package root cucumber-js, and returns its exit status', async () => {
    cucumberBin(root, 3);
    expect(await runCucumber([], { cwd: root })).toBe(3);
  });

  it('bundles every step file into the one import', async () => {
    writeFileSync(join(src, 'routes', 'thing', 'other.steps.ts'), "console.log('other');\n");
    const bin = join(src, 'node_modules', '.bin', 'cucumber-js');
    // Keep a copy of the bundle, which is removed once cucumber-js exits.
    mkdirSync(join(bin, '..'), { recursive: true });
    writeFileSync(
      bin,
      `#!/usr/bin/env node\nrequire('node:fs').copyFileSync(process.argv[3], ${JSON.stringify(join(root, 'bundle.mjs'))});\n`,
      { mode: 0o755 },
    );

    await runCucumber([], { cwd: root });

    const bundle = readFileSync(join(root, 'bundle.mjs'), 'utf8');
    expect(bundle).toMatch(/["']hi["']/);
    expect(bundle).toMatch(/console\.log\(["']other["']\)/);
    expect(bundle).toMatch(/from ["']@cucumber\/cucumber["']/);
  });
});
