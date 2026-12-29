import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ensureAwsdac = vi.fn<(root: string) => Promise<string | undefined>>();
vi.mock('../lib/awsdac-bin.js', () => ({ ensureAwsdac: (root: string) => ensureAwsdac(root) }));

vi.mock('../lib/log.js', () => ({
  bold: (s: string) => s,
  info: vi.fn(),
  ok: vi.fn(),
  step: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
}));

import { info, ok } from '../lib/log.js';
import { DOCS_ARCH_USAGE, runDocsArch } from './docs-arch.js';

let cwd: string;
let log: string;

/**
 * A stand-in awsdac: records its arguments, then writes the --output image -
 * or, with FAKE_AWSDAC_STATUS set, fails without one.
 */
function fakeAwsdac(): string {
  const bin = join(cwd, 'bin', 'awsdac');
  mkdirSync(join(bin, '..'), { recursive: true });
  writeFileSync(
    bin,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(args));`,
      'if (process.env.FAKE_AWSDAC_STATUS) process.exit(Number(process.env.FAKE_AWSDAC_STATUS));',
      "fs.writeFileSync(args[args.indexOf('--output') + 1], 'png');",
      '',
    ].join('\n'),
  );
  chmodSync(bin, 0o755);
  return bin;
}

const diagram = (path = join(cwd, 'docs', 'aws-dac.yaml')) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, 'Diagram: {}\n');
};

beforeEach(() => {
  vi.clearAllMocks();
  // The suite itself runs in a pipeline, where the command skips everything.
  vi.stubEnv('CI', undefined);
  vi.stubEnv('FAKE_AWSDAC_STATUS', undefined);
  for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) vi.stubEnv(name, undefined);
  cwd = mkdtempSync(join(tmpdir(), 'dev-docs-arch-'));
  log = join(cwd, 'awsdac.args.json');
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'connect-foo' }));
  ensureAwsdac.mockResolvedValue(fakeAwsdac());
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cwd, { recursive: true, force: true });
});

describe('runDocsArch', () => {
  it('prints its usage for --help', async () => {
    expect(await runDocsArch(['--help'], { cwd })).toBe(0);
    expect(info).toHaveBeenCalledWith(DOCS_ARCH_USAGE);
  });

  it('does nothing in a package without a diagram', async () => {
    expect(await runDocsArch([], { cwd })).toBe(0);
    expect(ensureAwsdac).not.toHaveBeenCalled();
  });

  it('renders docs/aws-dac.yaml to docs/aws-dac.png with the pinned awsdac', async () => {
    diagram();

    expect(await runDocsArch([], { cwd })).toBe(0);

    const args = JSON.parse(readFileSync(log, 'utf8')) as string[];
    expect(args).toEqual([
      join(cwd, 'docs', 'aws-dac.yaml'),
      '--output',
      join(cwd, 'docs', 'aws-dac.png'),
      '--force',
    ]);
    expect(existsSync(join(cwd, 'docs', 'aws-dac.png'))).toBe(true);
    expect(ok).toHaveBeenCalledWith(join('docs', 'aws-dac.png'));
  });

  it('takes --input and --output', async () => {
    diagram(join(cwd, 'arch', 'main.yml'));
    await runDocsArch(['--input', 'arch/main.yml'], { cwd });
    expect(existsSync(join(cwd, 'arch', 'main.png'))).toBe(true);

    await runDocsArch(['--input', 'arch/main.yml', '--output', 'out/diagram.png'], { cwd });
    expect(existsSync(join(cwd, 'out', 'diagram.png'))).toBe(true);
  });

  it('fails for a named diagram that does not exist', async () => {
    await expect(runDocsArch(['--input', 'nope.yaml'], { cwd })).rejects.toThrow(
      'No diagram at nope.yaml.',
    );
  });

  it('fails when awsdac cannot render the diagram, or cannot be installed', async () => {
    diagram();
    vi.stubEnv('FAKE_AWSDAC_STATUS', '1');
    await expect(runDocsArch([], { cwd })).rejects.toThrow('awsdac could not render');

    ensureAwsdac.mockResolvedValue(undefined);
    expect(await runDocsArch([], { cwd })).toBe(1);
  });

  it('with --stage, adds the image to the git index', async () => {
    spawnSync('git', ['init', '-q'], { cwd });
    diagram();

    await runDocsArch(['--stage'], { cwd });

    const staged = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd, encoding: 'utf8' });
    expect(staged.stdout.trim()).toBe('docs/aws-dac.png');
  });

  it('with --stage, fails when git cannot add the image', async () => {
    diagram();
    await expect(runDocsArch(['--stage'], { cwd })).rejects.toThrow(
      'git add docs/aws-dac.png failed.',
    );
  });

  it('never runs in a pipeline', async () => {
    diagram();
    vi.stubEnv('CI', 'true');

    expect(await runDocsArch([], { cwd })).toBe(0);
    expect(ensureAwsdac).not.toHaveBeenCalled();
    expect(existsSync(join(cwd, 'docs', 'aws-dac.png'))).toBe(false);
  });

  describe('--init --from-cdk', () => {
    /** A cloud assembly as `dev synth` leaves it in cdk/cdk.out. */
    function assembly(dir = join(cwd, 'cdk', 'cdk.out')): void {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'AppStack.template.json'),
        JSON.stringify({
          Resources: {
            Fn: {
              Type: 'AWS::Lambda::Function',
              Metadata: { 'aws:cdk:path': 'AppStack/Handler/Resource' },
            },
          },
        }),
      );
      writeFileSync(join(dir, 'manifest.json'), '{}');
    }

    it('drafts the diagram from the synthesised stacks, in the configured region', async () => {
      writeFileSync(
        join(cwd, 'package.json'),
        JSON.stringify({ name: 'connect-foo', once: { aws: { region: 'eu-west-1' } } }),
      );
      assembly();

      await runDocsArch(['--init', '--from-cdk'], { cwd });

      const draft = readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8');
      expect(draft).toContain('Title: AppStack');
      expect(draft).toContain('Title: Handler');
      expect(draft).toContain('Title: eu-west-1');
      expect(ensureAwsdac).not.toHaveBeenCalled();
    });

    it('reads a cdk.out elsewhere with --assembly, absolute or relative', async () => {
      assembly(join(cwd, 'out', 'cdk.out'));
      await runDocsArch(['--from-cdk', '--assembly', 'out/cdk.out'], { cwd });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toContain('Title: eu-west-2');

      await runDocsArch(['--from-cdk', '--force', '--assembly', join(cwd, 'out', 'cdk.out')], {
        cwd,
      });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toContain('Title: Handler');
    });

    it('needs `dev synth` to have run', async () => {
      await expect(runDocsArch(['--init', '--from-cdk'], { cwd })).rejects.toThrow(
        'No synthesised stacks in cdk/cdk.out.',
      );
    });

    it('replaces an existing diagram only with --force', async () => {
      diagram();
      assembly();
      await runDocsArch(['--init', '--from-cdk'], { cwd });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toBe('Diagram: {}\n');

      await runDocsArch(['--init', '--from-cdk', '--force'], { cwd });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toContain('Title: Handler');
    });
  });

  describe('--init', () => {
    it('writes a starter diagram for the package, pinned to the installed awsdac', async () => {
      await runDocsArch(['--init'], { cwd });

      const starter = readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8');
      expect(starter).toContain('Architecture diagram for connect-foo');
      expect(starter).toContain(
        'diagram-as-code/da4efc00b55e6158b913e24952262edf8c61d496/definitions',
      );
      expect(ensureAwsdac).not.toHaveBeenCalled();
    });

    it('leaves an existing diagram alone', async () => {
      diagram();
      await runDocsArch(['--init'], { cwd });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toBe('Diagram: {}\n');
    });

    it('names the package generically when it has no name', async () => {
      writeFileSync(join(cwd, 'package.json'), '{}');
      await runDocsArch(['--init'], { cwd });
      expect(readFileSync(join(cwd, 'docs', 'aws-dac.yaml'), 'utf8')).toContain(
        'Architecture diagram for this package',
      );
    });
  });
});
