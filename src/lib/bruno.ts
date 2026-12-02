/**
 * A Bruno collection from a package's OpenAPI spec (docs/openapi.json), so the
 * API can be called from Bruno without importing anything: open the collection
 * folder once ("Open Collection") and every operation is in it. `dev bruno`
 * writes it, and the dev-bruno pre-commit hook keeps it in step with the spec.
 *
 * Two kinds of file:
 * - generated: the collection and one request per operation, rewritten every
 *   time. Requests live in api/, which holds nothing else, so an operation
 *   removed from the spec is removed here too.
 * - seeded: the environments, written only when missing - they are where the
 *   deployed URL and any local changes go.
 *
 * Every file is written as the hygiene hooks that run before dev-bruno would
 * leave it - no trailing whitespace, one final newline - and bruno.json as oxfmt
 * formats it, so a commit never rewrites what the hook generated.
 */

export interface BrunoFiles {
  readonly generated: Readonly<Record<string, string>>;
  readonly seeded: Readonly<Record<string, string>>;
}

/** Where generated requests go, relative to the collection. */
export const BRUNO_REQUESTS_DIR = 'api';

interface Schema {
  type?: string;
  format?: string;
  enum?: unknown[];
  example?: unknown;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: Schema;
}

interface Operation {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
}

export interface OpenApiDocument {
  info?: { title?: string };
  paths?: Record<string, Record<string, unknown>>;
  components?: { securitySchemes?: Record<string, Record<string, unknown>> };
}

const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);

type Resolve = (name: string, schema: Schema | undefined) => unknown;

/**
 * The collection's variables. Every string a request sends - path, query,
 * header or body field - is a `{{name}}` variable, one per field name across the
 * whole spec: change serviceId once and every request uses it, so an id one
 * request creates is the one the next looks up.
 *
 * A variable's value is, in order: the package's own (docs/bruno.env), the
 * spec's example, default or first enum value, else a placeholder.
 */
function collectionVariables(own: Readonly<Record<string, string>>): {
  resolve: Resolve;
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  let uuids = 0;

  const placeholder = (name: string, schema: Schema | undefined): string => {
    if (schema?.format === 'uuid') {
      const d = '123456789abcdef'[uuids++ % 15] as string;
      return `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
    }
    if (schema?.format === 'date-time') return '2026-01-01T00:00:00.000Z';
    if (schema?.format === 'date') return '2026-01-01';
    return `example-${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`;
  };

  const fromSpec = (schema: Schema | undefined): unknown =>
    schema?.example ?? schema?.default ?? schema?.enum?.[0];

  const resolve: Resolve = (name, schema) => {
    switch (schema?.type) {
      case 'integer':
      case 'number':
        return fromSpec(schema) ?? 1;
      case 'boolean':
        return fromSpec(schema) ?? true;
      case 'array':
        return [resolve(name, schema.items)];
      case 'object': {
        // Required fields only: the smallest body the API accepts.
        const value: Record<string, unknown> = {};
        for (const key of schema.required ?? [])
          value[key] = resolve(key, schema.properties?.[key]);
        return value;
      }
      default: {
        if (!values.has(name)) {
          const spec = fromSpec(schema);
          values.set(
            name,
            own[name] ?? (typeof spec === 'string' ? spec : undefined) ?? placeholder(name, schema),
          );
        }
        return `{{${name}}}`;
      }
    }
  };

  return { resolve, values };
}

/** A .bru block; empty lines stay empty, so nothing carries trailing whitespace. */
function block(name: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  return [`${name} {`, ...lines.map((line) => (line === '' ? '' : `  ${line}`)), '}', ''];
}

/** `key: value`, or `key:` for an empty value - never a trailing space. */
const pair = (key: string, value: string): string =>
  value === '' ? `${key}:` : `${key}: ${value}`;

/** True when the spec authenticates with API Gateway's SigV4 (IAM) authoriser. */
function usesSigV4(spec: OpenApiDocument): boolean {
  return Object.values(spec.components?.securitySchemes ?? {}).some(
    (scheme) => scheme['x-amazon-apigateway-authtype'] === 'awsSigv4',
  );
}

function request(
  method: string,
  path: string,
  operation: Operation,
  seq: number,
  example: Resolve,
): string {
  const params = operation.parameters ?? [];
  const value = (p: Parameter): string => String(example(p.name, p.schema));
  // Optional parameters are listed but disabled (~), ready to switch on.
  const listed = (p: Parameter): string =>
    pair(`${p.required === true ? '' : '~'}${p.name}`, value(p));

  const pathParams = params.filter((p) => p.in === 'path');
  const queryParams = params.filter((p) => p.in === 'query');
  const headerParams = params.filter((p) => p.in === 'header');

  // Bruno writes path parameters as :name, and the enabled query string into the URL.
  const query = queryParams
    .filter((p) => p.required === true)
    .map((p) => `${p.name}=${value(p)}`)
    .join('&');
  const url = `{{baseUrl}}${path.replace(/\{(\w+)\}/g, ':$1')}${query === '' ? '' : `?${query}`}`;

  const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
  const body =
    bodySchema === undefined ? undefined : JSON.stringify(example('body', bodySchema), null, 2);

  const docs = [operation.summary, operation.description]
    .filter((text): text is string => text !== undefined && text.trim() !== '')
    .flatMap((text) => text.split('\n').map((line) => line.trimEnd()));

  return [
    ...block('meta', [
      `name: ${operation.summary ?? operation.operationId ?? `${method} ${path}`}`,
      'type: http',
      `seq: ${seq}`,
    ]),
    ...block(method, [
      `url: ${url}`,
      `body: ${body === undefined ? 'none' : 'json'}`,
      'auth: inherit',
    ]),
    ...block('params:path', pathParams.map(listed)),
    ...block('params:query', queryParams.map(listed)),
    ...block('headers', headerParams.map(listed)),
    ...block('body:json', body === undefined ? [] : body.split('\n')),
    ...block('docs', docs),
  ].join('\n');
}

/** A file-safe request name: the operationId, else method and path. */
function requestFile(method: string, path: string, operation: Operation): string {
  const name =
    operation.operationId ??
    `${method}-${path
      .replace(/[{}]/g, '')
      .replace(/[^\w-]+/g, '-')
      .replace(/^-|-$/g, '')}`;
  return `${BRUNO_REQUESTS_DIR}/${name}.bru`;
}

export interface BrunoOptions {
  /** The local API, e.g. `dev sam:start`'s http://127.0.0.1:<SAM_PORT>. */
  readonly localBaseUrl: string;
  /** The spec's path, relative to the package, for the collection's docs. */
  readonly specPath: string;
  /** The package's own variable values (docs/bruno.env), by name; `baseUrl` included. */
  readonly variables?: Readonly<Record<string, string>>;
  /** Where those come from, relative to the package, for the collection's docs. */
  readonly variablesPath?: string;
}

export function brunoCollection(spec: OpenApiDocument, options: BrunoOptions): BrunoFiles {
  const title = spec.info?.title ?? 'API';
  const sigV4 = usesSigV4(spec);
  const own = options.variables ?? {};
  const { resolve, values } = collectionVariables(own);

  const requests: Record<string, string> = {};
  let seq = 0;
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, raw] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const operation = raw as Operation;
      seq += 1;
      requests[requestFile(method, path, operation)] = request(
        method,
        path,
        operation,
        seq,
        resolve,
      );
    }
  }

  // As oxfmt writes it, so the format hook leaves it alone.
  const brunoJson = [
    '{',
    '  "version": "1",',
    `  "name": ${JSON.stringify(title)},`,
    '  "type": "collection",',
    '  "ignore": ["node_modules", ".git"]',
    '}',
    '',
  ].join('\n');

  // Collection variables apply with or without an environment; an environment's
  // own value for a name wins over them.
  const variables: [string, string][] = [
    ['baseUrl', own['baseUrl'] ?? options.localBaseUrl],
    ...values.entries(),
  ];

  const collection = [
    ...block(
      'vars:pre-request',
      variables.map(([name, value]) => pair(name, value)),
    ),
    // Every request inherits this.
    ...(sigV4
      ? [
          ...block('auth', ['mode: awsv4']),
          ...block('auth:awsv4', [
            'accessKeyId: {{awsAccessKeyId}}',
            'secretAccessKey: {{awsSecretAccessKey}}', // pragma: allowlist secret
            'sessionToken: {{awsSessionToken}}',
            'service: execute-api',
            'region: {{awsRegion}}',
            'profileName:',
          ]),
        ]
      : block('auth', ['mode: none'])),
    ...block('docs', [
      `${title} - generated from ${options.specPath} by \`dev bruno\` (run by the`,
      `dev-bruno pre-commit hook). Requests in ${BRUNO_REQUESTS_DIR}/ are rewritten every time; the`,
      'environments are yours to edit.',
      '',
      `Variables: one per field, sent as {{name}}. Set your own in ${options.variablesPath ?? 'docs/bruno.env'}`,
      "(NAME=value lines, baseUrl included); otherwise each takes the spec's example,",
      'default or enum value, else a placeholder. Not for secrets: the file is committed.',
      '',
      `local: the API from \`dev sam:start\`, at ${options.localBaseUrl}.`,
      'aws: set baseUrl to the deployed API, stage included, without a trailing slash.',
      ...(sigV4
        ? [
            'Requests are SigV4-signed: enter the AWS credentials as the environment',
            'secrets. SAM local does not check the signature.',
          ]
        : []),
    ]),
  ].join('\n');

  const generated: Record<string, string> = {
    'bruno.json': brunoJson,
    'collection.bru': collection,
    ...requests,
  };

  const seeded: Record<string, string> = {
    'environments/local.bru': block('vars', [
      pair('baseUrl', options.localBaseUrl),
      ...(sigV4 ? ['awsRegion: eu-west-2'] : []),
    ]).join('\n'),
    'environments/aws.bru': [
      // Overrides the collection's local baseUrl: replace with the deployed API.
      ...block('vars', [
        pair('baseUrl', 'https://<api-id>.execute-api.eu-west-2.amazonaws.com/<stage>'),
        ...(sigV4 ? ['awsRegion: eu-west-2'] : []),
      ]),
      // Secret variables are kept out of the file and entered in Bruno.
      ...(sigV4
        ? [
            'vars:secret [',
            '  awsAccessKeyId,',
            '  awsSecretAccessKey,',
            '  awsSessionToken',
            ']',
            '',
          ]
        : []),
    ].join('\n'),
  };

  return { generated, seeded };
}
