import assert from 'node:assert/strict';
import { Then, When, World, setWorldConstructor } from '@cucumber/cucumber';
import { DEFAULT_BASE_URL } from '@govuk-connect/dev/cucumber';

/**
 * Each scenario's state: the last response from the API under test. Steps shared
 * by every route live here; a route's own steps sit beside it, e.g.
 * src/sam/dsql.handler.steps.ts.
 */
export class ApiWorld extends World {
  readonly baseUrl = process.env['BASE_URL'] ?? DEFAULT_BASE_URL;
  status = 0;
  body: unknown = undefined;

  async request(method: string, path: string, body?: unknown): Promise<void> {
    const response = await fetch(new URL(path, this.baseUrl), {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    this.status = response.status;
    const text = await response.text();
    this.body = text === '' ? undefined : (JSON.parse(text) as unknown);
  }

  /** A top-level field of the last JSON response. */
  field(name: string): unknown {
    assert.ok(typeof this.body === 'object' && this.body !== null, 'response is not a JSON object');
    return (this.body as Record<string, unknown>)[name];
  }
}

setWorldConstructor(ApiWorld);

When('I GET {string}', async function (this: ApiWorld, path: string) {
  await this.request('GET', path);
});

When('I POST {string} with:', async function (this: ApiWorld, path: string, json: string) {
  await this.request('POST', path, JSON.parse(json));
});

Then('the response status is {int}', function (this: ApiWorld, status: number) {
  assert.equal(this.status, status, `body: ${JSON.stringify(this.body)}`);
});

Then(
  'the response field {string} is {string}',
  function (this: ApiWorld, name: string, value: string) {
    assert.equal(this.field(name), value);
  },
);
