import { describe, expect, it } from 'vitest';
import { brunoCollection, type OpenApiDocument } from './bruno.js';

const UUID = { type: 'string', format: 'uuid' };
const NAME = { type: 'string', minLength: 1 };

const spec: OpenApiDocument = {
  info: { title: 'Identifier Exchange API' },
  components: {
    securitySchemes: {
      sigv4: { type: 'apiKey', 'x-amazon-apigateway-authtype': 'awsSigv4' },
    },
  },
  paths: {
    '/link': {
      put: {
        operationId: 'linkIdentifier',
        summary: 'Link two identifiers',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { service: NAME, serviceId: UUID, scope: NAME },
                required: ['service', 'serviceId'],
              },
            },
          },
        },
      },
    },
    '/exchange/{service}/{serviceId}': {
      get: {
        operationId: 'exchangeIdentifier',
        summary: 'Exchange an identifier',
        parameters: [
          { name: 'service', in: 'path', required: true, schema: NAME },
          { name: 'serviceId', in: 'path', required: true, schema: UUID },
          { name: 'scope', in: 'query', required: false, schema: NAME },
        ],
      },
      parameters: [],
    },
    '/health': { get: { summary: 'Health' } },
  },
};

const files = brunoCollection(spec, {
  localBaseUrl: 'http://127.0.0.1:3100',
  specPath: 'docs/openapi.json',
});

describe('brunoCollection', () => {
  it('writes one request per operation into api/, named by operationId', () => {
    expect(Object.keys(files.generated).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'api/exchangeIdentifier.bru',
      'api/get-health.bru',
      'api/linkIdentifier.bru',
      'bruno.json',
      'collection.bru',
    ]);
  });

  it('sends every value as a collection variable, one per field name', () => {
    expect(files.generated['api/exchangeIdentifier.bru']).toBe(
      [
        'meta {',
        '  name: Exchange an identifier',
        '  type: http',
        '  seq: 2',
        '}',
        '',
        'get {',
        '  url: {{baseUrl}}/exchange/:service/:serviceId',
        '  body: none',
        '  auth: inherit',
        '}',
        '',
        'params:path {',
        '  service: {{service}}',
        '  serviceId: {{serviceId}}',
        '}',
        '',
        'params:query {',
        '  ~scope: {{scope}}',
        '}',
        '',
        'docs {',
        '  Exchange an identifier',
        '}',
        '',
      ].join('\n'),
    );
    // The link creates exactly what the exchange then looks up.
    expect(files.generated['api/linkIdentifier.bru']).toContain(
      [
        'body:json {',
        '  {',
        '    "service": "{{service}}",',
        '    "serviceId": "{{serviceId}}"',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('defines the variables on the collection, baseUrl first, so no environment is needed', () => {
    expect(files.generated['collection.bru']).toMatch(
      new RegExp(
        [
          '^vars:pre-request \\{',
          '  baseUrl: http://127\\.0\\.0\\.1:3100',
          '  service: example-service',
          '  serviceId: 11111111-1111-4111-8111-111111111111',
          '  scope: example-scope',
          '\\}',
        ].join('\n'),
      ),
    );
  });

  it("takes the package's own values first, then the spec's examples", () => {
    const withExample: OpenApiDocument = {
      paths: {
        '/x/{service}/{region}': {
          get: {
            parameters: [
              {
                name: 'service',
                in: 'path',
                required: true,
                schema: { type: 'string', example: 'app' },
              },
              {
                name: 'region',
                in: 'path',
                required: true,
                schema: { type: 'string', enum: ['eu', 'us'] },
              },
            ],
          },
        },
      },
    };
    const collection = brunoCollection(withExample, {
      localBaseUrl: 'http://127.0.0.1:3000',
      specPath: 'docs/openapi.json',
      variables: { baseUrl: 'http://localhost:4000', region: 'us' },
    }).generated['collection.bru'];

    expect(collection).toContain(
      '  baseUrl: http://localhost:4000\n  service: app\n  region: us\n',
    );
  });

  it('signs with SigV4 when the API uses the IAM authoriser', () => {
    expect(files.generated['collection.bru']).toContain('mode: awsv4');
    expect(files.generated['collection.bru']).toContain('service: execute-api');
    expect(files.seeded['environments/aws.bru']).toContain('vars:secret [');
    expect(
      brunoCollection({ paths: {} }, { localBaseUrl: 'x', specPath: 'y' }).generated[
        'collection.bru'
      ],
    ).toContain('mode: none');
  });

  it('seeds a local environment on SAM_PORT and an aws one to fill in', () => {
    expect(files.seeded['environments/local.bru']).toContain('baseUrl: http://127.0.0.1:3100');
    expect(files.seeded['environments/aws.bru']).toContain(
      'baseUrl: https://<api-id>.execute-api.eu-west-2.amazonaws.com/<stage>',
    );
  });

  it('leaves nothing for the hygiene hooks to rewrite', () => {
    for (const [file, content] of Object.entries({ ...files.generated, ...files.seeded })) {
      expect(content, file).not.toMatch(/[ \t]+$/m);
      expect(content.endsWith('\n') && !content.endsWith('\n\n'), file).toBe(true);
    }
  });
});
