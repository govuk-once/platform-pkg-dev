import assert from 'node:assert/strict';
import { Then, When } from '@cucumber/cucumber';
import type { ApiWorld } from '../support/http.steps.js';

When(
  'I create a DSQL item named {string} with a secret',
  async function (this: ApiWorld, name: string) {
    await this.request('POST', '/dsql-items', { name, secret: 'example-value' }); // pragma: allowlist secret
  },
);

When('I fetch the DSQL item just created', async function (this: ApiWorld) {
  const id = this.field('id');
  assert.equal(typeof id, 'string');
  await this.request('GET', `/dsql-items/${String(id)}`);
});

Then("the DSQL item's secret is encrypted", function (this: ApiWorld) {
  const secret = this.field('secret') as { encrypted: string; decrypted: string };
  assert.equal(secret.decrypted, 'example-value');
  assert.notEqual(secret.encrypted, secret.decrypted);
});
