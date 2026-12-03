import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findTestFiles, testPackageDir } from './test-files.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'test-files-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function touch(path: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), '');
}

describe('testPackageDir', () => {
  it('is src/ when src/ is its own package, else the package root', () => {
    expect(testPackageDir(root)).toBe(root);
    touch('src/package.json');
    expect(testPackageDir(root)).toBe(join(root, 'src'));
  });
});

describe('findTestFiles', () => {
  it('finds colocated tests, sorted, skipping node_modules and dot directories', async () => {
    touch('routes/thing/thing.route.k6.ts');
    touch('routes/b/b.route.k6.ts');
    touch('routes/thing/thing.route.steps.ts');
    touch('node_modules/dep/dep.k6.ts');
    touch('.aws-sam/x.k6.ts');

    expect(await findTestFiles(root, '**/*.k6.ts')).toEqual([
      join('routes', 'b', 'b.route.k6.ts'),
      join('routes', 'thing', 'thing.route.k6.ts'),
    ]);
  });
});
