/**
 * Preloaded by `dev cdk:app` on SAM_LOCAL synths, before the app runs.
 *
 * A NodejsFunction hands its `entry` to its bundling and keeps no copy, so by the
 * time the SAM aspect visits the function the source file is gone. This records
 * it as `sam:nodejs-entry` metadata while the function binds its code, so a
 * NodejsFunction runs locally with no `sam:source-entry` of its own.
 *
 * aws-cdk-lib is resolved from the app's directory - the copy the app itself
 * loads - and anything unexpected leaves the function alone.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { IConstruct } from 'constructs';

export const NODEJS_ENTRY_METADATA = 'sam:nodejs-entry';

interface AssetCodeLike {
  options?: { bundling?: { props?: { entry?: unknown } } };
  bind(this: AssetCodeLike, scope: IConstruct): unknown;
}

const require = createRequire(join(process.cwd(), 'package.json'));
const lambda = require('aws-cdk-lib/aws-lambda') as {
  AssetCode: { prototype: AssetCodeLike };
};

const proto = lambda.AssetCode.prototype;
// The original, called with each AssetCode as `this` below.
const bind: AssetCodeLike['bind'] = Reflect.get(proto, 'bind');
proto.bind = function (this: AssetCodeLike, scope: IConstruct) {
  const entry = this.options?.bundling?.props?.entry;
  if (typeof entry === 'string') scope.node.addMetadata(NODEJS_ENTRY_METADATA, entry);
  return bind.call(this, scope);
};
