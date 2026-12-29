import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildHandlers, packageDirFor } from './lambda-build.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lambda-build-'));
  mkdirSync(join(root, 'src', 'sam'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(
    join(root, 'src', 'package.json'),
    JSON.stringify({ dependencies: { '@aws-sdk/client-sqs': '3.0.0' } }),
  );
  writeFileSync(
    join(root, 'src', 'sam', 'thing.handler.ts'),
    [
      "import { KMSClient } from '@aws-sdk/client-kms';",
      "import { greet } from './greet.js';",
      'export const handler = async () => ({ statusCode: 200, body: greet(String(KMSClient)) });',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'src', 'sam', 'greet.ts'),
    'export const greet = (name: string): string => `hello ${name}`;',
  );
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('packageDirFor', () => {
  it('is the nearest package.json above the handler', () => {
    expect(packageDirFor(join(root, 'src', 'sam', 'thing.handler.ts'), root)).toBe(
      join(root, 'src'),
    );
  });
});

describe('buildHandlers', () => {
  it('bundles each wrapped Lambda and points the template at the bundle', async () => {
    const samOut = join(root, 'cdk', '.aws-sam');
    mkdirSync(samOut, { recursive: true });
    const template = {
      Resources: {
        ThingFn: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            Handler: 'wrapper.handler',
            Environment: { Variables: { TARGET_HANDLER: 'src/sam/thing.handler.ts', KEEP: 'x' } },
          },
          Metadata: { 'aws:asset:path': 'asset.wrapper' },
        },
        PlainFn: { Type: 'AWS::Lambda::Function', Properties: { Handler: 'index.handler' } },
        Queue: { Type: 'AWS::SQS::Queue' },
      },
    };

    expect(await buildHandlers(template, samOut, root)).toBe(1);

    const fn = template.Resources.ThingFn;
    expect(fn.Properties.Handler).toBe('index.handler');
    expect(fn.Properties.Environment.Variables).toEqual({ KEEP: 'x' });
    expect(fn.Metadata['aws:asset:path']).toBe(join('built', 'ThingFn'));
    expect(template.Resources.PlainFn.Properties.Handler).toBe('index.handler');

    const out = join(samOut, 'built', 'ThingFn', 'index.js');
    expect(existsSync(out)).toBe(true);
    const code = readFileSync(out, 'utf8');
    // Local imports are bundled; the undeclared AWS SDK is left to the Lambda runtime.
    expect(code).toContain('hello ');
    expect(code).toContain('require("@aws-sdk/client-kms")');
    // Runs before the handler: UTC in place of SAM's unresolvable TZ=:/etc/localtime.
    expect(
      code.startsWith("if (process.env.TZ === ':/etc/localtime') process.env.TZ = 'UTC';"),
    ).toBe(true);
  });
});
