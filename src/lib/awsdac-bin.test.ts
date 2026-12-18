import { describe, expect, it } from 'vitest';
import { awsdacAsset } from './awsdac-bin.js';
import { binaryPin } from '../versions.js';

describe('awsdacAsset', () => {
  it('names the zip and the binary inside it, per platform', () => {
    expect(awsdacAsset('0.24', 'darwin', 'arm64')).toEqual({
      name: 'awsdac-v0.24_darwin-arm64.zip',
      binary: 'dist/awsdac-v0.24_darwin-arm64/awsdac',
      kind: 'zip',
    });
    expect(awsdacAsset('0.24', 'linux', 'x64')?.name).toBe('awsdac-v0.24_linux-amd64.zip');
  });

  it('has no asset for a platform it does not pin', () => {
    expect(awsdacAsset('0.24', 'win32', 'x64')).toBeUndefined();
    expect(awsdacAsset('0.24', 'linux', 'ia32')).toBeUndefined();
  });

  it('has a pinned digest for every platform it names', () => {
    const pin = binaryPin('awsdac');
    for (const [platform, arch] of [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['linux', 'arm64'],
      ['linux', 'x64'],
    ] as const) {
      const asset = awsdacAsset(pin.version, platform, arch);
      expect(pin.digests[asset?.name ?? ''], asset?.name).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });
});
