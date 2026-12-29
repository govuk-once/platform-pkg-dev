import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { portInUse, runCdcBridge, startProcess, waitForHttp } from './sam-runtime.js';

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const listening = (): Promise<number> =>
  new Promise((resolve) => {
    server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      resolve(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });

describe('portInUse', () => {
  it('is true while something listens on the port, false after', async () => {
    const port = await listening();
    expect(await portInUse(port)).toBe(true);
    server?.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await portInUse(port)).toBe(false);
  });
});

describe('waitForHttp', () => {
  it('waits for a server to answer at all', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls < 2) throw new Error('ECONNREFUSED');
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    expect(await waitForHttp('http://127.0.0.1:1', { fetchImpl })).toBe(true);
  });

  it('gives up after its timeout, or when stopped', async () => {
    const refused = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect(await waitForHttp('http://x', { fetchImpl: refused, timeoutMs: 1 })).toBe(false);
    const controller = new AbortController();
    controller.abort();
    expect(await waitForHttp('http://x', { fetchImpl: refused, signal: controller.signal })).toBe(
      false,
    );
  });
});

describe('startProcess', () => {
  it("resolves with the command's exit status, and 1 when it cannot start", async () => {
    expect(
      await startProcess(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' }).exited,
    ).toBe(3);
    expect(await startProcess('/nonexistent/command', [], { stdio: 'ignore' }).exited).toBe(1);
  });
});

describe('runCdcBridge', () => {
  const insert = [
    { lsn: '0/1', xid: '9', data: 'BEGIN 9' },
    { lsn: '0/1', xid: '9', data: `table public.items: INSERT: id[integer]:1` },
    { lsn: '0/2', xid: '9', data: 'COMMIT 9 (at 2026-12-29 15:30:17.9+00)' },
  ];

  it('creates the slot, then puts each committed change on the stream, keyed by table', async () => {
    const controller = new AbortController();
    const query = vi.fn(async (sql: string) => {
      if (
        sql.includes('get_changes') &&
        query.mock.calls.filter(([s]) => s.includes('get_changes')).length > 1
      ) {
        controller.abort();
        return { rows: [] };
      }
      return { rows: sql.includes('get_changes') ? insert : [] };
    });
    const put = vi.fn(async () => undefined);
    const log = vi.fn();
    await runCdcBridge({
      db: { query },
      put,
      log,
      onError: vi.fn(),
      signal: controller.signal,
      idleMs: 0,
    });

    expect(query.mock.calls[0]?.[0]).toContain('pg_create_logical_replication_slot');
    expect(put).toHaveBeenCalledOnce();
    const [[records]] = put.mock.calls as unknown as [[{ partitionKey: string; data: string }[]]];
    expect(records[0]?.partitionKey).toBe('public.items');
    expect(JSON.parse(records[0]?.data ?? '{}')).toMatchObject({
      operation: 'INSERT',
      table: 'items',
      new: { id: 1 },
    });
    expect(log).toHaveBeenCalledOnce();
  });

  it('reports a failed poll and carries on', async () => {
    const controller = new AbortController();
    let polls = 0;
    const query = vi.fn(async (sql: string) => {
      if (!sql.includes('get_changes')) return { rows: [] };
      polls += 1;
      if (polls === 1) throw new Error('connection reset');
      controller.abort();
      return { rows: [] };
    });
    const onError = vi.fn();
    await runCdcBridge({
      db: { query },
      put: vi.fn(),
      log: vi.fn(),
      onError,
      signal: controller.signal,
      idleMs: 0,
    });
    expect(onError).toHaveBeenCalledWith(new Error('connection reset'));
    expect(polls).toBe(2);
  });
});
