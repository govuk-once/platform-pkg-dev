import assert from 'node:assert/strict';
import { Then, When } from '@cucumber/cucumber';
import type { ApiWorld } from '../support/http.steps.js';

When(
  'I create a DynamoDB item named {string} with a secret',
  async function (this: ApiWorld, name: string) {
    await this.request('POST', '/dynamo-items', { name, secret: 'example-value' }); // pragma: allowlist secret
  },
);

When('I fetch the DynamoDB item just created', async function (this: ApiWorld) {
  const pk = this.field('pk');
  assert.equal(typeof pk, 'string');
  await this.request('GET', `/dynamo-items/${String(pk)}`);
});

Then("the DynamoDB item's secret is encrypted", function (this: ApiWorld) {
  const secret = this.field('secret') as { encrypted: string; decrypted: string };
  assert.equal(secret.decrypted, 'example-value');
  assert.notEqual(secret.encrypted, secret.decrypted);
});
