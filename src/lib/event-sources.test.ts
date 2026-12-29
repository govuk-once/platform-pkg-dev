import { describe, expect, it } from 'vitest';
import { findEventSources } from './event-sources.js';

/** As CDK synthesises identifier-exchange's CdcStack, and a queue consumer. */
const TEMPLATE = {
  Resources: {
    CdcStream: { Type: 'AWS::Kinesis::Stream', Properties: { ShardCount: 1 } },
    CdcFailureQueue: { Type: 'AWS::SQS::Queue' },
    CdcHandler: { Type: 'AWS::Lambda::Function' },
    CdcHandlerKinesisEventSource: {
      Type: 'AWS::Lambda::EventSourceMapping',
      Properties: {
        FunctionName: { Ref: 'CdcHandler' },
        EventSourceArn: { 'Fn::GetAtt': ['CdcStream', 'Arn'] },
        BatchSize: 100,
        StartingPosition: 'LATEST',
        BisectBatchOnFunctionError: true,
        MaximumRetryAttempts: 3,
        FunctionResponseTypes: ['ReportBatchItemFailures'],
        DestinationConfig: {
          OnFailure: { Destination: { 'Fn::GetAtt': ['CdcFailureQueue', 'Arn'] } },
        },
      },
    },
    WorkQueue: { Type: 'AWS::SQS::Queue' },
    Consumer: { Type: 'AWS::Lambda::Function' },
    ConsumerSqsEventSource: {
      Type: 'AWS::Lambda::EventSourceMapping',
      Properties: {
        FunctionName: { Ref: 'Consumer' },
        EventSourceArn: { 'Fn::GetAtt': ['WorkQueue', 'Arn'] },
      },
    },
    Disabled: {
      Type: 'AWS::Lambda::EventSourceMapping',
      Properties: {
        Enabled: false,
        FunctionName: { Ref: 'Consumer' },
        EventSourceArn: { 'Fn::GetAtt': ['WorkQueue', 'Arn'] },
      },
    },
    Unknown: {
      Type: 'AWS::Lambda::EventSourceMapping',
      Properties: {
        FunctionName: { Ref: 'Consumer' },
        EventSourceArn: 'arn:aws:kafka:eu-west-2:1:cluster/x',
      },
    },
  },
};

describe('findEventSources', () => {
  it('reads a Kinesis mapping with its batching, retry and failure settings', () => {
    expect(findEventSources(TEMPLATE)[0]).toEqual({
      kind: 'kinesis',
      id: 'CdcHandlerKinesisEventSource',
      functionId: 'CdcHandler',
      streamId: 'CdcStream',
      batchSize: 100,
      startingPosition: 'LATEST',
      bisectBatchOnFunctionError: true,
      maximumRetryAttempts: 3,
      reportBatchItemFailures: true,
      onFailureQueueId: 'CdcFailureQueue',
    });
  });

  it("reads an SQS mapping, with the Lambda service's defaults where unset", () => {
    expect(findEventSources(TEMPLATE)[1]).toEqual({
      kind: 'sqs',
      id: 'ConsumerSqsEventSource',
      functionId: 'Consumer',
      queueId: 'WorkQueue',
      batchSize: 10,
      reportBatchItemFailures: false,
    });
  });

  it('skips disabled mappings and sources it cannot poll', () => {
    expect(findEventSources(TEMPLATE)).toHaveLength(2);
    expect(findEventSources({})).toEqual([]);
  });

  it('defaults a Kinesis mapping to retrying indefinitely, from the latest record', () => {
    const [source] = findEventSources({
      Resources: {
        S: { Type: 'AWS::Kinesis::Stream' },
        M: {
          Type: 'AWS::Lambda::EventSourceMapping',
          Properties: {
            FunctionName: { Ref: 'F' },
            EventSourceArn: { 'Fn::GetAtt': 'S.Arn' },
            StartingPosition: 'TRIM_HORIZON',
          },
        },
      },
    });
    expect(source).toMatchObject({
      kind: 'kinesis',
      streamId: 'S',
      startingPosition: 'TRIM_HORIZON',
      maximumRetryAttempts: -1,
      batchSize: 100,
    });
    expect(source).not.toHaveProperty('onFailureQueueId');
  });
});
