import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundle } from '../lib/bundle.js';
import { bold, fail, info } from '../lib/log.js';

export const CDK_APP_USAGE = `${bold('dev cdk:app')} - bundle and run the CDK app

Usage
  dev cdk:app [entry]

cdk.json's \`app\` command, so \`cdk synth\`, \`cdk deploy\`, \`dev synth\` and
\`dev sam:start\` all run the app through it.

Bundles the entry (default: bin/app.ts, relative to the current directory) and
everything it imports with esbuild, runs the bundle with Node, then deletes it.
Relative imports can be written without an extension, or with .js, as in any
TypeScript project. Installed packages are left out of the bundle and load from
node_modules as normal.
`;

/**
 * sam/capture-entries, preloaded on SAM_LOCAL synths: compiled in dist/sam/, or
 * the source itself when this runs from source (Node strips its types).
 */
const COMPILED_CAPTURE_ENTRIES = fileURLToPath(
  new URL('../sam/capture-entries.js', import.meta.url),
);
const CAPTURE_ENTRIES = existsSync(COMPILED_CAPTURE_ENTRIES)
  ? COMPILED_CAPTURE_ENTRIES
  : fileURLToPath(new URL('../../sam/capture-entries.ts', import.meta.url));

/** Prefix of the temporary bundle; also listed in the generated .gitignore. */
export const BUNDLE_PREFIX = '.cdk-app-';

export async function runCdkApp(argv: readonly string[]): Promise<number> {
  if (argv[0] === '--help' || argv[0] === '-h') {
    info(CDK_APP_USAGE);
    return 0;
  }

  const entry = resolve(process.cwd(), argv[0] ?? 'bin/app.ts');
  if (!existsSync(entry)) fail(`CDK app entry not found: ${entry}`);

  // Written next to the entry so paths the app builds from its own location still
  // point where they did. Per-process, so concurrent synths do not collide.
  const outfile = join(dirname(entry), `${BUNDLE_PREFIX}${process.pid}.mjs`);

  // import.meta.dirname and friends keep each source file's own location, so a
  // stack in lib/stacks/ builds paths from lib/stacks/, not from the bundle.
  await bundle({
    entryPoints: [entry],
    outfile,
    platform: 'node',
    target: 'node24',
    packages: 'external',
  });

  // SAM local synths record each NodejsFunction's entry for the SAM aspect.
  const preload =
    process.env['SAM_LOCAL'] === 'true' ? ['--import', pathToFileURL(CAPTURE_ENTRIES).href] : [];

  try {
    const result = spawnSync(process.execPath, ['--enable-source-maps', ...preload, outfile], {
      stdio: 'inherit',
      env: process.env,
    });
    if (result.error !== undefined) fail(`Failed to run the CDK app: ${result.error.message}`);
    return result.status ?? 1;
  } finally {
    await rm(outfile, { force: true });
  }
}
