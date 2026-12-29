import { delimiter, join } from 'node:path';

/**
 * The environment with the package's node_modules/.bin first on PATH - as pnpm
 * scripts run - so the commands a CDK app is started with (cdk.json's `app`,
 * e.g. `tsx bin/main.app.ts`) resolve to the package's own pinned tools when
 * `dev synth` runs it, and not only under `pnpm run`.
 */
export function withPackageBins(
  packageRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const bins = join(packageRoot, 'node_modules', '.bin');
  const path = env['PATH'];
  if (path?.split(delimiter).includes(bins)) return { ...env };
  return { ...env, PATH: path === undefined || path === '' ? bins : `${bins}${delimiter}${path}` };
}
