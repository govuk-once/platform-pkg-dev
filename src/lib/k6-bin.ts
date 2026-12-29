import {
  ensurePinnedBinary,
  goPlatform,
  type BinaryAsset,
  type PinnedTool,
} from './pinned-binary.js';

export { matchesPin } from './pinned-binary.js';
export type K6Asset = BinaryAsset;

/** The release archive for a platform, or undefined where k6 ships none we pin. */
export function k6Asset(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): K6Asset | undefined {
  const target = goPlatform(platform, arch);
  if (target === undefined) return undefined;

  // k6 calls macOS "macos", and ships it as a zip; Linux is a tarball.
  const os = target.os === 'darwin' ? 'macos' : 'linux';
  const base = `k6-v${version}-${os}-${target.cpu}`;
  const kind = os === 'macos' ? 'zip' : 'tar.gz';
  return { name: `${base}.${kind}`, binary: `${base}/k6`, kind };
}

const K6: PinnedTool = { name: 'k6', asset: k6Asset, versionArgs: ['version'] };

/**
 * The pinned k6 in node_modules/.bin, installing it first if needed: from the
 * cache when a previous install left it there, else downloaded and verified.
 */
export function ensureK6(packageRoot: string): Promise<string | undefined> {
  return ensurePinnedBinary(K6, packageRoot);
}
