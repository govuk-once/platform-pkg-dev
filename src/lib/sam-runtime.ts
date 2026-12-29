import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import {
  createSlot,
  partitionKey,
  takeChanges,
  type CdcQuery,
  type CdcRecord,
} from './dsql-cdc.js';

/**
 * The long-running parts of `dev sam:start`, next to `sam local start-api`:
 * `sam local start-lambda` for the event source pollers, and the local CDC
 * bridge - started together, stopped together.
 */

/** True when something is already listening on the port. */
export function portInUse(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(true));
    server.once('listening', () => server.close(() => resolve(false)));
    server.listen(port, host);
  });
}

/** Waits, or stops waiting as soon as the signal aborts. */
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal }).catch(() => undefined);

/** Waits until a local server answers HTTP at all; false if it never does in time. */
export async function waitForHttp(
  url: string,
  options: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  const fetchImpl = options.fetchImpl ?? fetch;
  while (Date.now() < deadline && options.signal?.aborted !== true) {
    try {
      await fetchImpl(url, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      await sleep(500, options.signal);
    }
  }
  return false;
}

export interface RunningProcess {
  readonly child: ChildProcess;
  /** Its exit status; 1 when it was killed or could not start. */
  readonly exited: Promise<number>;
}

/** Starts a long-running command, inheriting the terminal so its output shows as it runs. */
export function startProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): RunningProcess {
  const child = spawn(command, [...args], { stdio: 'inherit', ...options });
  const exited = new Promise<number>((resolve) => {
    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(code ?? 1));
  });
  return { child, exited };
}

export interface CdcBridgeOptions {
  readonly db: CdcQuery;
  /** Puts records on the CDC stream. */
  readonly put: (records: readonly { partitionKey: string; data: string }[]) => Promise<void>;
  readonly log: (records: readonly CdcRecord[]) => void;
  readonly onError: (error: unknown) => void;
  readonly signal: AbortSignal;
  readonly idleMs?: number;
}

/**
 * Local DSQL change data capture: from the moment it starts, every committed row
 * change in the emulator becomes a record on the stream, in commit order. A
 * failed poll is reported and retried rather than stopping the bridge.
 */
export async function runCdcBridge(options: CdcBridgeOptions): Promise<void> {
  await createSlot(options.db);
  while (!options.signal.aborted) {
    try {
      const records = await takeChanges(options.db);
      if (records.length > 0) {
        await options.put(
          records.map((record) => ({
            partitionKey: partitionKey(record),
            data: JSON.stringify(record),
          })),
        );
        options.log(records);
        continue;
      }
    } catch (error) {
      if (options.signal.aborted) return;
      options.onError(error);
    }
    await sleep(options.idleMs ?? 1000, options.signal);
  }
}
