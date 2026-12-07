import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  step: vi.fn(),
  warn: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info, ok } from '../lib/log.js';
import { scaffoldSamExample } from './cdk.js';

let cwd: string;
const stacksDir = join('lib', 'stacks', 'sam');
const vars = { packageName: 'connect-foo', stackId: 'ConnectFoo' };

beforeEach(() => {
  vi.clearAllMocks();
  cwd = mkdtempSync(join(tmpdir(), 'dev-cdk-sam-'));
  mkdirSync(join(cwd, 'cdk', stacksDir), { recursive: true });
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const scaffold = () =>
  scaffoldSamExample('queue', { name: 'cdk', target: join(cwd, 'cdk'), stacksDir, cwd, vars });

describe('scaffoldSamExample', () => {
  it('writes the example stack and its handlers, with tests beside each route', async () => {
    await scaffold();

    expect(existsSync(join(cwd, 'cdk', stacksDir, 'sam-queue.stack.ts'))).toBe(true);
    for (const file of [
      'queue-producer.handler.ts',
      'queue-consumer.handler.ts',
      'queue-producer.handler.feature',
      'queue-producer.handler.steps.ts',
      'queue-producer.handler.k6.ts',
    ]) {
      expect(existsSync(join(cwd, 'src', 'sam', file)), file).toBe(true);
    }
    expect(ok).toHaveBeenCalledWith(join('cdk', stacksDir, 'sam-queue.stack.ts'));
  });

  it('rewrites the stack but keeps handlers the package has already changed', async () => {
    await scaffold();
    const handler = join(cwd, 'src', 'sam', 'queue-producer.handler.ts');
    writeFileSync(handler, '// ours\n');

    await scaffold();

    expect(readFileSync(handler, 'utf8')).toBe('// ours\n');
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('skipped src/sam/queue-producer.handler.ts'),
    );
  });
});
