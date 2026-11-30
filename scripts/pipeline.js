// Whether a step is skipped in a pipeline, per versions.json's `pipelineSkips`.
//
// Plain JS with no dependencies: the install scripts and the git hook use it,
// and they run before anything is built or installed.
//
//   node scripts/pipeline.js <step>   exits 0 when the step is skipped, 1 when it runs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isCI(env = process.env) {
  const value = env.CI;
  return value !== undefined && value !== '' && value !== 'false' && value !== '0';
}

export function skipsInPipeline(step, env = process.env) {
  if (!isCI(env)) return false;
  const versions = JSON.parse(readFileSync(new URL('../versions.json', import.meta.url), 'utf8'));
  return versions.pipelineSkips?.[step] === true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(skipsInPipeline(process.argv[2]) ? 0 : 1);
}
