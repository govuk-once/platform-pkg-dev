import { describe, expect, it } from 'vitest';
import { isCI, pipelineSkip, skipsInPipeline, type PipelineStep } from './ci.js';
import { PIPELINE_SKIPS } from '../versions.js';

describe('isCI', () => {
  it.each([['true'], ['1'], ['yes']])('treats CI=%s as a pipeline', (value) => {
    expect(isCI({ CI: value })).toBe(true);
  });

  it.each([[undefined], [''], ['false'], ['0']])('treats CI=%s as a developer machine', (value) => {
    expect(isCI(value === undefined ? {} : { CI: value })).toBe(false);
  });
});

describe('skipsInPipeline', () => {
  it('skips a step that versions.json switches off in CI', () => {
    expect(skipsInPipeline('gitHooks', { CI: 'true' }, { gitHooks: true })).toBe(true);
  });

  it('runs a step that versions.json leaves on in CI', () => {
    expect(skipsInPipeline('gitHooks', { CI: 'true' }, { gitHooks: false })).toBe(false);
  });

  it('never skips anything outside a pipeline', () => {
    expect(skipsInPipeline('gitHooks', {}, { gitHooks: true })).toBe(false);
  });

  it('is configured for exactly the steps the code knows about', () => {
    const steps: PipelineStep[] = ['installLogin', 'installHooks', 'gitHooks', 'syncWrites'];
    const switches = Object.entries(PIPELINE_SKIPS).filter(
      ([, value]) => typeof value === 'boolean',
    );
    expect(switches.map(([key]) => key).toSorted((a, b) => a.localeCompare(b))).toEqual(
      steps.toSorted((a, b) => a.localeCompare(b)),
    );
    expect(PIPELINE_SKIPS['preCommitHooks']).toEqual(expect.arrayContaining([expect.any(String)]));
  });
});

describe('pipelineSkip', () => {
  const skips = { preCommitHooks: ['no-commit-to-branch', 'dev-docs-arch'] };

  it('skips the configured hooks in a pipeline', () => {
    expect(pipelineSkip({ CI: 'true' }, skips)).toBe('no-commit-to-branch,dev-docs-arch');
  });

  it("adds them to the pipeline's own SKIP, without repeats", () => {
    expect(pipelineSkip({ CI: 'true', SKIP: 'checkov, dev-docs-arch' }, skips)).toBe(
      'checkov,dev-docs-arch,no-commit-to-branch',
    );
  });

  it('leaves SKIP alone outside a pipeline', () => {
    expect(pipelineSkip({ SKIP: 'checkov' }, skips)).toBe('checkov');
    expect(pipelineSkip({}, skips)).toBeUndefined();
  });
});
