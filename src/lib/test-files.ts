import { existsSync } from 'node:fs';
import { glob } from 'node:fs/promises';
import { join } from 'node:path';
import { FUNCTIONS_DIR } from './functions-package.js';

/**
 * Where feature and load tests live: src/ when it is its own package (a SAM app,
 * where the tests sit beside the routes), otherwise the package root.
 */
export function testPackageDir(packageRoot: string): string {
  const functions = join(packageRoot, FUNCTIONS_DIR);
  return existsSync(join(functions, 'package.json')) ? functions : packageRoot;
}

/** Files under `dir` matching `pattern`, relative to it, sorted, never in node_modules. */
export async function findTestFiles(dir: string, pattern: string): Promise<string[]> {
  const found: string[] = [];
  for await (const file of glob(pattern, {
    cwd: dir,
    exclude: (name) => name === 'node_modules' || name.startsWith('.'),
  })) {
    found.push(file);
  }
  return found.toSorted((a, b) => a.localeCompare(b));
}
