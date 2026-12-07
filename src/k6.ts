/**
 * Shared k6 defaults for every Connect package. `dev k6` bundles each `*.k6.ts`,
 * so a script can import this like any other package:
 *
 *   import http from 'k6/http';
 *   import { baseUrl, devK6Options } from '@govuk-connect/dev/k6';
 *
 *   export const options = devK6Options({ vus: 10, duration: '30s' });
 *   export default () => { http.get(`${baseUrl()}/dsql-items`); };
 *
 * Runs inside k6, not Node: nothing here may import a Node built-in.
 */

/** Where load tests call the API; the default is `dev sam:start --built`. */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';

declare const __ENV: Readonly<Record<string, string | undefined>>;

/** BASE_URL from the environment (`dev k6` passes it through), else the local API. */
export function baseUrl(): string {
  const env = (globalThis as { __ENV?: Readonly<Record<string, string | undefined>> }).__ENV;
  const value = env?.['BASE_URL'];
  return value === undefined || value === '' ? DEFAULT_BASE_URL : value;
}

export type K6Thresholds = Readonly<Record<string, readonly string[]>>;

export interface K6Options {
  readonly thresholds?: K6Thresholds;
  readonly [option: string]: unknown;
}

/** Fail the run on errors or slow responses; a package can tighten or add more. */
export const DEFAULT_THRESHOLDS: K6Thresholds = {
  http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<500'],
};

/** k6 options from the shared defaults; thresholds merge, everything else replaces. */
export function devK6Options(overrides: K6Options = {}): K6Options {
  return {
    ...overrides,
    thresholds: { ...DEFAULT_THRESHOLDS, ...overrides.thresholds },
  };
}
