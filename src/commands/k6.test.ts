import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBin } from '../lib/testing/fake-bin.js';

const ensureK6 = vi.fn<(root: string) => Promise<string | undefined>>();
vi.mock('../lib/k6-bin.js', () => ({ ensureK6: (root: string) => ensureK6(root) }));

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  step: vi.fn(),
  error: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { error, info } from '../lib/log.js';
import { K6_BUNDLE_PREFIX, K6_USAGE, runK6 } from './k6.js';

let root: string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('BASE_URL', undefined);
  // Real path: macOS's tmpdir is behind a /var -> /private/var symlink.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dev-k6-')));
  // src/ as its own package, as `dev cdk:init --sam` lays it out.
  mkdirSync(join(root, 'src', 'routes', 'thing'), { recursive: true });
  writeFileSync(join(root, 'src', 'package.json'), '{}');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function script(relativePath: string): string {
  const path = join(root, relativePath);
  mkdirSync(join(path, '..'), { recursive: true });
  // A .js import, bundled like the rest of src/; k6's own modules stay external.
  writeFileSync(join(path, '..', 'paths.ts'), "export const PATH = '/thing';\n");
  writeFileSync(
    path,
    [
      "import http from 'k6/http';",
      "import { PATH } from './paths.js';",
      'export default function (): void {',
      '  http.get(`${__ENV.BASE_URL}${PATH}`);',
      '}',
      '',
    ].join('\n'),
  );
  return path;
}

describe('runK6', () => {
  it('prints its usage for --help', async () => {
    expect(await runK6(['--help'], { cwd: root })).toBe(0);
    expect(info).toHaveBeenCalledWith(K6_USAGE);
    expect(ensureK6).not.toHaveBeenCalled();
  });

  it('does nothing, successfully, when there are no load tests', async () => {
    expect(await runK6([], { cwd: root })).toBe(0);
    expect(ensureK6).not.toHaveBeenCalled();
  });

  it('refuses a named script that does not exist', async () => {
    await expect(runK6(['src/missing.k6.ts'], { cwd: root })).rejects.toThrow('No such script');
  });

  it('fails when the pinned k6 cannot be installed', async () => {
    script('src/routes/thing/thing.route.k6.ts');
    ensureK6.mockResolvedValue(undefined);
    expect(await runK6([], { cwd: root })).toBe(1);
  });

  it('bundles each script beside itself and runs it with k6 options and BASE_URL', async () => {
    const path = script('src/routes/thing/thing.route.k6.ts');
    const k6 = fakeBin(join(root, 'bin', 'k6'), { envKeys: ['BASE_URL'] });
    ensureK6.mockResolvedValue(join(root, 'bin', 'k6'));

    expect(await runK6(['--', '--vus', '2'], { cwd: root })).toBe(0);

    const [call] = k6.calls();
    const bundle = call?.args.at(-1) ?? '';
    expect(call?.args.slice(0, 3)).toEqual(['run', '--vus', '2']);
    expect(bundle).toContain(join(root, 'src', 'routes', 'thing', K6_BUNDLE_PREFIX));
    // It existed while k6 ran, and is gone afterwards.
    expect(call?.existed[bundle]).toBe(true);
    expect(existsSync(bundle)).toBe(false);
    expect(call?.cwd).toBe(join(root, 'src', 'routes', 'thing'));
    expect(call?.env['BASE_URL']).toBe('http://127.0.0.1:3000');
    expect(readdirSync(join(path, '..')).filter((f) => f.startsWith(K6_BUNDLE_PREFIX))).toEqual([]);
  });

  it('runs only the named scripts, against a BASE_URL from the environment', async () => {
    script('src/routes/a/a.route.k6.ts');
    script('src/routes/b/b.route.k6.ts');
    const k6 = fakeBin(join(root, 'bin', 'k6'), { envKeys: ['BASE_URL'] });
    ensureK6.mockResolvedValue(join(root, 'bin', 'k6'));
    vi.stubEnv('BASE_URL', 'https://api.dev.example');

    expect(await runK6(['src/routes/b/b.route.k6.ts'], { cwd: root })).toBe(0);

    expect(k6.calls()).toHaveLength(1);
    expect(k6.calls()[0]?.cwd).toBe(join(root, 'src', 'routes', 'b'));
    expect(k6.calls()[0]?.env['BASE_URL']).toBe('https://api.dev.example');
  });

  it('reports how many load tests failed', async () => {
    script('src/routes/a/a.route.k6.ts');
    script('src/routes/b/b.route.k6.ts');
    fakeBin(join(root, 'bin', 'k6'), { status: 99 });
    ensureK6.mockResolvedValue(join(root, 'bin', 'k6'));

    expect(await runK6([], { cwd: root })).toBe(1);
    expect(error).toHaveBeenCalledWith('2 of 2 load tests failed.');
  });
});
