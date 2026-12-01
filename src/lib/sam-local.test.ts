import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SAM_PORT, samPort, testBaseUrl } from './sam-local.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sam-local-'));
  vi.stubEnv('SAM_PORT', undefined);
  vi.stubEnv('BASE_URL', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('samPort', () => {
  it('defaults when SAM_PORT is unset', () => {
    expect(samPort(dir)).toBe(DEFAULT_SAM_PORT);
  });

  it('reads SAM_PORT from .env, with the environment winning', () => {
    writeFileSync(join(dir, '.env'), 'SAM_PORT=3100\n');
    expect(samPort(dir)).toBe(3100);
    vi.stubEnv('SAM_PORT', '3200');
    expect(samPort(dir)).toBe(3200);
  });

  it('defaults when SAM_PORT is not a port', () => {
    writeFileSync(join(dir, '.env'), 'SAM_PORT=nope\n');
    expect(samPort(dir)).toBe(DEFAULT_SAM_PORT);
  });
});

describe('testBaseUrl', () => {
  it('is the local API on SAM_PORT unless BASE_URL is set', () => {
    writeFileSync(join(dir, '.env'), 'SAM_PORT=3100\n');
    expect(testBaseUrl(dir)).toBe('http://127.0.0.1:3100');
    vi.stubEnv('BASE_URL', 'https://api.dev.example');
    expect(testBaseUrl(dir)).toBe('https://api.dev.example');
  });
});
