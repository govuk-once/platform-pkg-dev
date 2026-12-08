import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info } from '../lib/log.js';
import { TOGGLE_LOCAL_USAGE, runToggleLocal } from './toggle-local.js';

const OWN_VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

let parent: string;
let cwd: string;

type Manifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function writeManifest(manifest: Manifest): void {
  writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}
const manifest = (): Manifest =>
  JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as Manifest;

/** A sibling platform-pkg-dev checkout, as `file:../platform-pkg-dev` expects. */
function withCheckout(): void {
  mkdirSync(join(parent, 'platform-pkg-dev'));
  writeFileSync(join(parent, 'platform-pkg-dev', 'package.json'), '{}');
}

beforeEach(() => {
  vi.clearAllMocks();
  parent = mkdtempSync(join(tmpdir(), 'dev-toggle-'));
  cwd = join(parent, 'connect-foo');
  mkdirSync(cwd);
});
afterEach(() => {
  rmSync(parent, { recursive: true, force: true });
});

describe('runToggleLocal', () => {
  it('prints its usage for --help', () => {
    expect(runToggleLocal(['-h'], { cwd })).toBe(0);
    expect(info).toHaveBeenCalledWith(TOGGLE_LOCAL_USAGE);
  });

  it('points a published dev dependency at the sibling checkout', () => {
    withCheckout();
    writeManifest({ devDependencies: { '@govuk-connect/dev': '^0.0.18', other: '1.0.0' } });

    expect(runToggleLocal([], { cwd })).toBe(0);
    expect(manifest().devDependencies).toEqual({
      '@govuk-connect/dev': 'file:../platform-pkg-dev',
      other: '1.0.0',
    });
  });

  it('points it back at the version of the dev package running the command', () => {
    writeManifest({ devDependencies: { '@govuk-connect/dev': 'file:../platform-pkg-dev' } });

    runToggleLocal([], { cwd });

    expect(manifest().devDependencies?.['@govuk-connect/dev']).toBe(`^${OWN_VERSION}`);
  });

  it('toggles a runtime dependency too', () => {
    withCheckout();
    writeManifest({ dependencies: { '@govuk-connect/dev': '0.0.18' } });

    runToggleLocal([], { cwd });

    expect(manifest().dependencies?.['@govuk-connect/dev']).toBe('file:../platform-pkg-dev');
  });

  it('refuses without a sibling checkout to point at', () => {
    writeManifest({ devDependencies: { '@govuk-connect/dev': '^0.0.18' } });
    expect(() => runToggleLocal([], { cwd })).toThrow('No ../platform-pkg-dev checkout');
    expect(manifest().devDependencies?.['@govuk-connect/dev']).toBe('^0.0.18');
  });

  it('refuses a package that does not depend on the dev package', () => {
    writeManifest({ devDependencies: { other: '1.0.0' } });
    expect(() => runToggleLocal([], { cwd })).toThrow('is not a dependency of this package');
  });
});
