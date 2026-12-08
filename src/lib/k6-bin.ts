import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { binaryPin, type BinaryPin } from '../versions.js';
import { isExecutable } from './pip-install.js';
import { error, ok, step } from './log.js';

export interface K6Asset {
  /** Release archive name, e.g. k6-v2.4.0-macos-arm64.zip. */
  readonly name: string;
  /** Path of the binary inside the archive. */
  readonly binary: string;
  readonly kind: 'zip' | 'tar.gz';
}

const FIXED_ENV = {
  ...process.env,
  PATH: '/usr/bin:/bin',
};

/** The release archive for a platform, or undefined where k6 ships none we pin. */
export function k6Asset(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): K6Asset | undefined {
  let os: 'macos' | 'linux' | undefined;
  if (platform === 'darwin') {
    os = 'macos';
  } else if (platform === 'linux') {
    os = 'linux';
  }

  let cpu: 'arm64' | 'amd64' | undefined;
  if (arch === 'arm64') {
    cpu = 'arm64';
  } else if (arch === 'x64') {
    cpu = 'amd64';
  }

  if (os === undefined || cpu === undefined) return undefined;

  const base = `k6-v${version}-${os}-${cpu}`;
  const kind = os === 'macos' ? 'zip' : 'tar.gz';
  return { name: `${base}.${kind}`, binary: `${base}/k6`, kind };
}

/** True when the archive's digest is the one pinned for it. */
export function matchesPin(pin: BinaryPin, asset: string, archive: Buffer): boolean {
  const expected = pin.digests[asset];
  const actual = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
  return expected !== undefined && actual === expected;
}

function cachedBinary(version: string): string {
  return join(homedir(), '.gds-dev', 'cache', 'k6', version, 'k6');
}

function runs(bin: string, version: string): boolean {
  const result = spawnSync(bin, ['version'], { encoding: 'utf8' });
  return (result.stdout ?? '').includes(`v${version}`);
}

async function download(pin: BinaryPin, asset: K6Asset, into: string): Promise<boolean> {
  const url = pin.url.replace('{version}', pin.version).replace('{asset}', asset.name);
  step(`Downloading k6 ${pin.version}`);

  const response = await fetch(url);
  if (!response.ok) {
    error(`Could not download ${url}: HTTP ${response.status}`);
    return false;
  }
  const archive = Buffer.from(await response.arrayBuffer());
  if (!matchesPin(pin, asset.name, archive)) {
    error(`${asset.name} does not match its pinned SHA-256 - refusing to install it.`);
    return false;
  }

  const work = mkdtempSync(join(tmpdir(), 'dev-k6-'));
  try {
    const file = join(work, asset.name);
    writeFileSync(file, archive);
    const extract =
      asset.kind === 'zip'
        ? spawnSync('/usr/bin/unzip', ['-q', file, '-d', work], { env: FIXED_ENV })
        : spawnSync('/usr/bin/tar', ['-xzf', file, '-C', work], { env: FIXED_ENV });
    const binary = join(work, asset.binary);
    if ((extract.status ?? 1) !== 0 || !existsSync(binary)) {
      error(`Could not extract k6 from ${asset.name}.`);
      return false;
    }
    mkdirSync(join(into, '..'), { recursive: true });
    copyFileSync(binary, into);
    chmodSync(into, 0o755);
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The pinned k6 in node_modules/.bin, installing it first if needed: from the
 * cache when a previous install left it there, else downloaded and verified.
 */
export async function ensureK6(packageRoot: string): Promise<string | undefined> {
  const pin = binaryPin('k6');
  const link = join(packageRoot, 'node_modules', '.bin', 'k6');
  if (isExecutable(link) && runs(link, pin.version)) return link;

  const asset = k6Asset(pin.version);
  if (asset === undefined) {
    error(`k6 ${pin.version} is not pinned for ${process.platform}-${process.arch}.`);
    return undefined;
  }

  const cached = cachedBinary(pin.version);
  if (!isExecutable(cached) && !(await download(pin, asset, cached))) return undefined;

  mkdirSync(join(link, '..'), { recursive: true });
  copyFileSync(cached, link);
  chmodSync(link, 0o755);
  ok(`k6 ${pin.version} -> node_modules/.bin/k6`);
  return link;
}
