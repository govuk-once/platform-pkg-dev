import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface FakeBinCall {
  readonly args: string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  /** Files that existed when the bin ran, from those it was asked to check. */
  readonly existed: Record<string, boolean>;
}

/**
 * Writes an executable standing in for a tool (k6, cucumber-js) that records
 * each call - arguments, working directory, the environment variables named in
 * `envKeys`, and whether each file argument existed - then exits with `status`.
 */
export function fakeBin(
  path: string,
  options: { status?: number; envKeys?: readonly string[]; stdout?: string } = {},
): { calls: () => FakeBinCall[] } {
  const log = `${path}.calls.json`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      `const log = ${JSON.stringify(log)};`,
      'const args = process.argv.slice(2);',
      `const env = Object.fromEntries(${JSON.stringify(options.envKeys ?? [])}.map((k) => [k, process.env[k]]));`,
      'const existed = Object.fromEntries(args.filter((a) => a.includes("/")).map((a) => [a, fs.existsSync(a)]));',
      'const calls = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, "utf8")) : [];',
      'calls.push({ args, cwd: process.cwd(), env, existed });',
      'fs.writeFileSync(log, JSON.stringify(calls));',
      `process.stdout.write(${JSON.stringify(options.stdout ?? '')});`,
      `process.exit(${options.status ?? 0});`,
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
  return {
    calls: () => (existsSync(log) ? (JSON.parse(readFileSync(log, 'utf8')) as FakeBinCall[]) : []),
  };
}
