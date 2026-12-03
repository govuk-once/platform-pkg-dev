import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bold, fail, info, ok } from '../lib/log.js';
import type { RunContext } from './run.js';

const NAME = '@govuk-connect/dev';
const LOCAL = 'file:../platform-pkg-dev';

export const TOGGLE_LOCAL_USAGE = `${bold('dev toggle-local')} - point ${NAME} at ${LOCAL}, or back

Flips the package.json reference between the local checkout and the published
version. Run pnpm install afterwards.
`;

export function runToggleLocal(argv: readonly string[], context: RunContext): number {
  if (argv.includes('--help') || argv.includes('-h')) {
    info(TOGGLE_LOCAL_USAGE);
    return 0;
  }

  const path = join(context.cwd, 'package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps =
    manifest.devDependencies?.[NAME] === undefined
      ? manifest.dependencies
      : manifest.devDependencies;
  const current = deps?.[NAME];
  if (deps === undefined || current === undefined)
    fail(`${NAME} is not a dependency of this package.`);

  if (current === LOCAL) {
    // Back to the version of the dev package running this command.
    const own = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    deps[NAME] = `^${own.version}`;
  } else {
    if (!existsSync(join(context.cwd, '../platform-pkg-dev/package.json')))
      fail('No ../platform-pkg-dev checkout next to this package.');
    deps[NAME] = LOCAL;
  }

  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  ok(`${NAME} ${current} -> ${deps[NAME]} (now run pnpm install)`);
  return 0;
}
