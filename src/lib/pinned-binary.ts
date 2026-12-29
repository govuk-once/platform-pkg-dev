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

/**
 * Standalone tools (k6, awsdac) the dev CLI installs on first use: a release
 * archive pinned by version and SHA-256 in versions.json's `binaries`, verified,
 * cached in ~/.gds-dev/cache/<tool>/<version>/, and copied into the package's
 * node_modules/.bin.
 */

export interface BinaryAsset {
  /** Release archive name, e.g. k6-v2.4.0-macos-arm64.zip. */
  readonly name: string;
  /** Path of the binary inside the archive. */
  readonly binary: string;
  readonly kind: 'zip' | 'tar.gz';
}

export interface PinnedTool {
  /** Its versions.json `binaries` key, and the name it is installed as. */
  readonly name: string;
  /** The release archive for a platform, or undefined where none is pinned. */
  readonly asset: (
    version: string,
    platform: NodeJS.Platform,
    arch: string,
  ) => BinaryAsset | undefined;
  /** Arguments that make it print its version, which must contain `v<version>`. */
  readonly versionArgs: readonly string[];
}

const FIXED_ENV = {
  ...process.env,
  PATH: '/usr/bin:/bin',
};

/** True when the archive's digest is the one pinned for it. */
export function matchesPin(pin: BinaryPin, asset: string, archive: Buffer): boolean {
  const expected = pin.digests[asset];
  const actual = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
  return expected !== undefined && actual === expected;
}

function cachedBinary(tool: PinnedTool, version: string): string {
  return join(homedir(), '.gds-dev', 'cache', tool.name, version, tool.name);
}

function runs(tool: PinnedTool, bin: string, version: string): boolean {
  const result = spawnSync(bin, [...tool.versionArgs], { encoding: 'utf8' });
  return (result.stdout ?? '').includes(`v${version}`);
}

async function download(
  tool: PinnedTool,
  pin: BinaryPin,
  asset: BinaryAsset,
  into: string,
): Promise<boolean> {
  const url = pin.url.replace('{version}', pin.version).replace('{asset}', asset.name);
  step(`Downloading ${tool.name} ${pin.version}`);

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

  const work = mkdtempSync(join(tmpdir(), `dev-${tool.name}-`));
  try {
    const file = join(work, asset.name);
    writeFileSync(file, archive);
    const extract =
      asset.kind === 'zip'
        ? spawnSync('/usr/bin/unzip', ['-q', file, '-d', work], { env: FIXED_ENV })
        : spawnSync('/usr/bin/tar', ['-xzf', file, '-C', work], { env: FIXED_ENV });
    const binary = join(work, asset.binary);
    if ((extract.status ?? 1) !== 0 || !existsSync(binary)) {
      error(`Could not extract ${tool.name} from ${asset.name}.`);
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
 * The pinned tool in node_modules/.bin, installing it first if needed: from the
 * cache when a previous install left it there, else downloaded and verified.
 */
export async function ensurePinnedBinary(
  tool: PinnedTool,
  packageRoot: string,
): Promise<string | undefined> {
  const pin = binaryPin(tool.name);
  const link = join(packageRoot, 'node_modules', '.bin', tool.name);
  if (isExecutable(link) && runs(tool, link, pin.version)) return link;

  const asset = tool.asset(pin.version, process.platform, process.arch);
  if (asset === undefined) {
    error(`${tool.name} ${pin.version} is not pinned for ${process.platform}-${process.arch}.`);
    return undefined;
  }

  const cached = cachedBinary(tool, pin.version);
  if (!isExecutable(cached) && !(await download(tool, pin, asset, cached))) return undefined;

  mkdirSync(join(link, '..'), { recursive: true });
  copyFileSync(cached, link);
  chmodSync(link, 0o755);
  ok(`${tool.name} ${pin.version} -> node_modules/.bin/${tool.name}`);
  return link;
}

/** Node's platform and arch as Go-style release names: darwin/linux, arm64/amd64. */
export function goPlatform(
  platform: NodeJS.Platform,
  arch: string,
): { os: 'darwin' | 'linux'; cpu: 'arm64' | 'amd64' } | undefined {
  const os = platform === 'darwin' || platform === 'linux' ? platform : undefined;
  let cpu: 'arm64' | 'amd64' | undefined;
  if (arch === 'arm64') cpu = 'arm64';
  else if (arch === 'x64') cpu = 'amd64';
  return os === undefined || cpu === undefined ? undefined : { os, cpu };
}
