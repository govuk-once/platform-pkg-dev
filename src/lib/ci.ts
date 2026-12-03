import { PIPELINE_SKIPS } from '../versions.js';

/**
 * True in a pipeline. GitHub Actions and most other CI systems set `CI`;
 * `CI=false` or `CI=0` opts back out, e.g. to debug a pipeline step locally.
 *
 * Pipelines get no developer-machine steps (gds-cli role assumption, git hook
 * wiring) and no changes to versions or files: what they build is what was committed.
 */
export function isCI(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env['CI'];
  return value !== undefined && value !== '' && value !== 'false' && value !== '0';
}

/** The steps versions.json's `pipelineSkips` can switch off in a pipeline. */
export type PipelineStep = 'installLogin' | 'installHooks' | 'gitHooks' | 'syncWrites';

/** True when running in a pipeline and versions.json skips this step there. */
export function skipsInPipeline(
  step: PipelineStep,
  env: NodeJS.ProcessEnv = process.env,
  skips: Readonly<Record<string, boolean | readonly string[]>> = PIPELINE_SKIPS,
): boolean {
  return isCI(env) && skips[step] === true;
}

/**
 * pre-commit's SKIP for a pipeline: versions.json's `preCommitHooks` added to any
 * SKIP the pipeline already set. Outside a pipeline, SKIP is left as it was.
 */
export function pipelineSkip(
  env: NodeJS.ProcessEnv = process.env,
  skips: Readonly<Record<string, boolean | readonly string[]>> = PIPELINE_SKIPS,
): string | undefined {
  const own = env['SKIP'];
  const hooks = skips['preCommitHooks'];
  if (!isCI(env) || !Array.isArray(hooks)) return own;

  const ids = [...(own ?? '').split(','), ...hooks].map((id) => id.trim()).filter(Boolean);
  return [...new Set(ids)].join(',');
}
