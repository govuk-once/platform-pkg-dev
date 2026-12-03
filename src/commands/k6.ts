import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { bundle } from '../lib/bundle.js';
import { testBaseUrl } from '../lib/sam-local.js';
import { ensureK6 } from '../lib/k6-bin.js';
import { bold, error, fail, info, ok, step } from '../lib/log.js';
import { findTestFiles, testPackageDir } from '../lib/test-files.js';
import type { RunContext } from './run.js';

export const K6_USAGE = `${bold('dev k6')} - run the load tests

Usage
  dev k6 [file...] [-- k6 run options]

Runs the given *.k6.ts scripts, or every one in the test package (src/ when it
is its own package). Each is bundled first, so a script may import with .js and
use @govuk-connect/dev/k6 (baseUrl, devK6Options). Options after -- go to
\`k6 run\`.

Scripts call the API at BASE_URL (from the environment or .env; default
http://127.0.0.1:<SAM_PORT, else 3000>, which is
\`dev sam:start --built\` - bundled once and served warm, so results measure
your code rather than per-request rebuilding). The pinned k6 is installed into
node_modules/.bin on first use, from ~/.gds-dev/cache when available.
`;

/** Prefix of each temporary script bundle; also listed in the generated .gitignore. */
export const K6_BUNDLE_PREFIX = '.k6-';

/** k6's own modules and remote imports stay as imports; k6 resolves them itself. */
const K6_EXTERNAL = ['k6', 'k6/*', 'https://*', 'http://*'];

export async function runK6(argv: readonly string[], context: RunContext): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    info(K6_USAGE);
    return 0;
  }

  const split = argv.indexOf('--');
  const named = split === -1 ? argv : argv.slice(0, split);
  const k6Args = split === -1 ? [] : argv.slice(split + 1);

  const dir = testPackageDir(context.cwd);
  const scripts =
    named.length > 0
      ? named.map((file) => resolve(context.cwd, file))
      : (await findTestFiles(dir, '**/*.k6.ts')).map((file) => join(dir, file));

  for (const script of scripts) if (!existsSync(script)) fail(`No such script: ${script}`);
  if (scripts.length === 0) {
    info(`No *.k6.ts scripts in ${relative(context.cwd, dir) || '.'}.`);
    return 0;
  }

  const k6 = await ensureK6(context.cwd);
  if (k6 === undefined) return 1;

  let failed = 0;
  for (const script of scripts) {
    // Beside the script, so a k6 open('./data.json') still resolves.
    const outfile = join(
      dirname(script),
      `${K6_BUNDLE_PREFIX}${process.pid}-${basename(script, '.ts')}.mjs`,
    );
    step(`k6 run ${relative(context.cwd, script)}`);
    try {
      await bundle({
        entryPoints: [script],
        outfile,
        platform: 'neutral',
        target: 'es2022',
        mainFields: ['module', 'main'],
        external: K6_EXTERNAL,
      });
      const result = spawnSync(k6, ['run', ...k6Args, outfile], {
        cwd: dirname(script),
        stdio: 'inherit',
        env: { ...process.env, BASE_URL: testBaseUrl(context.cwd) },
      });
      if ((result.status ?? 1) !== 0) failed += 1;
    } finally {
      await rm(outfile, { force: true });
    }
  }

  if (failed > 0)
    error(`${failed} of ${scripts.length} load test${scripts.length === 1 ? '' : 's'} failed.`);
  else ok(`${scripts.length} load test${scripts.length === 1 ? '' : 's'} passed.`);
  return failed > 0 ? 1 : 0;
}
