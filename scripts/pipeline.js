// Whether a step is skipped in a pipeline, per versions.json's `pipelineSkips`.
//
// Plain JS with no dependencies: the install scripts and the git hook use it,
// and they run before anything is built or installed.
//
//   node scripts/pipeline.js <step>   exits 0 when the step is skipped, 1 when it runs
import { readFileSync, realpathSync } from 'node:fs';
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

// Run as a command (the git hook), not imported. Compared as real paths: a package
// reaches this through pnpm's node_modules symlink, and Node runs the module from
// its real path, so the two never match as given - and exiting 0 here unrun would
// read as "skipped", turning every developer's hooks off.
const invoked = process.argv[1] === undefined ? undefined : realpathSync(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) {
  process.exit(skipsInPipeline(process.argv[2]) ? 0 : 1);
}
