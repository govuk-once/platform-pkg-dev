import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * `dev sam:start --built`: bundle every Lambda once, ahead of time, instead of
 * the hot-reload wrapper bundling on each request. What load and feature tests
 * then measure is the handler, not esbuild.
 *
 * Bundled the same way the wrapper bundles - against the handler's own package
 * (normally src/), with the AWS SDK left to the runtime unless the package
 * declares it - so built and hot-reload runs behave alike.
 */

interface LambdaResource {
  Type?: string;
  Properties?: {
    Handler?: string;
    Environment?: { Variables?: Record<string, unknown> };
  };
  Metadata?: Record<string, unknown>;
}

/** Resolved Lambda resource and build output paths for a single `TARGET_HANDLER` bundle. */
interface LambdaBuildTarget {
  id: string;
  resource: LambdaResource;
  variables: Record<string, unknown>;
  target: string;
  outDir: string;
}

export interface BuildableTemplate {
  Resources?: Record<string, unknown>;
}

/** The handler's own package: the nearest directory with a package.json. */
export function packageDirFor(entry: string, repoRoot: string): string {
  let dir = dirname(entry);
  while (dir.startsWith(repoRoot)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    if (dir === repoRoot) break;
    dir = dirname(dir);
  }
  return repoRoot;
}

/** Undeclared @aws-sdk imports come from the Lambda runtime; declared ones are bundled. */
function awsSdkExternals(declared: ReadonlySet<string>): Plugin {
  return {
    name: 'aws-sdk-externals',
    setup(build) {
      build.onResolve({ filter: /^(@aws-sdk\/|aws-sdk$)/ }, (args) => {
        if (args.importer.includes(`${sep}node_modules${sep}`)) return undefined;
        const name = args.path.startsWith('@')
          ? args.path.split('/').slice(0, 2).join('/')
          : args.path;
        return declared.has(name) ? undefined : { path: args.path, external: true };
      });
    },
  };
}

/** Runs first in a built bundle: UTC in place of SAM's unresolvable TZ. */
export const LOCAL_TZ_FIX = "if (process.env.TZ === ':/etc/localtime') process.env.TZ = 'UTC';";

async function bundleHandler(entry: string, outfile: string, repoRoot: string): Promise<void> {
  const pkgDir = packageDirFor(entry, repoRoot);
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const tsconfig = join(pkgDir, 'tsconfig.json');

  const { build } = await import('esbuild');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    // CommonJS: the built directory is mounted alone as /var/task, with no
    // package.json declaring ESM, so the runtime loads index.js as CommonJS.
    format: 'cjs',
    sourcemap: 'inline',
    logLevel: 'warning',
    // As the hot-reload wrapper does: SAM's image sets TZ=:/etc/localtime, which
    // Powertools cannot resolve; TZ is reserved, so it is set here, not in the template.
    banner: { js: LOCAL_TZ_FIX },
    absWorkingDir: pkgDir,
    ...(existsSync(tsconfig) ? { tsconfig } : {}),
    plugins: [awsSdkExternals(new Set(Object.keys(manifest.dependencies ?? {})))],
  });
}

/**
 * Bundles each wrapped Lambda (the SAM aspect's TARGET_HANDLER) into
 * <samOut>/built/<LogicalId>/index.js and points the function at it. Returns
 * how many were built.
 */
export async function buildHandlers(
  template: BuildableTemplate,
  samOut: string,
  repoRoot: string,
): Promise<number> {
  const items: LambdaBuildTarget[] = [];

  for (const [id, raw] of Object.entries(template.Resources ?? {})) {
    const resource = raw as LambdaResource;
    if (resource.Type !== 'AWS::Lambda::Function') continue;

    const variables = resource.Properties?.Environment?.Variables;
    const target = variables?.['TARGET_HANDLER'];
    if (
      typeof target !== 'string' ||
      resource.Properties === undefined ||
      variables === undefined
    ) {
      continue;
    }

    items.push({
      id,
      resource,
      variables,
      target,
      outDir: join(samOut, 'built', id),
    });
  }

  await Promise.all(items.map((item) => buildSingleHandler(item, samOut, repoRoot)));
  return items.length;
}

/**
 * Bundles a single wrapped Lambda function into `<samOut>/built/<id>/index.js`
 * and updates its template properties and SAM asset metadata.
 */
async function buildSingleHandler(
  item: LambdaBuildTarget,
  samOut: string,
  repoRoot: string,
): Promise<void> {
  const { resource, variables, target, outDir } = item;
  await mkdir(outDir, { recursive: true });
  await bundleHandler(join(repoRoot, target), join(outDir, 'index.js'), repoRoot);

  if (resource.Properties !== undefined) {
    resource.Properties.Handler = 'index.handler';
  }
  delete variables['TARGET_HANDLER'];
  // SAM CLI reads a CDK function's code location from this, relative to the template.
  resource.Metadata = { ...resource.Metadata, 'aws:asset:path': relative(samOut, outDir) };
}
