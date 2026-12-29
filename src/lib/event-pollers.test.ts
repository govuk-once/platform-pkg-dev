import { describe, expect, it, vi } from 'vitest';
import {
  batchItemFailures,
  deliverKinesisBatch,
  kinesisEvent,
  pollSqs,
  runPollers,
  type InvokeResult,
  type PollerAws,
  type PollerOptions,
  type QueueMessage,
  type StreamRecord,
} from './event-pollers.js';
import type { KinesisSource, SqsSource } from './event-sources.js';

const KINESIS: KinesisSource = {
  kind: 'kinesis',
  id: 'Mapping',
  functionId: 'CdcHandler',
  streamId: 'CdcStream',
  batchSize: 100,
  startingPosition: 'LATEST',
  bisectBatchOnFunctionError: true,
  maximumRetryAttempts: 2,
  reportBatchItemFailures: true,
  onFailureQueueId: 'CdcFailureQueue',
};

const record = (n: number): StreamRecord => ({
  sequenceNumber: `seq-${n}`,
  partitionKey: 'public.items',
  data: Buffer.from(JSON.stringify({ n })).toString('base64'),
  approximateArrivalTimestamp: new Date('2026-12-29T10:00:00Z'),
});

/** Fake AWS calls: only what a test needs; the rest fail loudly. */
function aws(overrides: Partial<PollerAws> = {}): PollerAws {
  const unexpected = () => Promise.reject(new Error('unexpected AWS call'));
  return {
    shardIds: unexpected,
    shardIterator: unexpected,
    getRecords: unexpected,
    queueUrl: async (queue) => `http://localhost:4566/000000000000/${queue}`,
    receive: unexpected,
    deleteMessages: unexpected,
    sendMessage: unexpected,
    ...overrides,
  };
}

/** A fake function: answers each invoke in turn, recording the sequence numbers it was sent. */
function fn(...answers: InvokeResult[]) {
  const calls: string[][] = [];
  const invoke = vi.fn(async (_functionId: string, event: unknown) => {
    calls.push(
      (event as { Records: { kinesis: { sequenceNumber: string } }[] }).Records.map(
        (r) => r.kinesis.sequenceNumber,
      ),
    );
    return answers.shift() ?? { functionError: false, payload: { batchItemFailures: [] } };
  });
  return { invoke, calls };
}

const options = (
  overrides: Partial<PollerOptions> & Pick<PollerOptions, 'invoke'>,
): PollerOptions => ({
  aws: aws(),
  log: { delivered: vi.fn(), failed: vi.fn() },
  idleMs: 0,
  signal: new AbortController().signal,
  ...overrides,
});

const ok: InvokeResult = { functionError: false, payload: { batchItemFailures: [] } };
const thrown: InvokeResult = { functionError: true, payload: { errorMessage: 'boom' } };
const failing = (...ids: string[]): InvokeResult => ({
  functionError: false,
  payload: { batchItemFailures: ids.map((itemIdentifier) => ({ itemIdentifier })) },
});

describe('kinesisEvent', () => {
  it('is the KinesisStreamEvent the Lambda service sends', () => {
    const [entry] = kinesisEvent(KINESIS, 'shardId-000000000000', [record(1)]).Records;
    expect(entry).toEqual({
      kinesis: {
        kinesisSchemaVersion: '1.0',
        partitionKey: 'public.items',
        sequenceNumber: 'seq-1',
        data: record(1).data,
        approximateArrivalTimestamp: 1798538400,
      },
      eventSource: 'aws:kinesis',
      eventVersion: '1.0',
      eventID: 'shardId-000000000000:seq-1',
      eventName: 'aws:kinesis:record',
      invokeIdentityArn: 'arn:aws:iam::000000000000:role/local',
      awsRegion: 'eu-west-2',
      eventSourceARN: 'arn:aws:kinesis:eu-west-2:000000000000:stream/CdcStream',
    });
  });
});

describe('batchItemFailures', () => {
  it('reads the identifiers a function reported failed, ignoring anything else', () => {
    expect(batchItemFailures(failing('a', 'b').payload)).toEqual(['a', 'b']);
    expect(batchItemFailures({ batchItemFailures: [{ itemIdentifier: '' }, {}, null] })).toEqual(
      [],
    );
    expect(batchItemFailures('done')).toEqual([]);
    expect(batchItemFailures(null)).toEqual([]);
  });
});

describe('deliverKinesisBatch', () => {
  const batch = [record(1), record(2), record(3), record(4)];

  it('delivers a batch once when the function succeeds', async () => {
    const { invoke, calls } = fn(ok);
    const opts = options({ invoke });
    await deliverKinesisBatch(KINESIS, 'shard', batch, opts);
    expect(calls).toEqual([['seq-1', 'seq-2', 'seq-3', 'seq-4']]);
    expect(opts.log.delivered).toHaveBeenCalledWith(KINESIS, 4);
  });

  it('retries from the first record the function reports failed', async () => {
    const { invoke, calls } = fn(failing('seq-3', 'seq-4'), ok);
    await deliverKinesisBatch(KINESIS, 'shard', batch, options({ invoke }));
    expect(calls).toEqual([
      ['seq-1', 'seq-2', 'seq-3', 'seq-4'],
      ['seq-3', 'seq-4'],
    ]);
  });

  it('halves a batch the function throws on, to isolate the bad record', async () => {
    const { invoke, calls } = fn(thrown, ok, thrown, ok, ok);
    await deliverKinesisBatch(KINESIS, 'shard', batch, options({ invoke }));
    expect(calls).toEqual([
      ['seq-1', 'seq-2', 'seq-3', 'seq-4'],
      ['seq-1', 'seq-2'],
      ['seq-3', 'seq-4'],
      ['seq-3'],
      ['seq-4'],
    ]);
  });

  it('gives up after the retry limit and reports the batch to the on-failure queue', async () => {
    const { invoke, calls } = fn(thrown, thrown, thrown);
    const sendMessage = vi.fn(async () => undefined);
    const source = { ...KINESIS, bisectBatchOnFunctionError: false };
    await deliverKinesisBatch(
      source,
      'shardId-1',
      batch,
      options({ invoke, aws: aws({ sendMessage }) }),
    );

    expect(calls).toHaveLength(3); // the first try and two retries
    expect(sendMessage).toHaveBeenCalledOnce();
    const [url, body] = sendMessage.mock.calls[0] as unknown as [string, string];
    expect(url).toBe('http://localhost:4566/000000000000/CdcFailureQueue');
    expect(JSON.parse(body)).toMatchObject({
      requestContext: {
        functionArn: 'arn:aws:lambda:eu-west-2:000000000000:function:CdcHandler',
        condition: 'RetryAttemptsExhausted',
        approximateInvokeCount: 3,
      },
      KinesisBatchInfo: {
        shardId: 'shardId-1',
        startSequenceNumber: 'seq-1',
        endSequenceNumber: 'seq-4',
        batchSize: 4,
        streamArn: 'arn:aws:kinesis:eu-west-2:000000000000:stream/CdcStream',
      },
    });
  });

  it('skips the batch without a report when there is no on-failure queue', async () => {
    const { invoke } = fn(thrown);
    const source: KinesisSource = {
      ...KINESIS,
      bisectBatchOnFunctionError: false,
      maximumRetryAttempts: 0,
    };
    const { onFailureQueueId: _unused, ...noDestination } = source;
    const opts = options({ invoke });
    await deliverKinesisBatch(noDestination, 'shard', batch, opts);
    expect(opts.log.failed).toHaveBeenCalledWith(
      noDestination,
      expect.stringContaining('giving up on 4 record(s)'),
    );
  });

  it('treats reported failures as success when the mapping does not report them', async () => {
    const { invoke, calls } = fn(failing('seq-1'));
    await deliverKinesisBatch(
      { ...KINESIS, reportBatchItemFailures: false },
      'shard',
      batch,
      options({ invoke }),
    );
    expect(calls).toHaveLength(1);
  });

  it('stops retrying as soon as it is told to stop', async () => {
    const controller = new AbortController();
    const invoke = vi.fn(async () => {
      controller.abort();
      return thrown;
    });
    await deliverKinesisBatch(
      { ...KINESIS, maximumRetryAttempts: -1 },
      'shard',
      batch,
      options({ invoke, signal: controller.signal }),
    );
    expect(invoke).toHaveBeenCalledOnce();
  });
});

describe('pollSqs', () => {
  const SQS: SqsSource = {
    kind: 'sqs',
    id: 'Mapping',
    functionId: 'Consumer',
    queueId: 'WorkQueue',
    batchSize: 10,
    reportBatchItemFailures: true,
  };
  const message = (id: string): QueueMessage => ({
    messageId: id,
    receiptHandle: `handle-${id}`,
    body: '{}',
    attributes: {},
    md5OfBody: '',
  });

  /** One batch, then stop. */
  async function deliverOnce(result: InvokeResult) {
    const controller = new AbortController();
    const deleteMessages = vi.fn(async () => undefined);
    const receive = vi.fn(async () => {
      if (receive.mock.calls.length > 1) {
        controller.abort();
        return [];
      }
      return [message('m1'), message('m2')];
    });
    const invoke = vi.fn(async () => result);
    await pollSqs(
      SQS,
      options({ invoke, aws: aws({ receive, deleteMessages }), signal: controller.signal }),
    );
    return { deleteMessages, invoke };
  }

  it('deletes the messages the function processed', async () => {
    const { deleteMessages, invoke } = await deliverOnce(ok);
    expect(deleteMessages).toHaveBeenCalledWith(expect.any(String), ['handle-m1', 'handle-m2']);
    expect(
      (invoke.mock.calls[0] as unknown as [string, { Records: { eventSource: string }[] }])[1]
        .Records[0]?.eventSource,
    ).toBe('aws:sqs');
  });

  it('leaves the ones it reports failed on the queue', async () => {
    const { deleteMessages } = await deliverOnce({
      functionError: false,
      payload: { batchItemFailures: [{ itemIdentifier: 'm2' }] },
    });
    expect(deleteMessages).toHaveBeenCalledWith(expect.any(String), ['handle-m1']);
  });

  it('leaves the whole batch when the function throws', async () => {
    const { deleteMessages } = await deliverOnce(thrown);
    expect(deleteMessages).not.toHaveBeenCalled();
  });
});

describe('runPollers', () => {
  it('reports a source that cannot be polled, without stopping the others', async () => {
    const failed = vi.fn();
    const shardIds = vi.fn(async () => {
      throw new Error('no such stream');
    });
    await runPollers(
      [KINESIS],
      options({ invoke: fn().invoke, aws: aws({ shardIds }), log: { delivered: vi.fn(), failed } }),
    );
    expect(failed).toHaveBeenCalledWith(KINESIS, 'stopped polling: no such stream');
  });

  it('reads each shard from the mapping starting position and delivers what arrives', async () => {
    const controller = new AbortController();
    const getRecords = vi.fn(async () => {
      if (getRecords.mock.calls.length > 1) {
        controller.abort();
        return { records: [], nextIterator: 'it-3' };
      }
      return { records: [record(1)], nextIterator: 'it-2' };
    });
    const shardIterator = vi.fn(async () => 'it-1');
    const { invoke, calls } = fn(ok);
    await runPollers(
      [KINESIS],
      options({
        invoke,
        signal: controller.signal,
        aws: aws({ shardIds: async () => ['shardId-0'], shardIterator, getRecords }),
      }),
    );
    expect(shardIterator).toHaveBeenCalledWith('CdcStream', 'shardId-0', 'LATEST');
    expect(calls).toEqual([['seq-1']]);
  });
});
