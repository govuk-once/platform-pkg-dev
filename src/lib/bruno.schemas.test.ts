import { describe, expect, it } from 'vitest';
import { brunoCollection, type OpenApiDocument } from './bruno.js';

const OPTIONS = { localBaseUrl: 'http://127.0.0.1:3000', specPath: 'docs/openapi.json' };

const spec: OpenApiDocument = {
  paths: {
    '/search': {
      post: {
        operationId: 'search',
        description: 'Finds things.\nSecond line.  ',
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'page', in: 'query', required: false, schema: { type: 'integer' } },
          { name: 'X-Trace-Id', in: 'header', required: true, schema: { type: 'string' } },
          // No schema at all: still a variable.
          { name: 'mode', in: 'query', required: false },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['limit', 'exact', 'tags', 'since', 'day', 'ratio', 'enabled', 'note'],
                properties: {
                  limit: { type: 'integer' },
                  ratio: { type: 'number', example: 0.5 },
                  exact: { type: 'boolean' },
                  enabled: { type: 'boolean', default: false },
                  tags: { type: 'array', items: { type: 'string' } },
                  since: { type: 'string', format: 'date-time' },
                  day: { type: 'string', format: 'date' },
                  // Required but undescribed.
                  note: {},
                },
              },
            },
          },
        },
      },
    },
  },
};

const files = brunoCollection(spec, OPTIONS);
const request = files.generated['api/search.bru'] ?? '';
const collection = files.generated['collection.bru'] ?? '';

describe('brunoCollection request values', () => {
  it('puts required query parameters in the URL, optional ones disabled', () => {
    expect(request).toContain('url: {{baseUrl}}/search?q={{q}}');
    expect(request).toContain('params:query {\n  q: {{q}}\n  ~page: 1\n  ~mode: {{mode}}\n}');
  });

  it('sends header parameters as variables too', () => {
    expect(request).toContain('headers {\n  X-Trace-Id: {{X-Trace-Id}}\n}');
  });

  it('keeps numbers and booleans literal, from the spec where it has them', () => {
    expect(request).toContain('"limit": 1,');
    expect(request).toContain('"ratio": 0.5,');
    expect(request).toContain('"exact": true,');
    expect(request).toContain('"enabled": false,');
  });

  it('gives arrays one item, and dates a fixed placeholder', () => {
    expect(request).toContain('"tags": [\n      "{{tags}}"\n    ],');
    expect(collection).toContain('since: 2026-01-01T00:00:00.000Z');
    expect(collection).toContain('day: 2026-01-01');
    expect(collection).toContain('note: example-note');
  });

  it('carries the description into the docs, trimmed', () => {
    expect(request).toContain('docs {\n  Finds things.\n  Second line.\n}');
  });

  it('names an operation by method and path when it has neither id nor summary', () => {
    const generated = brunoCollection({ paths: { '/a/{id}': { delete: {} } } }, OPTIONS).generated;
    expect(generated['api/delete-a-id.bru']).toContain('name: delete /a/{id}');
  });

  it('writes just the collection for a spec with no paths', () => {
    expect(
      Object.keys(brunoCollection({}, OPTIONS).generated).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['bruno.json', 'collection.bru']);
  });
});
