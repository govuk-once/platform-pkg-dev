/**
 * Local change data capture for Aurora DSQL. In AWS, DSQL publishes every
 * committed row change to a Kinesis stream; the local DSQL emulator has no such
 * feed, so `dev sam:start` makes one: it reads the emulator's own PostgreSQL
 * write-ahead log through a logical replication slot (the built-in
 * test_decoding plugin, polled over SQL) and puts one record per row change on
 * the local stream - which the stream's event source mapping then delivers to
 * its Lambda, as in AWS.
 *
 * The stream is found from the template: the one written to by a role that only
 * dsql.amazonaws.com can assume - how DSQL is given its CDC target.
 */

/** Slot name; the emulator is recreated by every `dev sam:start`, and the slot with it. */
export const CDC_SLOT = 'dev_cdc';

interface Resource {
  readonly Type?: string;
  readonly Properties?: Readonly<Record<string, unknown>>;
}

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

const refOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== 'object') return undefined;
  const ref = (value as { Ref?: unknown }).Ref;
  if (typeof ref === 'string') return ref;
  const getAtt = (value as { 'Fn::GetAtt'?: unknown })['Fn::GetAtt'];
  const name = Array.isArray(getAtt) ? getAtt[0] : undefined;
  return typeof name === 'string' ? name : undefined;
};

/** Logical ids of roles DSQL itself assumes. */
function dsqlRoles(resources: Readonly<Record<string, Resource>>): Set<string> {
  const roles = new Set<string>();
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type !== 'AWS::IAM::Role') continue;
    const statements = asArray(
      (resource.Properties?.['AssumeRolePolicyDocument'] as { Statement?: unknown } | undefined)
        ?.Statement,
    );
    const assumedByDsql = statements.some((statement) =>
      asArray((statement as { Principal?: { Service?: unknown } }).Principal?.Service).includes(
        'dsql.amazonaws.com',
      ),
    );
    if (assumedByDsql) roles.add(id);
  }
  return roles;
}

/** The Kinesis stream DSQL publishes CDC records to, if the template has one. */
export function findCdcStream(template: {
  readonly Resources?: Readonly<Record<string, unknown>>;
}): string | undefined {
  const resources = (template.Resources ?? {}) as Readonly<Record<string, Resource>>;
  const roles = dsqlRoles(resources);
  if (roles.size === 0) return undefined;

  for (const resource of Object.values(resources)) {
    if (resource.Type !== 'AWS::IAM::Policy') continue;
    const attached = asArray(resource.Properties?.['Roles']).some((role) => {
      const id = refOf(role);
      return id !== undefined && roles.has(id);
    });
    if (!attached) continue;
    const statements = asArray(
      (resource.Properties?.['PolicyDocument'] as { Statement?: unknown } | undefined)?.Statement,
    );
    for (const statement of statements) {
      const actions = asArray((statement as { Action?: unknown }).Action).map(String);
      if (!actions.some((action) => /^kinesis:(PutRecords?|\*)$/.test(action))) continue;
      for (const target of asArray((statement as { Resource?: unknown }).Resource)) {
        const id = refOf(target);
        if (id !== undefined && resources[id]?.Type === 'AWS::Kinesis::Stream') return id;
      }
    }
  }
  return undefined;
}

export type CdcOperation = 'INSERT' | 'UPDATE' | 'DELETE';
export type Row = Record<string, string | number | boolean | null>;

export interface RowChange {
  readonly schema: string;
  readonly table: string;
  readonly operation: CdcOperation;
  /** The row after an insert or update. */
  readonly new: Row | null;
  /** The key (or whole row, with REPLICA IDENTITY FULL) before an update or delete. */
  readonly old: Row | null;
}

const NUMERIC = /^(smallint|integer|bigint|numeric|real|double precision|decimal)(\(.*\))?$/;

function typed(type: string, raw: string | null): string | number | boolean | null {
  if (raw === null) return null;
  if (type === 'boolean') return raw === 'true';
  if (NUMERIC.test(type) && raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
}

/** `name[type]:value name[type]:'quoted value' ...`, as test_decoding prints a tuple. */
export function parseTuple(text: string): Row {
  const row: Row = {};
  let i = 0;
  while (i < text.length) {
    while (text[i] === ' ') i++;
    if (i >= text.length) break;

    // Column name: plain, or "quoted" with doubled quotes.
    let name = '';
    if (text[i] === '"') {
      i++;
      while (i < text.length && !(text[i] === '"' && text[i + 1] !== '"')) {
        name += text[i];
        i += text[i] === '"' ? 2 : 1;
      }
      i++;
    } else {
      while (i < text.length && text[i] !== '[') name += text[i++];
    }

    // Type, in brackets that may nest (text[], character varying(10)[]).
    let type = '';
    let depth = 0;
    if (text[i] === '[') {
      depth = 1;
      i++;
      while (i < text.length && depth > 0) {
        if (text[i] === '[') depth++;
        else if (text[i] === ']') depth--;
        if (depth > 0) type += text[i];
        i++;
      }
    }
    if (text[i] === ':') i++;

    // Value: 'quoted' with doubled quotes, or bare up to the next space.
    let raw: string | null;
    if (text[i] === "'") {
      i++;
      raw = '';
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          raw += "'";
          i += 2;
        } else if (text[i] === "'") {
          i++;
          break;
        } else {
          raw += text[i++];
        }
      }
    } else {
      let bare = '';
      while (i < text.length && text[i] !== ' ') bare += text[i++];
      raw = bare === 'null' ? null : bare;
    }
    if (name !== '') row[name] = typed(type, raw);
  }
  return row;
}

/** One test_decoding change line, or undefined for BEGIN/COMMIT and anything else. */
export function parseChange(line: string): RowChange | undefined {
  const match =
    /^table ("(?:[^"]|"")+"|[^.]+)\.("(?:[^"]|"")+"|[^:]+): (INSERT|UPDATE|DELETE): (.*)$/s.exec(
      line,
    );
  if (match === null) return undefined;
  const unquote = (name: string) =>
    name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name;
  const [, schema = '', table = '', operation = 'INSERT', rest = ''] = match;
  const op = operation as CdcOperation;
  const noData = rest.trim() === '(no-tuple-data)';

  if (op === 'INSERT')
    return {
      schema: unquote(schema),
      table: unquote(table),
      operation: op,
      new: parseTuple(rest),
      old: null,
    };
  if (op === 'DELETE') {
    return {
      schema: unquote(schema),
      table: unquote(table),
      operation: op,
      new: null,
      old: noData ? null : parseTuple(rest),
    };
  }
  // UPDATE: "old-key: ... new-tuple: ..." when the key changed or the table has
  // REPLICA IDENTITY FULL, else just the new row.
  const split = /^old-key: (.*) new-tuple: (.*)$/s.exec(rest);
  return {
    schema: unquote(schema),
    table: unquote(table),
    operation: op,
    new: parseTuple(split?.[2] ?? rest),
    old: split?.[1] === undefined ? null : parseTuple(split[1]),
  };
}

/** One logical decoding row from pg_logical_slot_get_changes. */
export interface DecodedRow {
  readonly lsn: string;
  readonly xid: string;
  readonly data: string;
}

/**
 * The record put on the stream for a change. PROVISIONAL: shaped after the
 * information DSQL's CDC carries (table, operation, the row before and after,
 * transaction and commit time), not copied from a real DSQL record - match it to
 * one captured from a deployed environment.
 */
export interface CdcRecord {
  readonly source: 'dev-local-cdc';
  readonly schema: string;
  readonly table: string;
  readonly operation: CdcOperation;
  readonly new: Row | null;
  readonly old: Row | null;
  readonly transactionId: string;
  readonly commitTimestamp: string | null;
  readonly lsn: string;
}

/**
 * PostgreSQL's `2026-12-29 15:30:17.900275+00` as ISO 8601. Its short `+00`
 * offset is not one Date reads, so it gets its minutes; null if still unreadable.
 */
export function isoTimestamp(postgres: string): string | null {
  const iso = postgres
    .trim()
    .replace(' ', 'T')
    .replace(/([+-]\d{2})$/, '$1:00');
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Turns a batch of decoded rows into CDC records, one per row change, in commit order. */
export function cdcRecords(rows: readonly DecodedRow[]): CdcRecord[] {
  const records: CdcRecord[] = [];
  let open: { xid: string; changes: { change: RowChange; lsn: string }[] } | undefined;
  for (const row of rows) {
    if (row.data.startsWith('BEGIN')) {
      open = { xid: row.xid, changes: [] };
      continue;
    }
    if (row.data.startsWith('COMMIT')) {
      const at = /\(at (.+)\)$/.exec(row.data)?.[1];
      const commitTimestamp = at === undefined ? null : isoTimestamp(at);
      for (const { change, lsn } of open?.changes ?? []) {
        records.push({
          source: 'dev-local-cdc',
          ...change,
          transactionId: row.xid,
          commitTimestamp,
          lsn,
        });
      }
      open = undefined;
      continue;
    }
    const change = parseChange(row.data);
    if (change !== undefined)
      (open ??= { xid: row.xid, changes: [] }).changes.push({ change, lsn: row.lsn });
  }
  return records;
}

export interface CdcQuery {
  readonly query: (sql: string) => Promise<{ rows: unknown[] }>;
}

/** Creates the replication slot, if it is not there already. */
export async function createSlot(db: CdcQuery): Promise<void> {
  try {
    await db.query(
      `SELECT * FROM pg_create_logical_replication_slot('${CDC_SLOT}', 'test_decoding')`,
    );
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('already exists')) throw error;
  }
}

/** Takes the changes committed since the last call; each is returned once. */
export async function takeChanges(db: CdcQuery): Promise<CdcRecord[]> {
  const { rows } = await db.query(
    `SELECT lsn::text AS lsn, xid::text AS xid, data FROM pg_logical_slot_get_changes('${CDC_SLOT}', NULL, NULL, 'include-timestamp', 'on')`,
  );
  return cdcRecords(rows as DecodedRow[]);
}

/** Records keyed by table, so changes to one table stay in order on the stream. */
export const partitionKey = (record: CdcRecord): string => `${record.schema}.${record.table}`;
