import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { skipsInPipeline } from './pipeline.js';

// 1. Skip in a pipeline (versions.json pipelineSkips.installLogin): it
// authenticates itself, e.g. an OIDC role and CodeArtifact login step, and has
// no gds-cli to assume a role with.
if (skipsInPipeline('installLogin')) {
  process.exit(0);
}

// 2. Skip if .githooks hasn't been scaffolded yet
const cwd = process.env.INIT_CWD || process.cwd();
if (!existsSync(join(cwd, '.githooks'))) {
  process.exit(0);
}

// 3. Resolve path to dist/cli.js
const __dirname = dirname(fileURLToPath(import.meta.url));
const cliPath = join(__dirname, '..', 'dist', 'cli.js');

// 4. Skip if the package hasn't been built yet
if (!existsSync(cliPath)) {
  process.exit(0);
}

// 5. Execute hooks install
try {
  execSync(`node "${cliPath}" codeArtifactAuthorise`, {
    cwd,
    stdio: 'inherit',
  });
} catch {
  // Gracefully handle or ignore failure during lifecycle hooks
  process.exit(0);
}
