import { describe, expect, it } from 'vitest';
import { devCucumberConfig } from './cucumber.js';

describe('devCucumberConfig', () => {
  it('runs every feature, strictly', () => {
    expect(devCucumberConfig()).toEqual({
      paths: ['**/*.feature'],
      format: ['progress-bar'],
      strict: true,
    });
  });

  it('lets a package override and add options', () => {
    expect(devCucumberConfig({ format: ['pretty'], tags: 'not @slow' })).toMatchObject({
      paths: ['**/*.feature'],
      format: ['pretty'],
      tags: 'not @slow',
    });
  });
});
