import { afterEach, describe, expect, it, vi } from 'vitest';

// The commands this branch adds, stubbed so only the CLI's wiring runs.
const runBruno = vi.fn(async () => 0);
const runToggleLocal = vi.fn(() => 0);
const runSamMigrate = vi.fn(async () => 0);
vi.mock('./commands/bruno.js', () => ({ BRUNO_USAGE: 'bruno usage', runBruno }));
const runDocsArch = vi.fn(async () => 0);
vi.mock('./commands/docs-arch.js', () => ({ DOCS_ARCH_USAGE: 'docs:arch usage', runDocsArch }));
vi.mock('./commands/toggle-local.js', () => ({
  TOGGLE_LOCAL_USAGE: 'toggle-local usage',
  runToggleLocal,
}));
vi.mock('./commands/sam.js', () => ({
  SAM_USAGE: 'sam usage',
  runSamMigrate,
  runSamStart: vi.fn(),
  runSamStop: vi.fn(),
  runSamSynth: vi.fn(),
}));
const info = vi.fn();
vi.mock('./lib/log.js', () => ({
  bold: (s: string) => s,
  dim: (s: string) => s,
  error: vi.fn(),
  fail: (message: string) => {
    throw new Error(message);
  },
  info,
}));

const argv = process.argv;

/** Runs the CLI as `dev <args>`: it dispatches as soon as it is imported. */
async function dev(...args: string[]): Promise<void> {
  vi.resetModules();
  process.argv = ['node', 'dev', ...args];
  await import('./cli.js');
}

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.clearAllMocks();
});

describe('dev CLI', () => {
  it.each([
    ['bruno', runBruno],
    ['docs:arch', runDocsArch],
    ['sam:migrate', runSamMigrate],
    ['toggle-local', runToggleLocal],
  ])('dispatches %s with the package as its working directory', async (command, run) => {
    await dev(command, '--flag');

    expect(run).toHaveBeenCalledWith(['--flag'], { cwd: expect.any(String) });
    expect(process.exitCode).toBe(0);
  });

  it.each([
    ['bruno', 'bruno usage'],
    ['docs:arch', 'docs:arch usage'],
    ['toggle-local', 'toggle-local usage'],
    ['sam:migrate', 'sam usage'],
  ])('prints the usage for `help %s`', async (topic, usage) => {
    await dev('help', topic);
    expect(info).toHaveBeenCalledWith(usage);
  });

  it('lists the new commands in its own usage', async () => {
    await dev('help');
    const usage = String(info.mock.calls[0]?.[0]);
    for (const command of ['bruno', 'docs:arch', 'toggle-local', 'sam:migrate'])
      expect(usage).toContain(command);
  });
});
