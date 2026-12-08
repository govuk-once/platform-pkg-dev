import { describe, expect, it } from 'vitest';
import { findMigrators, invokeError } from './sam-migrators.js';

describe('findMigrators', () => {
  it('lists marked Lambdas by order, then logical id', () => {
    const template = {
      Resources: {
        SeedFn: {
          Type: 'AWS::Lambda::Function',
          Metadata: { 'sam:migrator': { event: { seed: true }, order: 1 } },
        },
        MigrateB: { Type: 'AWS::Lambda::Function', Metadata: { 'sam:migrator': {} } },
        MigrateA: { Type: 'AWS::Lambda::Function', Metadata: { 'sam:migrator': { order: 0 } } },
        ApiFn: { Type: 'AWS::Lambda::Function', Metadata: {} },
        Table: { Type: 'AWS::DynamoDB::Table', Metadata: { 'sam:migrator': {} } },
      },
    };

    expect(findMigrators(template)).toEqual([
      { id: 'MigrateA', event: {}, order: 0 },
      { id: 'MigrateB', event: {}, order: 0 },
      { id: 'SeedFn', event: { seed: true }, order: 1 },
    ]);
  });
});

describe('findMigrators, on an empty template', () => {
  it('finds none', () => {
    expect(findMigrators({})).toEqual([]);
  });
});

describe('invokeError', () => {
  it('reports the Lambda error response sam local invoke prints', () => {
    const stdout = '{"errorType":"Error","errorMessage":"relation exists","trace":[]}\n';
    expect(invokeError(stdout)).toBe('Error: relation exists');
  });

  it('reports an error response without a type, or with a non-string message', () => {
    expect(invokeError('{"errorMessage":"boom"}')).toBe('Error: boom');
    expect(invokeError('{"errorType":"Bad","errorMessage":{"code":1}}')).toBe('Bad: {"code":1}');
  });

  it('treats any other response as success', () => {
    expect(invokeError('{"applied":3}')).toBeUndefined();
    expect(invokeError('"done"')).toBeUndefined();
    expect(invokeError('null')).toBeUndefined();
    expect(invokeError('')).toBeUndefined();
  });
});
