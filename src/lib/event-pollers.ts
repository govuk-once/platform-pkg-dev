import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { EventSource, KinesisSource, SqsSource } from './event-sources.js';

/**
 * What the Lambda service does for a stream or queue event source, done locally:
 * read records from LocalStack, invoke the function (through `sam local
 * start-lambda`) with the event AWS would send, and act on the result the same
 * way - partial batch failures, bisecting a failing batch, retry limits, and the
 * on-failure destination.
 */

const REGION = 'eu-west-2';
const ACCOUNT = '000000000000';

/** One record read from a Kinesis shard. */
export interface StreamRecord {
  readonly sequenceNumber: string;
  readonly partitionKey: string;
  /** The record's bytes, base64 - as the Lambda event carries them. */
  readonly data: string;
  readonly approximateArrivalTimestamp: Date;
}

export interface QueueMessage {
  readonly messageId: string;
  readonly receiptHandle: string;
  readonly body: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly md5OfBody: string;
}

/** The AWS calls the pollers make - real ones from localAws(), fakes in tests. */
export interface PollerAws {
  readonly shardIds: (stream: string) => Promise<string[]>;
  readonly shardIterator: (
    stream: string,
    shardId: string,
    from: 'LATEST' | 'TRIM_HORIZON',
  ) => Promise<string>;
  readonly getRecords: (
    iterator: string,
    limit: number,
  ) => Promise<{ records: StreamRecord[]; nextIterator: string | undefined }>;
  readonly queueUrl: (queue: string) => Promise<string>;
  readonly receive: (queueUrl: string, max: number) => Promise<QueueMessage[]>;
  readonly deleteMessages: (queueUrl: string, receiptHandles: readonly string[]) => Promise<void>;
  readonly sendMessage: (queueUrl: string, body: string) => Promise<void>;
}

export interface InvokeResult {
  /** The function threw (or timed out): the whole batch failed. */
  readonly functionError: boolean;
  readonly payload: unknown;
}

export type Invoke = (functionId: string, event: unknown) => Promise<InvokeResult>;

export interface PollerLog {
  readonly delivered: (source: EventSource, count: number) => void;
  readonly failed: (source: EventSource, message: string) => void;
}

export interface PollerOptions {
  readonly aws: PollerAws;
  readonly invoke: Invoke;
  readonly log: PollerLog;
  /** Pause between empty polls, and before a retry. */
  readonly idleMs?: number;
  readonly signal: AbortSignal;
}

/** Waits, or stops waiting as soon as the signal aborts. */
const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal }).catch(() => undefined);

/** The item identifiers a function reported as failed, when it reports any. */
export function batchItemFailures(payload: unknown): string[] {
  const failures = (payload as { batchItemFailures?: unknown } | null)?.batchItemFailures;
  if (!Array.isArray(failures)) return [];
  return failures
    .map((failure) => (failure as { itemIdentifier?: unknown } | null)?.itemIdentifier)
    .filter((id): id is string => typeof id === 'string' && id !== '');
}

const streamArn = (stream: string) => `arn:aws:kinesis:${REGION}:${ACCOUNT}:stream/${stream}`;
const queueArn = (queue: string) => `arn:aws:sqs:${REGION}:${ACCOUNT}:${queue}`;
const functionArn = (fn: string) => `arn:aws:lambda:${REGION}:${ACCOUNT}:function:${fn}`;

/** The KinesisStreamEvent the Lambda service sends for a batch. */
export function kinesisEvent(
  source: KinesisSource,
  shardId: string,
  records: readonly StreamRecord[],
) {
  return {
    Records: records.map((record) => ({
      kinesis: {
        kinesisSchemaVersion: '1.0',
        partitionKey: record.partitionKey,
        sequenceNumber: record.sequenceNumber,
        data: record.data,
        approximateArrivalTimestamp: record.approximateArrivalTimestamp.getTime() / 1000,
      },
      eventSource: 'aws:kinesis',
      eventVersion: '1.0',
      eventID: `${shardId}:${record.sequenceNumber}`,
      eventName: 'aws:kinesis:record',
      invokeIdentityArn: `arn:aws:iam::${ACCOUNT}:role/local`,
      awsRegion: REGION,
      eventSourceARN: streamArn(source.streamId),
    })),
  };
}

/** The SQSEvent the Lambda service sends for a batch. */
export function sqsEvent(source: SqsSource, messages: readonly QueueMessage[]) {
  return {
    Records: messages.map((message) => ({
      messageId: message.messageId,
      receiptHandle: message.receiptHandle,
      body: message.body,
      attributes: message.attributes,
      messageAttributes: {},
      md5OfBody: message.md5OfBody,
      eventSource: 'aws:sqs',
      eventSourceARN: queueArn(source.queueId),
      awsRegion: REGION,
    })),
  };
}

/** The record the Lambda service sends to an on-failure destination for a Kinesis batch. */
export function kinesisFailureRecord(
  source: KinesisSource,
  shardId: string,
  records: readonly StreamRecord[],
  invokeCount: number,
) {
  const first = records[0];
  const last = records.at(-1);
  return {
    requestContext: {
      requestId: randomUUID(),
      functionArn: functionArn(source.functionId),
      condition: 'RetryAttemptsExhausted',
      approximateInvokeCount: invokeCount,
    },
    responseContext: { statusCode: 200, executedVersion: '$LATEST', functionError: 'Unhandled' },
    version: '1.0',
    timestamp: new Date().toISOString(),
    KinesisBatchInfo: {
      shardId,
      startSequenceNumber: first?.sequenceNumber,
      endSequenceNumber: last?.sequenceNumber,
      approximateArrivalOfFirstRecord: first?.approximateArrivalTimestamp.toISOString(),
      approximateArrivalOfLastRecord: last?.approximateArrivalTimestamp.toISOString(),
      batchSize: records.length,
      streamArn: streamArn(source.streamId),
    },
  };
}

/**
 * Delivers one batch from a shard until it succeeds or gives up: a reported
 * failure retries from the first failed record; a function error retries the
 * batch, halved first when the mapping bisects; past the retry limit, the
 * on-failure destination is told and the batch is skipped, as AWS does.
 */
export async function deliverKinesisBatch(
  source: KinesisSource,
  shardId: string,
  batch: readonly StreamRecord[],
  options: PollerOptions,
): Promise<void> {
  // Each pending piece of the batch, with how many times it has been tried.
  const pending: { records: readonly StreamRecord[]; attempts: number }[] = [
    { records: batch, attempts: 0 },
  ];

  while (pending.length > 0 && !options.signal.aborted) {
    const piece = pending.shift();
    if (piece === undefined || piece.records.length === 0) continue;

    const result = await options.invoke(
      source.functionId,
      kinesisEvent(source, shardId, piece.records),
    );
    const failed =
      source.reportBatchItemFailures && !result.functionError
        ? batchItemFailures(result.payload)
        : [];

    if (!result.functionError && failed.length === 0) {
      options.log.delivered(source, piece.records.length);
      continue;
    }

    const attempts = piece.attempts + 1;
    let remaining = piece.records;
    if (!result.functionError) {
      // Retry from the first failed record: everything before it succeeded.
      const index = piece.records.findIndex((record) => failed.includes(record.sequenceNumber));
      if (index > 0) options.log.delivered(source, index);
      remaining = index === -1 ? piece.records : piece.records.slice(index);
      options.log.failed(
        source,
        `${failed.length} record(s) reported failed - retrying from ${remaining[0]?.sequenceNumber}`,
      );
    } else {
      options.log.failed(source, `function error on ${piece.records.length} record(s)`);
    }

    if (source.maximumRetryAttempts >= 0 && attempts > source.maximumRetryAttempts) {
      options.log.failed(
        source,
        `giving up on ${remaining.length} record(s) after ${attempts} attempt(s)`,
      );
      if (source.onFailureQueueId !== undefined) {
        const url = await options.aws.queueUrl(source.onFailureQueueId);
        await options.aws.sendMessage(
          url,
          JSON.stringify(kinesisFailureRecord(source, shardId, remaining, attempts)),
        );
      }
      continue;
    }

    await sleep(options.idleMs ?? 1000, options.signal);
    if (result.functionError && source.bisectBatchOnFunctionError && remaining.length > 1) {
      const half = Math.ceil(remaining.length / 2);
      pending.unshift(
        { records: remaining.slice(0, half), attempts },
        { records: remaining.slice(half), attempts },
      );
    } else {
      pending.unshift({ records: remaining, attempts });
    }
  }
}

async function pollShard(
  source: KinesisSource,
  shardId: string,
  options: PollerOptions,
): Promise<void> {
  let iterator: string | undefined = await options.aws.shardIterator(
    source.streamId,
    shardId,
    source.startingPosition,
  );
  while (iterator !== undefined && !options.signal.aborted) {
    const { records, nextIterator } = await options.aws.getRecords(iterator, source.batchSize);
    iterator = nextIterator;
    if (records.length === 0) {
      await sleep(options.idleMs ?? 1000, options.signal);
      continue;
    }
    await deliverKinesisBatch(source, shardId, records, options);
  }
}

export async function pollKinesis(source: KinesisSource, options: PollerOptions): Promise<void> {
  const shards = await options.aws.shardIds(source.streamId);
  await Promise.all(shards.map((shardId) => pollShard(source, shardId, options)));
}

/**
 * Receives and delivers queue messages: deleted when the function succeeds,
 * except any it reports failed; left alone on a function error, so they come
 * back after the visibility timeout - and reach the dead-letter queue after the
 * queue's maxReceiveCount, which LocalStack applies.
 */
export async function pollSqs(source: SqsSource, options: PollerOptions): Promise<void> {
  const url = await options.aws.queueUrl(source.queueId);
  while (!options.signal.aborted) {
    const messages = await options.aws.receive(url, Math.min(source.batchSize, 10));
    if (messages.length === 0) {
      await sleep(options.idleMs ?? 1000, options.signal);
      continue;
    }
    const result = await options.invoke(source.functionId, sqsEvent(source, messages));
    if (result.functionError) {
      options.log.failed(
        source,
        `function error on ${messages.length} message(s) - left on the queue`,
      );
      continue;
    }
    const failed = source.reportBatchItemFailures ? batchItemFailures(result.payload) : [];
    const done = messages.filter((message) => !failed.includes(message.messageId));
    if (done.length > 0)
      await options.aws.deleteMessages(
        url,
        done.map((m) => m.receiptHandle),
      );
    options.log.delivered(source, done.length);
    if (failed.length > 0)
      options.log.failed(source, `${failed.length} message(s) reported failed - left on the queue`);
  }
}

/** Polls every source until the signal aborts; a source that fails is reported, not fatal. */
export async function runPollers(
  sources: readonly EventSource[],
  options: PollerOptions,
): Promise<void> {
  await Promise.all(
    sources.map(async (source) => {
      try {
        await (source.kind === 'kinesis' ? pollKinesis(source, options) : pollSqs(source, options));
      } catch (error) {
        if (!options.signal.aborted) {
          options.log.failed(
            source,
            `stopped polling: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }),
  );
}
