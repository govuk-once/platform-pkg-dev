import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { BRUNO_REQUESTS_DIR, brunoCollection, type OpenApiDocument } from '../lib/bruno.js';
import { parseDotenv } from '../lib/env.js';
import { bold, dim, fail, info, ok } from '../lib/log.js';
import { samPort } from '../lib/sam-local.js';
import type { RunContext } from './run.js';

const DEFAULT_SPEC = join('docs', 'openapi.json');
/** The package's own variable values; optional, and committed - not for secrets. */
const DEFAULT_VARIABLES = join('docs', 'bruno.env');
// Beside the spec it is generated from.
const DEFAULT_OUT = join('docs', 'bruno');

export const BRUNO_USAGE = `${bold('dev bruno')} - write a Bruno collection from the OpenAPI spec

Usage
  dev bruno [options]

Reads ${DEFAULT_SPEC} and writes a Bruno collection to ${DEFAULT_OUT}/: open that folder
in Bruno once ("Open Collection") and every operation is in it. Does nothing
when the package has no spec. The dev-bruno pre-commit hook runs this, after
any hook that regenerates the spec, so the collection is committed with it.

Every value a request sends is a collection variable ({{service}}, {{serviceId}},
...), one per field name, with baseUrl defaulting to \`dev sam:start\` on SAM_PORT.
Set your own in ${DEFAULT_VARIABLES} as NAME=value lines; otherwise each takes the
spec's example, default or enum value, else a placeholder.

Requests (${DEFAULT_OUT}/${BRUNO_REQUESTS_DIR}/) and the collection settings are rewritten every time.
The environments - local (\`dev sam:start\`, on SAM_PORT) and aws - are only
written when missing, so they keep your edits.

Options
  --spec <path>  The OpenAPI spec, relative to the package (default: ${DEFAULT_SPEC})
  --out <dir>    The collection folder (default: ${DEFAULT_OUT})
  --vars <path>  Variable values, .env format (default: ${DEFAULT_VARIABLES})
  --stage        git add what was written (the pre-commit hook uses this)
  --cwd <path>   Run against this package instead of the current directory
`;

async function listBru(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).filter((file) => file.endsWith('.bru'));
}

export async function runBruno(argv: readonly string[], context: RunContext): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      spec: { type: 'string' },
      out: { type: 'string' },
      vars: { type: 'string' },
      stage: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help === true) {
    info(BRUNO_USAGE);
    return 0;
  }

  const specPath = values.spec ?? DEFAULT_SPEC;
  const specFile = join(context.cwd, specPath);
  // A package without an API simply has nothing to generate.
  if (!existsSync(specFile)) {
    if (values.spec !== undefined) fail(`No OpenAPI spec at ${specPath}.`);
    return 0;
  }

  let spec: OpenApiDocument;
  try {
    spec = JSON.parse(readFileSync(specFile, 'utf8')) as OpenApiDocument;
  } catch (error) {
    return fail(`${specPath} is not valid JSON: ${(error as Error).message}`);
  }

  const variablesPath = values.vars ?? DEFAULT_VARIABLES;
  const variablesFile = join(context.cwd, variablesPath);
  if (values.vars !== undefined && !existsSync(variablesFile))
    fail(`No variables file at ${variablesPath}.`);
  const variables = existsSync(variablesFile)
    ? parseDotenv(readFileSync(variablesFile, 'utf8'))
    : {};

  const outDir = join(context.cwd, values.out ?? DEFAULT_OUT);
  const files = brunoCollection(spec, {
    localBaseUrl: `http://127.0.0.1:${samPort(context.cwd)}`,
    specPath,
    variables,
    variablesPath,
  });

  const changed: string[] = [];
  const write = async (file: string, content: string): Promise<void> => {
    const path = join(outDir, file);
    if (existsSync(path) && (await readFile(path, 'utf8')) === content) return;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
    changed.push(file);
  };

  for (const [file, content] of Object.entries(files.generated)) await write(file, content);
  for (const [file, content] of Object.entries(files.seeded)) {
    if (!existsSync(join(outDir, file))) await write(file, content);
  }

  // Requests for operations no longer in the spec.
  const requestsDir = join(outDir, BRUNO_REQUESTS_DIR);
  for (const file of await listBru(requestsDir)) {
    const key = `${BRUNO_REQUESTS_DIR}/${file}`;
    if (files.generated[key] === undefined) {
      await rm(join(requestsDir, file));
      changed.push(`${key} (removed)`);
    }
  }

  const outRel = relative(context.cwd, outDir) || '.';
  if (changed.length === 0) {
    info(dim(`${outRel}/ is up to date with ${specPath}`));
  } else {
    for (const file of changed) ok(join(outRel, file));
  }

  if (values.stage === true && changed.length > 0) {
    // As a hook: stage the collection with the commit, like the spec it came from.
    const add = spawnSync('/usr/bin/git', ['add', '--all', '--', outRel], {
      cwd: context.cwd,
      stdio: 'inherit',
    });
    if ((add.status ?? 1) !== 0) return fail(`git add ${outRel} failed.`);
  }

  return 0;
}
