import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildAwsDac, type CfnTemplate } from '../lib/aws-dac.js';
import { ensureAwsdac } from '../lib/awsdac-bin.js';
import { isCI } from '../lib/ci.js';
import { bold, fail, info, ok, step } from '../lib/log.js';
import { substitute, TEMPLATES_ROOT } from '../lib/render.js';
import type { RunContext } from './run.js';
import { readAwsConfig } from './synth.js';

const DEFAULT_INPUT = join('docs', 'aws-dac.yaml');
/** Where `dev synth` leaves the synthesised app. */
const DEFAULT_ASSEMBLY = join('cdk', 'cdk.out');

export const DOCS_ARCH_USAGE = `${bold('dev docs:arch')} - render the architecture diagram

Usage
  dev docs:arch [options]

Renders ${DEFAULT_INPUT} - an awsdac (AWS diagram-as-code) file - to an image beside
it (docs/aws-dac.png), with the official AWS icons, using the pinned awsdac,
installed into node_modules/.bin on first use. Does nothing when the package has
no ${DEFAULT_INPUT}, and in a pipeline (CI set): the diagram is drawn on developers'
machines and committed. The dev-docs-arch pre-commit hook runs this whenever the
file changes, and commits the image with it.

The file is written by hand: groups, layout and links are yours to arrange. See
https://github.com/awslabs/diagram-as-code/blob/main/doc/introduction.md. To start,
\`dev docs:arch --init\` writes a small example; \`--init --from-cdk\` drafts one
from the CDK app instead - a box per stack, its APIs, functions and data stores
laid out by what calls what, and links between them, including across stacks
through SSM parameters. Run \`dev synth\` first: it reads the synthesised app.

Options
  --input <path>   The diagram, relative to the package (default: ${DEFAULT_INPUT})
  --output <path>  The image (default: the input, as .png)
  --init           Write a starter ${DEFAULT_INPUT}, if there is none
  --from-cdk       With --init: draft it from the synthesised CDK app
  --assembly <dir> The synthesised app for --from-cdk (default: ${DEFAULT_ASSEMBLY})
  --force          With --init: replace an existing ${DEFAULT_INPUT}
  --stage          git add the image (the pre-commit hook uses this)
  --cwd <path>     Run against this package instead of the current directory
`;

async function packageName(cwd: string): Promise<string> {
  try {
    const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')) as {
      name?: string;
    };
    return manifest.name ?? 'this package';
  } catch {
    return 'this package';
  }
}

/** A first diagram from the stacks in a synthesised cloud assembly. */
async function draftFromCdk(cwd: string, assemblyPath: string): Promise<string> {
  const assembly = resolve(cwd, assemblyPath);
  const templates = existsSync(assembly)
    ? (await readdir(assembly))
        .filter((file) => file.endsWith('.template.json'))
        .toSorted((a, b) => a.localeCompare(b))
    : [];
  if (templates.length === 0) {
    fail(
      `No synthesised stacks in ${assemblyPath}.`,
      'Run `dev synth` first, or pass --assembly <dir> for a cdk.out elsewhere.',
    );
  }
  const stacks = await Promise.all(
    templates.map(async (file) => ({
      name: file.replace(/\.template\.json$/, ''),
      template: JSON.parse(await readFile(join(assembly, file), 'utf8')) as CfnTemplate,
    })),
  );
  return buildAwsDac(stacks, { region: readAwsConfig(cwd).region ?? 'eu-west-2' });
}

export async function runDocsArch(argv: readonly string[], context: RunContext): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      input: { type: 'string' },
      output: { type: 'string' },
      init: { type: 'boolean' },
      'from-cdk': { type: 'boolean' },
      assembly: { type: 'string' },
      force: { type: 'boolean' },
      stage: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help === true) {
    info(DOCS_ARCH_USAGE);
    return 0;
  }

  // Never in a pipeline: it downloads awsdac and the AWS icon deck, and the image
  // it would draw is the one already committed with the diagram.
  if (isCI()) {
    info('CI detected - docs:arch skipped; the diagram is rendered on commit.');
    return 0;
  }

  const inputPath = values.input ?? DEFAULT_INPUT;
  const input = join(context.cwd, inputPath);

  if (values.init === true || values['from-cdk'] === true) {
    if (existsSync(input) && values.force !== true) {
      info(`${inputPath} already exists - left as it is (--force to replace it).`);
      return 0;
    }
    const starter =
      values['from-cdk'] === true
        ? await draftFromCdk(context.cwd, values.assembly ?? DEFAULT_ASSEMBLY)
        : substitute(await readFile(join(TEMPLATES_ROOT, 'docs', 'aws-dac.yaml'), 'utf8'), {
            packageName: await packageName(context.cwd),
          });
    await mkdir(dirname(input), { recursive: true });
    await writeFile(input, starter);
    ok(`${inputPath} - a starting point; edit it, then \`dev docs:arch\``);
    return 0;
  }

  // A package without a diagram simply has nothing to render.
  if (!existsSync(input)) {
    if (values.input !== undefined) fail(`No diagram at ${inputPath}.`);
    return 0;
  }

  const outputPath = values.output ?? inputPath.replace(/\.ya?ml$/, '') + '.png';
  const output = join(context.cwd, outputPath);

  const awsdac = await ensureAwsdac(context.cwd);
  if (awsdac === undefined) return 1;

  step(`awsdac ${inputPath} -> ${outputPath}`);
  await mkdir(dirname(output), { recursive: true });
  // -f: the image is regenerated, never asked about.
  const result = spawnSync(awsdac, [input, '--output', output, '--force'], {
    cwd: context.cwd,
    stdio: 'inherit',
  });
  if (result.error !== undefined) fail(`Failed to run awsdac: ${result.error.message}`);
  if ((result.status ?? 1) !== 0 || !existsSync(output)) {
    fail(`awsdac could not render ${inputPath}.`, 'Check the YAML against the awsdac docs above.');
  }
  ok(relative(context.cwd, output));

  if (values.stage === true) {
    // As a hook: commit the image with the diagram it was drawn from.
    const add = spawnSync('/usr/bin/git', ['add', '--', outputPath], {
      cwd: context.cwd,
      stdio: 'inherit',
    });
    if ((add.status ?? 1) !== 0) return fail(`git add ${outputPath} failed.`);
  }

  return 0;
}
