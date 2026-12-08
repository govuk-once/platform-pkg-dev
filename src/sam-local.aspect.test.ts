import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Aspects, Stack } from 'aws-cdk-lib';
import { Architecture, Code, Function as LambdaFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// As `dev cdk:app` preloads it on SAM_LOCAL synths: records each NodejsFunction's entry.
import { NODEJS_ENTRY_METADATA } from '../sam/capture-entries.js';
import { SAMLocalAspect } from '../sam/sam-local.aspect.js';

interface FunctionResource {
  Type: string;
  Properties: {
    Handler: string;
    Timeout?: number;
    Architectures?: string[];
    Environment?: { Variables?: Record<string, unknown> };
  };
  Metadata?: Record<string, unknown>;
}

let repo: string;

beforeEach(() => {
  vi.stubEnv('SAM_LOCAL', 'true');
  repo = mkdtempSync(join(tmpdir(), 'dev-sam-aspect-'));
  mkdirSync(join(repo, 'src', 'routes', 'thing'), { recursive: true });
  writeFileSync(join(repo, 'pnpm-lock.yaml'), '');
  writeFileSync(
    join(repo, 'src', 'routes', 'thing', 'thing.handler.ts'),
    'export const handler = async () => ({ statusCode: 200 });\n',
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});

/** Synthesises a stack built by `build`, with the aspect applied, and returns its Lambdas. */
function synth(build: (stack: Stack) => void): Record<string, FunctionResource> {
  // No asset bundling: the aspect replaces each function's code anyway.
  const app = new App({
    outdir: join(repo, 'cdk.out'),
    context: { 'aws:cdk:bundling-stacks': [] },
  });
  const stack = new Stack(app, 'TestStack');
  build(stack);
  Aspects.of(app).add(new SAMLocalAspect(app, { repoRoot: repo }));
  const template = app.synth().getStackByName('TestStack').template as {
    Resources: Record<string, FunctionResource>;
  };
  return Object.fromEntries(
    Object.entries(template.Resources).filter(([, r]) => r.Type === 'AWS::Lambda::Function'),
  );
}

const entry = () => join(repo, 'src', 'routes', 'thing', 'thing.handler.ts');

const nodejs = (stack: Stack, id: string, extra: Record<string, unknown> = {}) =>
  new NodejsFunction(stack, id, {
    entry: entry(),
    runtime: Runtime.NODEJS_24_X,
    architecture: Architecture.ARM_64,
    depsLockFilePath: join(repo, 'pnpm-lock.yaml'),
    environment: { DB_HOST: 'real-cluster' },
    ...extra,
  });

const only = (fns: Record<string, FunctionResource>) => Object.values(fns)[0] as FunctionResource;

describe('SAMLocalAspect', () => {
  it('runs a NodejsFunction from its own entry, relative to the repo, on the default architecture', () => {
    let captured: NodejsFunction | undefined;
    const fn = only(
      synth((stack) => {
        captured = nodejs(stack, 'Thing');
      }),
    );

    // capture-entries recorded the entry as the function bound its code.
    expect(captured?.node.metadata.find((m) => m.type === NODEJS_ENTRY_METADATA)?.data).toBe(
      entry(),
    );
    expect(fn.Properties.Handler).toBe('.sam/wrapper.handler');
    expect(fn.Properties.Environment?.Variables?.['TARGET_HANDLER']).toBe(
      'src/routes/thing/thing.handler.ts',
    );
    expect(fn.Properties.Environment?.Variables?.['DSQL_LOCAL_ENDPOINT']).toBe('sam-dsql-emulator');
    expect(fn.Properties.Architectures).toBeUndefined();
    expect(fn.Properties.Timeout).toBe(30);
    expect(fn.Metadata?.['sam:migrator']).toBeUndefined();
  });

  it('lets sam:source-entry name the handler, absolute or relative', () => {
    const fns = synth((stack) => {
      const plain = new LambdaFunction(stack, 'Plain', {
        runtime: Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: Code.fromInline('exports.handler = async () => ({})'),
      });
      plain.node.addMetadata('sam:source-entry', entry());
      const relative = new LambdaFunction(stack, 'Relative', {
        runtime: Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: Code.fromInline('exports.handler = async () => ({})'),
      });
      relative.node.addMetadata('sam:source-entry', 'src/other.handler.ts');
    });

    const handlers = Object.values(fns).map(
      (fn) => fn.Properties.Environment?.Variables?.['TARGET_HANDLER'],
    );
    expect(handlers.toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      'src/other.handler.ts',
      'src/routes/thing/thing.handler.ts',
    ]);
  });

  it('marks a migrator, with its local-only environment and a longer timeout', () => {
    const fns = synth((stack) => {
      nodejs(stack, 'Migrator').node.addMetadata('sam:migrator', {
        event: { direction: 'up' },
        order: 2,
        environment: { DB_HOST: 'sam-dsql-emulator' },
      });
      nodejs(stack, 'Defaults').node.addMetadata('sam:migrator', true);
    });
    const [migrator, defaults] = ['Migrator', 'Defaults'].map(
      (id) => Object.entries(fns).find(([key]) => key.startsWith(id))?.[1],
    );

    expect(migrator?.Metadata?.['sam:migrator']).toEqual({ event: { direction: 'up' }, order: 2 });
    expect(migrator?.Properties.Environment?.Variables?.['DB_HOST']).toBe('sam-dsql-emulator');
    expect(migrator?.Properties.Timeout).toBe(900);
    expect(defaults?.Metadata?.['sam:migrator']).toEqual({ event: {}, order: 0 });
    expect(defaults?.Properties.Environment?.Variables?.['DB_HOST']).toBe('real-cluster');
  });

  it('leaves a function with no source alone, apart from its architecture', () => {
    const fn = only(
      synth(
        (stack) =>
          new LambdaFunction(stack, 'Inline', {
            runtime: Runtime.NODEJS_24_X,
            handler: 'index.handler',
            architecture: Architecture.ARM_64,
            code: Code.fromInline('exports.handler = async () => ({})'),
          }),
      ),
    );

    expect(fn.Properties.Handler).toBe('index.handler');
    expect(fn.Properties.Architectures).toBeUndefined();
  });

  it('refuses a handler outside the repo, which the container cannot see', () => {
    expect(() =>
      synth((stack) => {
        const fn = new LambdaFunction(stack, 'Outside', {
          runtime: Runtime.NODEJS_24_X,
          handler: 'index.handler',
          code: Code.fromInline('exports.handler = async () => ({})'),
        });
        fn.node.addMetadata('sam:source-entry', join(tmpdir(), 'elsewhere.handler.ts'));
      }),
    ).toThrow('is outside the repo root');
  });

  it('does nothing on a normal (deploy) synth', () => {
    vi.stubEnv('SAM_LOCAL', undefined);
    const fn = only(synth((stack) => nodejs(stack, 'Thing')));

    expect(fn.Properties.Handler).toBe('index.handler');
    expect(fn.Properties.Architectures).toEqual(['arm64']);
  });
});
