import assert from 'node:assert/strict';
import { Then } from '@cucumber/cucumber';
import type { ApiWorld } from '../support/http.steps.js';

Then('the message has an id', function (this: ApiWorld) {
  const id = this.field('messageId');
  assert.ok(typeof id === 'string' && id !== '', 'no messageId in the response');
});
