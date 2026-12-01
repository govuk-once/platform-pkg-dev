import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { bundle } from '../lib/bundle.js';
import { testBaseUrl } from '../lib/sam-local.js';
import { bold, dim, fail, info, step } from '../lib/log.js';
import { findTestFiles, testPackageDir } from '../lib/test-files.js';
import type { RunContext } from './run.js';

export const CUCUMBER_USAGE = `${bold('dev cucumber')} - run the feature tests

Usage
  dev cucumber [cucumber-js options]

Runs every *.feature in the test package (src/ when it is its own package),
with every *.steps.ts bundled and loaded as the step definitions - so steps may
import with .js like the rest of src/. Options are passed to cucumber-js.

Features call the API at BASE_URL (from the environment or .env; default
http://127.0.0.1:<SAM_PORT, else 3000>, which is
\`dev sam:start --built\`); set it to run them against a deployed environment.
Config comes from <test package>/cucumber.mjs, which extends
@govuk-connect/dev/cucumber.
`;

/** Prefix of the temporary step bundle; also listed in the generated .gitignore. */
export const STEPS_BUNDLE_PREFIX = '.cucumber-steps-';

const CONFIG_FILES = ['cucumber.mjs', 'cucumber.js', 'cucumber.cjs', 'cucumber.json'];

export async function runCucumber(argv: readonly string[], context: RunContext): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    info(CUCUMBER_USAGE);
    return 0;
  }

  const dir = testPackageDir(context.cwd);

  // The package's own Cucumber, not one inside the dev package: step definitions
  // only register with the copy of @cucumber/cucumber that runs them.
  const cucumber = [dir, context.cwd]
    .map((d) => join(d, 'node_modules', '.bin', 'cucumber-js'))
    .find((bin) => existsSync(bin));
  if (cucumber === undefined) {
    fail(
      'Cucumber is not installed for this package.',
      'Add @cucumber/cucumber to its package.json (`dev cdk:init --sam` does), then `pnpm install`.',
    );
  }

  const steps = await findTestFiles(dir, '**/*.steps.ts');
  step(
    `${steps.length} step definition file${steps.length === 1 ? '' : 's'} in ${relative(context.cwd, dir) || '.'}`,
  );

  // One bundle for all steps, written into the test package so its imports -
  // @cucumber/cucumber above all - resolve from that package's node_modules.
  const outfile = join(dir, `${STEPS_BUNDLE_PREFIX}${process.pid}.mjs`);
  await bundle({
    stdin: {
      contents: steps.map((file) => `import ${JSON.stringify('./' + file)};`).join('\n'),
      resolveDir: dir,
      sourcefile: 'steps.ts',
      loader: 'ts',
    },
    outfile,
    platform: 'node',
    target: 'node24',
    packages: 'external',
  });

  // Without a config file, run the shared defaults' features directly.
  const hasConfig = CONFIG_FILES.some((file) => existsSync(join(dir, file)));
  const args = ['--import', outfile, ...(hasConfig ? [] : ['--strict', '**/*.feature']), ...argv];
  if (!hasConfig)
    info(
      dim(`  No cucumber.mjs in ${relative(context.cwd, dir) || '.'} - using the shared defaults.`),
    );

  try {
    const result = spawnSync(cucumber, args, {
      cwd: dir,
      stdio: 'inherit',
      env: { ...process.env, BASE_URL: testBaseUrl(context.cwd) },
    });
    if (result.error !== undefined) fail(`Failed to run cucumber-js: ${result.error.message}`);
    return result.status ?? 1;
  } finally {
    await rm(outfile, { force: true });
  }
}
