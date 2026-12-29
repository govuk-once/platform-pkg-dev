import {
  GetRecordsCommand,
  GetShardIteratorCommand,
  KinesisClient,
  ListShardsCommand,
  PutRecordsCommand,
} from '@aws-sdk/client-kinesis';
import {
  DeleteMessageBatchCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type { Invoke, PollerAws } from './event-pollers.js';

/** LocalStack, as `dev sam:start` runs it, from the host. */
export const LOCALSTACK_URL = 'http://localhost:4566';
const REGION = 'eu-west-2';
// LocalStack accepts any credentials; these only satisfy the SDK.
const CREDENTIALS = { accessKeyId: 'local', secretAccessKey: 'local' }; // pragma: allowlist secret

export function localKinesis(): KinesisClient {
  return new KinesisClient({ endpoint: LOCALSTACK_URL, region: REGION, credentials: CREDENTIALS });
}

export function localSqs(): SQSClient {
  return new SQSClient({ endpoint: LOCALSTACK_URL, region: REGION, credentials: CREDENTIALS });
}

/** The pollers' AWS calls, against LocalStack. */
export function localAws(kinesis = localKinesis(), sqs = localSqs()): PollerAws {
  return {
    async shardIds(stream) {
      const { Shards } = await kinesis.send(new ListShardsCommand({ StreamName: stream }));
      return (Shards ?? [])
        .map((shard) => shard.ShardId)
        .filter((id): id is string => id !== undefined);
    },
    async shardIterator(stream, shardId, from) {
      const { ShardIterator } = await kinesis.send(
        new GetShardIteratorCommand({
          StreamName: stream,
          ShardId: shardId,
          ShardIteratorType: from,
        }),
      );
      if (ShardIterator === undefined)
        throw new Error(`No shard iterator for ${stream}/${shardId}`);
      return ShardIterator;
    },
    async getRecords(iterator, limit) {
      const { Records, NextShardIterator } = await kinesis.send(
        new GetRecordsCommand({ ShardIterator: iterator, Limit: limit }),
      );
      return {
        records: (Records ?? []).map((record) => ({
          sequenceNumber: record.SequenceNumber ?? '',
          partitionKey: record.PartitionKey ?? '',
          data: Buffer.from(record.Data ?? new Uint8Array()).toString('base64'),
          approximateArrivalTimestamp: record.ApproximateArrivalTimestamp ?? new Date(),
        })),
        nextIterator: NextShardIterator,
      };
    },
    async queueUrl(queue) {
      const { QueueUrl } = await sqs.send(new GetQueueUrlCommand({ QueueName: queue }));
      if (QueueUrl === undefined) throw new Error(`No queue named ${queue}`);
      return QueueUrl;
    },
    async receive(queueUrl, max) {
      const { Messages } = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: max,
          WaitTimeSeconds: 1,
          MessageSystemAttributeNames: ['All'],
        }),
      );
      return (Messages ?? []).map((message) => ({
        messageId: message.MessageId ?? '',
        receiptHandle: message.ReceiptHandle ?? '',
        body: message.Body ?? '',
        attributes: { ...message.Attributes } as Record<string, string>,
        md5OfBody: message.MD5OfBody ?? '',
      }));
    },
    async deleteMessages(queueUrl, receiptHandles) {
      for (let i = 0; i < receiptHandles.length; i += 10) {
        await sqs.send(
          new DeleteMessageBatchCommand({
            QueueUrl: queueUrl,
            Entries: receiptHandles
              .slice(i, i + 10)
              .map((handle, n) => ({ Id: String(i + n), ReceiptHandle: handle })),
          }),
        );
      }
    },
    async sendMessage(queueUrl, body) {
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }));
    },
  };
}

/** Records onto a local stream, at most 500 a call as Kinesis allows. */
export async function putStreamRecords(
  kinesis: KinesisClient,
  stream: string,
  records: readonly { partitionKey: string; data: string }[],
): Promise<void> {
  for (let i = 0; i < records.length; i += 500) {
    await kinesis.send(
      new PutRecordsCommand({
        StreamName: stream,
        Records: records.slice(i, i + 500).map((record) => ({
          PartitionKey: record.partitionKey,
          Data: Buffer.from(record.data, 'utf8'),
        })),
      }),
    );
  }
}

/**
 * Invokes a function through `sam local start-lambda` - the Lambda Invoke API on
 * a local port, which runs it in SAM's (warm) container. A function error comes
 * back as a 200 with the X-Amz-Function-Error header, as from AWS.
 */
export function startLambdaInvoke(baseUrl: string, fetchImpl: typeof fetch = fetch): Invoke {
  return async (functionId, event) => {
    const response = await fetchImpl(
      `${baseUrl}/2015-03-31/functions/${encodeURIComponent(functionId)}/invocations`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
      },
    );
    const text = await response.text();
    let payload: unknown = text;
    try {
      payload = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      // A handler returning a plain string.
    }
    return {
      functionError: !response.ok || response.headers.get('x-amz-function-error') !== null,
      payload,
    };
  };
}
