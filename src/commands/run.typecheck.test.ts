import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runTool = vi.fn<(tool: string, args: readonly string[], options: object) => number>();
vi.mock('../lib/toolchain.js', () => ({
  runTool: (tool: string, args: readonly string[], options: object) => runTool(tool, args, options),
}));

import { runTypecheck } from './run.js';

let cwd: string;

beforeEach(() => {
  runTool.mockReset();
  runTool.mockReturnValue(0);
  cwd = mkdtempSync(join(tmpdir(), 'dev-typecheck-'));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const projects = () => runTool.mock.calls.map(([, args]) => args[1]);

describe('runTypecheck', () => {
  it('checks only the package tsconfig when it has no CDK or src package', () => {
    expect(runTypecheck([], { cwd })).toBe(0);
    expect(projects()).toEqual(['tsconfig.json']);
    expect(runTool.mock.calls[0]?.[1]).toEqual(['-p', 'tsconfig.json', '--noEmit']);
  });

  it('also checks the CDK app and src/, each against its own tsconfig', () => {
    for (const dir of ['cdk', 'src']) {
      mkdirSync(join(cwd, dir));
      writeFileSync(join(cwd, dir, 'tsconfig.json'), '{}');
    }

    expect(runTypecheck([], { cwd })).toBe(0);
    expect(projects()).toEqual([
      'tsconfig.json',
      join('cdk', 'tsconfig.json'),
      join('src', 'tsconfig.json'),
    ]);
  });

  it('fails with the first failing project, having checked them all', () => {
    mkdirSync(join(cwd, 'src'));
    writeFileSync(join(cwd, 'src', 'tsconfig.json'), '{}');
    runTool.mockImplementation((_tool, args) => (args[1] === join('src', 'tsconfig.json') ? 2 : 0));

    expect(runTypecheck([], { cwd })).toBe(2);
    expect(runTool).toHaveBeenCalledTimes(2);
  });

  it('passes explicit arguments straight to tsc', () => {
    runTool.mockReturnValue(1);
    expect(runTypecheck(['-p', 'other.json'], { cwd })).toBe(1);
    expect(runTool.mock.calls).toEqual([
      ['typescript', ['-p', 'other.json'], { binName: 'tsc', cwd }],
    ]);
  });
});
