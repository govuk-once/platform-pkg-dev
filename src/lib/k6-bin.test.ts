import { describe, expect, it } from 'vitest';
import { k6Asset, matchesPin } from './k6-bin.js';
import { binaryPin } from '../versions.js';

describe('k6Asset', () => {
  it('names the release archive and the binary inside it per platform', () => {
    expect(k6Asset('2.4.0', 'darwin', 'arm64')).toEqual({
      name: 'k6-v2.4.0-macos-arm64.zip',
      binary: 'k6-v2.4.0-macos-arm64/k6',
      kind: 'zip',
    });
    expect(k6Asset('2.4.0', 'linux', 'x64')).toEqual({
      name: 'k6-v2.4.0-linux-amd64.tar.gz',
      binary: 'k6-v2.4.0-linux-amd64/k6',
      kind: 'tar.gz',
    });
  });

  it('has no asset for a platform it does not pin', () => {
    expect(k6Asset('2.4.0', 'win32', 'x64')).toBeUndefined();
    expect(k6Asset('2.4.0', 'linux', 'ia32')).toBeUndefined();
  });

  it('has a pinned checksum for every platform it names', () => {
    const pin = binaryPin('k6');
    for (const [platform, arch] of [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['linux', 'arm64'],
      ['linux', 'x64'],
    ] as const) {
      const asset = k6Asset(pin.version, platform, arch);
      expect(pin.digests[asset?.name ?? '']).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });
});

describe('matchesPin', () => {
  const pin = {
    version: '1.0.0',
    url: 'https://example.test/{asset}',
    // A pin for some other archive.
    digests: { 'k6.zip': `sha256:${'0'.repeat(64)}` },
  };

  it('accepts only an archive whose SHA-256 is pinned for that asset', async () => {
    const { createHash } = await import('node:crypto');
    const archive = Buffer.from('k6');
    const real = {
      ...pin,
      digests: { 'k6.zip': `sha256:${createHash('sha256').update(archive).digest('hex')}` },
    };

    expect(matchesPin(real, 'k6.zip', archive)).toBe(true);
    expect(matchesPin(real, 'k6.zip', Buffer.from('tampered'))).toBe(false);
    expect(matchesPin(real, 'other.zip', archive)).toBe(false);
    expect(matchesPin(pin, 'k6.zip', archive)).toBe(false);
  });
});
