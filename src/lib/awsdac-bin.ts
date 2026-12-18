import {
  ensurePinnedBinary,
  goPlatform,
  type BinaryAsset,
  type PinnedTool,
} from './pinned-binary.js';

/** The awsdac (AWS diagram-as-code) release archive for a platform, if pinned. */
export function awsdacAsset(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): BinaryAsset | undefined {
  const target = goPlatform(platform, arch);
  if (target === undefined) return undefined;

  // Every platform is a zip, with the binary under dist/<archive name>/.
  const base = `awsdac-v${version}_${target.os}-${target.cpu}`;
  return { name: `${base}.zip`, binary: `dist/${base}/awsdac`, kind: 'zip' };
}

const AWSDAC: PinnedTool = { name: 'awsdac', asset: awsdacAsset, versionArgs: ['--version'] };

/** The pinned awsdac in node_modules/.bin, installed from the cache or a verified download. */
export function ensureAwsdac(packageRoot: string): Promise<string | undefined> {
  return ensurePinnedBinary(AWSDAC, packageRoot);
}
