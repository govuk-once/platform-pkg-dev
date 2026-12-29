import type { KinesisClient } from '@aws-sdk/client-kinesis';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { describe, expect, it, vi } from 'vitest';
import { localAws, putStreamRecords, startLambdaInvoke } from './local-aws.js';

/** A fake SDK client: answers each command by its class name, recording the input. */
function client(answers: Record<string, (input: Record<string, unknown>) => unknown>) {
  const sent: { command: string; input: Record<string, unknown> }[] = [];
  const send = vi.fn(
    async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = command.constructor.name;
      sent.push({ command: name, input: command.input });
      const answer = answers[name];
      if (answer === undefined) throw new Error(`unexpected ${name}`);
      return answer(command.input);
    },
  );
  return { client: { send } as unknown, sent };
}

describe('localAws', () => {
  it('lists shards, reads from an iterator and decodes records as the Lambda event carries them', async () => {
    const kinesis = client({
      ListShardsCommand: () => ({ Shards: [{ ShardId: 'shardId-0' }, {}] }),
      GetShardIteratorCommand: () => ({ ShardIterator: 'it-1' }),
      GetRecordsCommand: () => ({
        Records: [
          {
            SequenceNumber: '49',
            PartitionKey: 'public.items',
            Data: new TextEncoder().encode('{"n":1}'),
            ApproximateArrivalTimestamp: new Date('2026-12-29T10:00:00Z'),
          },
        ],
        NextShardIterator: 'it-2',
      }),
    });
    const aws = localAws(kinesis.client as KinesisClient, client({}).client as SQSClient);

    expect(await aws.shardIds('CdcStream')).toEqual(['shardId-0']);
    expect(await aws.shardIterator('CdcStream', 'shardId-0', 'LATEST')).toBe('it-1');
    expect(await aws.getRecords('it-1', 100)).toEqual({
      records: [
        {
          sequenceNumber: '49',
          partitionKey: 'public.items',
          data: Buffer.from('{"n":1}').toString('base64'),
          approximateArrivalTimestamp: new Date('2026-12-29T10:00:00Z'),
        },
      ],
      nextIterator: 'it-2',
    });
    expect(kinesis.sent[1]).toEqual({
      command: 'GetShardIteratorCommand',
      input: { StreamName: 'CdcStream', ShardId: 'shardId-0', ShardIteratorType: 'LATEST' },
    });
    expect(kinesis.sent[2]?.input).toEqual({ ShardIterator: 'it-1', Limit: 100 });
  });

  it('fails without a shard iterator', async () => {
    const kinesis = client({ GetShardIteratorCommand: () => ({}) });
    const aws = localAws(kinesis.client as KinesisClient, client({}).client as SQSClient);
    await expect(aws.shardIterator('S', 'shard', 'TRIM_HORIZON')).rejects.toThrow(
      'No shard iterator for S/shard',
    );
  });

  it('receives, deletes in batches of ten, and sends queue messages', async () => {
    const sqs = client({
      GetQueueUrlCommand: ({ QueueName }) => ({
        QueueUrl: `http://localhost:4566/000000000000/${String(QueueName)}`,
      }),
      ReceiveMessageCommand: () => ({
        Messages: [
          {
            MessageId: 'm1',
            ReceiptHandle: 'h1',
            Body: '{}',
            Attributes: { ApproximateReceiveCount: '1' },
            MD5OfBody: 'x',
          },
          {},
        ],
      }),
      DeleteMessageBatchCommand: () => ({}),
      SendMessageCommand: () => ({}),
    });
    const aws = localAws(client({}).client as KinesisClient, sqs.client as SQSClient);

    const url = await aws.queueUrl('CdcFailureQueue');
    expect(url).toBe('http://localhost:4566/000000000000/CdcFailureQueue');
    const messages = await aws.receive(url, 10);
    expect(messages[0]).toEqual({
      messageId: 'm1',
      receiptHandle: 'h1',
      body: '{}',
      attributes: { ApproximateReceiveCount: '1' },
      md5OfBody: 'x',
    });
    expect(messages[1]).toMatchObject({ messageId: '', body: '' });

    await aws.deleteMessages(
      url,
      Array.from({ length: 12 }, (_, i) => `h${i}`),
    );
    const deletes = sqs.sent.filter((s) => s.command === 'DeleteMessageBatchCommand');
    expect(deletes.map((d) => (d.input['Entries'] as unknown[]).length)).toEqual([10, 2]);

    await aws.sendMessage(url, '{"report":true}');
    expect(sqs.sent.at(-1)).toEqual({
      command: 'SendMessageCommand',
      input: { QueueUrl: url, MessageBody: '{"report":true}' },
    });
  });

  it('fails for a queue that does not exist', async () => {
    const sqs = client({ GetQueueUrlCommand: () => ({}) });
    const aws = localAws(client({}).client as KinesisClient, sqs.client as SQSClient);
    await expect(aws.queueUrl('Nope')).rejects.toThrow('No queue named Nope');
  });
});

describe('putStreamRecords', () => {
  it('puts records in calls of at most 500, as Kinesis allows', async () => {
    const kinesis = client({ PutRecordsCommand: () => ({ FailedRecordCount: 0 }) });
    const records = Array.from({ length: 501 }, (_, i) => ({
      partitionKey: 'public.items',
      data: `{"n":${i}}`,
    }));
    await putStreamRecords(kinesis.client as KinesisClient, 'CdcStream', records);

    expect(kinesis.sent.map((s) => (s.input['Records'] as unknown[]).length)).toEqual([500, 1]);
    const [first] = (kinesis.sent[0]?.input['Records'] ?? []) as {
      PartitionKey: string;
      Data: Uint8Array;
    }[];
    expect(first?.PartitionKey).toBe('public.items');
    expect(Buffer.from(first?.Data ?? []).toString()).toBe('{"n":0}');
  });
});

describe('startLambdaInvoke', () => {
  const respond = (body: string, init: ResponseInit = {}) =>
    vi.fn(async () => new Response(body, init)) as unknown as typeof fetch;

  it('invokes the function by name through the Lambda API and reads its JSON result', async () => {
    const fetchImpl = respond('{"batchItemFailures":[]}');
    const result = await startLambdaInvoke('http://127.0.0.1:3001', fetchImpl)('CdcHandler', {
      Records: [],
    });

    expect(result).toEqual({ functionError: false, payload: { batchItemFailures: [] } });
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/2015-03-31/functions/CdcHandler/invocations',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"Records":[]}',
      },
    );
  });

  it('reports a function error, from the header or a failed request', async () => {
    const thrown = respond('{"errorMessage":"boom"}', {
      headers: { 'X-Amz-Function-Error': 'Unhandled' },
    });
    expect(await startLambdaInvoke('http://x', thrown)('F', {})).toEqual({
      functionError: true,
      payload: { errorMessage: 'boom' },
    });
    expect(
      (await startLambdaInvoke('http://x', respond('', { status: 502 }))('F', {})).functionError,
    ).toBe(true);
  });

  it('keeps a plain-text or empty result as it is', async () => {
    expect((await startLambdaInvoke('http://x', respond('done'))('F', {})).payload).toBe('done');
    expect((await startLambdaInvoke('http://x', respond(''))('F', {})).payload).toBeUndefined();
  });
});
