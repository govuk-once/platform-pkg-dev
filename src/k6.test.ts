import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, baseUrl, devK6Options, DEFAULT_BASE_URL } from './k6.js';

describe('devK6Options', () => {
  it('applies the shared thresholds by default', () => {
    expect(devK6Options()).toEqual({ thresholds: DEFAULT_THRESHOLDS });
  });

  it('merges thresholds and replaces everything else', () => {
    const options = devK6Options({
      vus: 10,
      thresholds: { http_req_duration: ['p(99)<200'], checks: ['rate>0.99'] },
    });

    expect(options).toEqual({
      vus: 10,
      thresholds: {
        http_req_failed: ['rate<0.01'],
        http_req_duration: ['p(99)<200'],
        checks: ['rate>0.99'],
      },
    });
  });
});

describe('baseUrl', () => {
  it('falls back to the local API outside k6, where there is no __ENV', () => {
    expect(baseUrl()).toBe(DEFAULT_BASE_URL);
  });
});
