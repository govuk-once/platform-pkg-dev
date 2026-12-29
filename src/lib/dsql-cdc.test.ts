import { describe, expect, it, vi } from 'vitest';
import {
  CDC_SLOT,
  cdcRecords,
  isoTimestamp,
  createSlot,
  findCdcStream,
  parseChange,
  parseTuple,
  partitionKey,
  takeChanges,
  type DecodedRow,
} from './dsql-cdc.js';

/**
 * Captured from the DSQL emulator (ghcr.io/dreamescaper/dsql-emulator:0.3.0,
 * PostgreSQL 16, wal_level=logical) through its DSQL proxy: a CREATE TABLE,
 * then an insert, update and delete of one row, read with test_decoding.
 */
const CAPTURED: DecodedRow[] = [
  { lsn: '0/153D650', xid: '745', data: 'BEGIN 745' },
  { lsn: '0/1550E40', xid: '745', data: 'COMMIT 745 (at 2026-12-29 15:30:17.898643+00)' },
  { lsn: '0/1550E78', xid: '746', data: 'BEGIN 746' },
  {
    lsn: '0/1550E78',
    xid: '746',
    data: `table public.probe_links: INSERT: id[uuid]:'11111111-1111-4111-8111-111111111111' service[text]:'app' "Odd Name"[text]:'x y' attempts[integer]:3 active[boolean]:true note[text]:'it''s quoted'`,
  },
  { lsn: '0/1550F50', xid: '746', data: 'COMMIT 746 (at 2026-12-29 15:30:17.900275+00)' },
  { lsn: '0/1550F88', xid: '747', data: 'BEGIN 747' },
  {
    lsn: '0/1550F88',
    xid: '747',
    data: `table public.probe_links: UPDATE: id[uuid]:'11111111-1111-4111-8111-111111111111' service[text]:'app' "Odd Name"[text]:'x y' attempts[integer]:4 active[boolean]:true note[text]:null`,
  },
  { lsn: '0/1551060', xid: '747', data: 'COMMIT 747 (at 2026-12-29 15:30:17.901466+00)' },
  { lsn: '0/1551098', xid: '748', data: 'BEGIN 748' },
  {
    lsn: '0/1551098',
    xid: '748',
    data: `table public.probe_links: DELETE: id[uuid]:'11111111-1111-4111-8111-111111111111'`,
  },
  { lsn: '0/1551140', xid: '748', data: 'COMMIT 748 (at 2026-12-29 15:30:17.902394+00)' },
];

const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  service: 'app',
  'Odd Name': 'x y',
  attempts: 3,
  active: true,
  note: "it's quoted",
};

describe('parseTuple', () => {
  it('reads names, quoted names, typed values, escaped quotes and nulls', () => {
    expect(
      parseTuple(
        `id[uuid]:'a' "Odd ""Name"""[text]:'x' n[bigint]:-5 f[double precision]:1.5 b[boolean]:false v[text]:null`,
      ),
    ).toEqual({
      id: 'a',
      'Odd "Name"': 'x',
      n: -5,
      f: 1.5,
      b: false,
      v: null,
    });
  });

  it('keeps array and parameterised types whole', () => {
    expect(parseTuple(`tags[text[]]:'{a,b}' code[character varying(10)]:'abc'`)).toEqual({
      tags: '{a,b}',
      code: 'abc',
    });
  });
});

describe('parseChange', () => {
  it('reads an insert, update and delete as the emulator logs them', () => {
    const [, , , insert, , , update, , , remove] = CAPTURED.map((row) => parseChange(row.data));
    expect(insert).toEqual({
      schema: 'public',
      table: 'probe_links',
      operation: 'INSERT',
      new: ROW,
      old: null,
    });
    expect(update).toEqual({
      schema: 'public',
      table: 'probe_links',
      operation: 'UPDATE',
      new: { ...ROW, attempts: 4, note: null },
      old: null,
    });
    expect(remove).toEqual({
      schema: 'public',
      table: 'probe_links',
      operation: 'DELETE',
      new: null,
      old: { id: ROW.id },
    });
  });

  it('reads the old key of an update that changed it, and a delete with no key', () => {
    expect(
      parseChange(
        `table public.t: UPDATE: old-key: id[integer]:1 new-tuple: id[integer]:2 n[text]:'x'`,
      ),
    ).toMatchObject({
      old: { id: 1 },
      new: { id: 2, n: 'x' },
    });
    expect(parseChange('table public.t: DELETE: (no-tuple-data)')).toMatchObject({ old: null });
    expect(parseChange(`table "My Schema"."My ""T""": INSERT: a[integer]:1`)).toMatchObject({
      schema: 'My Schema',
      table: 'My "T"',
    });
  });

  it('ignores transaction boundaries', () => {
    expect(parseChange('BEGIN 745')).toBeUndefined();
  });
});

describe('cdcRecords', () => {
  it('makes one record per row change, with its transaction and commit time', () => {
    const records = cdcRecords(CAPTURED);
    expect(records.map((r) => r.operation)).toEqual(['INSERT', 'UPDATE', 'DELETE']);
    expect(records[0]).toEqual({
      source: 'dev-local-cdc',
      schema: 'public',
      table: 'probe_links',
      operation: 'INSERT',
      new: ROW,
      old: null,
      transactionId: '746',
      commitTimestamp: '2026-12-29T15:30:17.900Z',
      lsn: '0/1550E78',
    });
    // The CREATE TABLE's transaction changed no rows: no record.
    expect(records.some((r) => r.transactionId === '745')).toBe(false);
    expect(partitionKey(records[0] as (typeof records)[number])).toBe('public.probe_links');
  });

  it('keeps changes whose BEGIN came in an earlier batch', () => {
    const records = cdcRecords([CAPTURED[3] as DecodedRow, CAPTURED[4] as DecodedRow]);
    expect(records).toHaveLength(1);
  });
});

describe('the replication slot', () => {
  it('is created once, and an existing one is fine', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await createSlot({ query });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(`pg_create_logical_replication_slot('${CDC_SLOT}', 'test_decoding')`),
    );

    const exists = vi.fn(async () => {
      throw new Error(`replication slot "${CDC_SLOT}" already exists`);
    });
    await expect(createSlot({ query: exists })).resolves.toBeUndefined();
    await expect(
      createSlot({ query: async () => Promise.reject(new Error('wal_level')) }),
    ).rejects.toThrow('wal_level');
  });

  it('hands over each change once', async () => {
    const query = vi.fn(async () => ({ rows: CAPTURED }));
    expect(await takeChanges({ query })).toHaveLength(3);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(`pg_logical_slot_get_changes('${CDC_SLOT}'`),
    );
  });
});

describe('findCdcStream', () => {
  /** As CDK synthesises identifier-exchange's CdcStack. */
  const template = (service: string) => ({
    Resources: {
      CdcStream: { Type: 'AWS::Kinesis::Stream' },
      DsqlCdcRole: {
        Type: 'AWS::IAM::Role',
        Properties: {
          AssumeRolePolicyDocument: {
            Statement: [
              { Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: service } },
            ],
          },
        },
      },
      DsqlCdcRoleDefaultPolicy: {
        Type: 'AWS::IAM::Policy',
        Properties: {
          Roles: [{ Ref: 'DsqlCdcRole' }],
          PolicyDocument: {
            Statement: [
              {
                Action: ['kinesis:DescribeStream', 'kinesis:PutRecord', 'kinesis:PutRecords'],
                Resource: { 'Fn::GetAtt': ['CdcStream', 'Arn'] },
              },
            ],
          },
        },
      },
    },
  });

  it('is the stream a role only DSQL assumes may write to', () => {
    expect(findCdcStream(template('dsql.amazonaws.com'))).toBe('CdcStream');
  });

  it('is nothing without such a role', () => {
    expect(findCdcStream(template('lambda.amazonaws.com'))).toBeUndefined();
    expect(findCdcStream({})).toBeUndefined();
  });
});

describe('isoTimestamp', () => {
  it("reads PostgreSQL's commit times, short offsets and all", () => {
    expect(isoTimestamp('2026-12-29 15:30:17.900275+00')).toBe('2026-12-29T15:30:17.900Z');
    expect(isoTimestamp('2026-12-29 16:30:17.5+01:00')).toBe('2026-12-29T15:30:17.500Z');
    expect(isoTimestamp('not a time')).toBeNull();
  });
});
