import { envValue } from './env.js';
import { warn } from './log.js';

/** `sam local start-api`'s own default. */
export const DEFAULT_SAM_PORT = 3000;

/** The local API's port: SAM_PORT from the environment or .env, else 3000. */
export function samPort(cwd: string): number {
  const raw = envValue('SAM_PORT', cwd);
  if (raw === undefined || raw.trim() === '') return DEFAULT_SAM_PORT;

  const port = Number(raw);
  if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  warn(`SAM_PORT=${raw} is not a port - using ${DEFAULT_SAM_PORT}.`);
  return DEFAULT_SAM_PORT;
}

/**
 * Where feature and load tests call the API: BASE_URL from the environment or
 * .env, else the local SAM API on SAM_PORT.
 */
export function testBaseUrl(cwd: string): string {
  const configured = envValue('BASE_URL', cwd);
  if (configured !== undefined && configured !== '') return configured;
  return `http://127.0.0.1:${samPort(cwd)}`;
}
