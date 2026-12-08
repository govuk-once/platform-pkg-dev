import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  warn: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info, ok } from '../lib/log.js';
import { BRUNO_USAGE, runBruno } from './bruno.js';

const SPEC = {
  info: { title: 'Test API' },
  paths: {
    '/things/{id}': {
      get: {
        operationId: 'getThing',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
    },
  },
};

let cwd: string;
const out = (...parts: string[]) => join(cwd, 'docs', 'bruno', ...parts);
const read = (...parts: string[]) => readFileSync(out(...parts), 'utf8');

function writeSpec(spec: unknown = SPEC, path = join('docs', 'openapi.json')): void {
  mkdirSync(join(cwd, path, '..'), { recursive: true });
  writeFileSync(join(cwd, path), JSON.stringify(spec));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SAM_PORT', undefined);
  // A git hook (running the tests via `dev test`) can export these; they would
  // point the temporary repo's git init / git add at the real repository.
  for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_PREFIX']) {
    vi.stubEnv(name, undefined);
  }
  cwd = mkdtempSync(join(tmpdir(), 'dev-bruno-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cwd, { recursive: true, force: true });
});

describe('runBruno', () => {
  it('prints its usage for --help', async () => {
    expect(await runBruno(['--help'], { cwd })).toBe(0);
    expect(info).toHaveBeenCalledWith(BRUNO_USAGE);
  });

  it('does nothing in a package without a spec', async () => {
    expect(await runBruno([], { cwd })).toBe(0);
    expect(existsSync(out())).toBe(false);
  });

  it('fails for a named spec that does not exist, or one that is not JSON', async () => {
    await expect(runBruno(['--spec', 'api.json'], { cwd })).rejects.toThrow(
      'No OpenAPI spec at api.json.',
    );
    writeSpec();
    writeFileSync(join(cwd, 'docs', 'openapi.json'), '{ not json');
    await expect(runBruno([], { cwd })).rejects.toThrow('is not valid JSON');
  });

  it('writes the collection, with a local base URL on SAM_PORT', async () => {
    writeFileSync(join(cwd, '.env'), 'SAM_PORT=3100\n');
    writeSpec();

    expect(await runBruno([], { cwd })).toBe(0);

    expect(read('bruno.json')).toContain('"name": "Test API"');
    expect(read('api', 'getThing.bru')).toContain('url: {{baseUrl}}/things/:id');
    expect(read('collection.bru')).toContain('baseUrl: http://127.0.0.1:3100');
    expect(existsSync(out('environments', 'local.bru'))).toBe(true);
    expect(ok).toHaveBeenCalledWith(join('docs', 'bruno', 'api', 'getThing.bru'));
  });

  it('takes variable values from docs/bruno.env, or a named file', async () => {
    writeSpec();
    writeFileSync(join(cwd, 'docs', 'bruno.env'), 'id=thing-1\n');
    await runBruno([], { cwd });
    expect(read('collection.bru')).toContain('id: thing-1');

    writeFileSync(join(cwd, 'other.env'), 'id=thing-2\n');
    await runBruno(['--vars', 'other.env'], { cwd });
    expect(read('collection.bru')).toContain('id: thing-2');

    await expect(runBruno(['--vars', 'missing.env'], { cwd })).rejects.toThrow(
      'No variables file at missing.env.',
    );
  });

  it('keeps edited environments, rewrites requests, and removes stale ones', async () => {
    writeSpec();
    await runBruno([], { cwd });
    writeFileSync(out('environments', 'aws.bru'), 'vars {\n  baseUrl: https://mine\n}\n');
    writeFileSync(out('api', 'getThing.bru'), 'edited\n');
    writeFileSync(out('api', 'removedOp.bru'), 'old\n');
    vi.clearAllMocks();

    await runBruno([], { cwd });

    expect(read('environments', 'aws.bru')).toContain('https://mine');
    expect(read('api', 'getThing.bru')).not.toBe('edited\n');
    expect(existsSync(out('api', 'removedOp.bru'))).toBe(false);
    expect(ok).toHaveBeenCalledWith(join('docs', 'bruno', 'api', 'removedOp.bru (removed)'));
  });

  it('reports when the collection is already up to date', async () => {
    writeSpec();
    await runBruno([], { cwd });
    vi.clearAllMocks();

    await runBruno([], { cwd });

    expect(ok).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('is up to date with'));
  });

  it('writes to --out, from --spec', async () => {
    writeSpec(SPEC, 'api/spec.json');
    await runBruno(['--spec', 'api/spec.json', '--out', 'collection'], { cwd });
    expect(existsSync(join(cwd, 'collection', 'api', 'getThing.bru'))).toBe(true);
  });

  it('with --stage, adds what it wrote to the git index', async () => {
    spawnSync('git', ['init', '-q'], { cwd });
    writeSpec();

    await runBruno(['--stage'], { cwd });

    const staged = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd, encoding: 'utf8' });
    expect(staged.stdout).toContain('docs/bruno/api/getThing.bru');
    expect(staged.stdout).toContain('docs/bruno/environments/local.bru');
  });

  it('with --stage, fails when git cannot add the files', async () => {
    // Not a git repository, so git add refuses.
    writeSpec();
    await expect(runBruno(['--stage'], { cwd })).rejects.toThrow('git add docs/bruno failed.');
  });
});
