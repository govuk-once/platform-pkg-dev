import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import type { BinaryPin } from '../versions.js';

const VERSION = '9.9.9';
let pin: BinaryPin;
vi.mock('../versions.js', () => ({ binaryPin: () => pin }));

vi.mock('./log.js', () => ({ error: vi.fn(), ok: vi.fn(), step: vi.fn() }));

import { error } from './log.js';
import { ensureK6, k6Asset } from './k6-bin.js';

let root: string;
let archive: Buffer;
const asset = k6Asset(VERSION);
const fetchMock = vi.fn<(url: string) => Promise<Response>>();

/** A stand-in k6 that reports the pinned version, packed as k6 ships it for this platform. */
function buildArchive(work: string): Buffer {
  if (asset === undefined) throw new Error('no k6 asset for this platform');
  const binary = join(work, asset.binary);
  mkdirSync(join(binary, '..'), { recursive: true });
  writeFileSync(binary, `#!/bin/sh\necho "k6 v${VERSION} (fake)"\n`);
  chmodSync(binary, 0o755);
  const out = join(work, asset.name);
  const top = asset.binary.split('/')[0] as string;
  const packed =
    asset.kind === 'zip'
      ? spawnSync('zip', ['-qr', out, top], { cwd: work })
      : spawnSync('tar', ['-czf', out, top], { cwd: work });
  if (packed.status !== 0) throw new Error(`could not pack ${asset.name}`);
  return readFileSync(out);
}

const digest = (data: Buffer) => `sha256:${createHash('sha256').update(data).digest('hex')}`;

beforeEach(() => {
  vi.clearAllMocks();
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dev-k6-bin-')));
  // The cache lives under the home directory; keep it inside the test's own.
  vi.stubEnv('HOME', join(root, 'home'));
  archive = buildArchive(join(root, 'release'));
  pin = {
    version: VERSION,
    url: 'https://releases.example/v{version}/{asset}',
    digests: { [asset?.name ?? '']: digest(archive) },
  };
  fetchMock.mockImplementation(async () => new Response(archive));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

const pkg = () => join(root, 'pkg');
const link = () => join(pkg(), 'node_modules', '.bin', 'k6');
const cached = () => join(root, 'home', '.gds-dev', 'cache', 'k6', VERSION, 'k6');

describe.skipIf(asset === undefined)('ensureK6', () => {
  it('downloads the pinned release, verifies it, and installs it from the cache', async () => {
    expect(await ensureK6(pkg())).toBe(link());

    expect(fetchMock).toHaveBeenCalledWith(`https://releases.example/v${VERSION}/${asset?.name}`);
    expect(existsSync(cached())).toBe(true);
    expect(spawnSync(link(), ['version'], { encoding: 'utf8' }).stdout).toContain(`v${VERSION}`);
  });

  it('reuses an installed k6 of the pinned version without downloading', async () => {
    await ensureK6(pkg());
    fetchMock.mockClear();

    expect(await ensureK6(pkg())).toBe(link());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('installs from the cache when another package already downloaded it', async () => {
    await ensureK6(join(root, 'other'));
    fetchMock.mockClear();

    expect(await ensureK6(pkg())).toBe(link());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an archive that does not match its pinned digest', async () => {
    fetchMock.mockImplementation(async () => new Response(Buffer.from('tampered')));

    expect(await ensureK6(pkg())).toBeUndefined();
    expect(existsSync(link())).toBe(false);
    expect(existsSync(cached())).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('does not match its pinned SHA-256'),
    );
  });

  it('gives up when the release cannot be downloaded', async () => {
    fetchMock.mockImplementation(async () => new Response('missing', { status: 404 }));

    expect(await ensureK6(pkg())).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('HTTP 404'));
  });

  it('gives up when the archive does not contain k6', async () => {
    const empty = join(root, 'empty');
    mkdirSync(join(empty, 'nothing'), { recursive: true });
    writeFileSync(join(empty, 'nothing', 'README'), 'no binary here\n');
    const out = join(empty, asset?.name ?? 'x');
    if (asset?.kind === 'zip') spawnSync('zip', ['-qr', out, 'nothing'], { cwd: empty });
    else spawnSync('tar', ['-czf', out, 'nothing'], { cwd: empty });
    const wrong = readFileSync(out);
    pin = { ...pin, digests: { [asset?.name ?? '']: digest(wrong) } };
    fetchMock.mockImplementation(async () => new Response(wrong));

    expect(await ensureK6(pkg())).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Could not extract k6'));
  });
});
