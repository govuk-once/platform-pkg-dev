/**
 * The Lambda event source mappings in a SAM-local template: which function reads
 * which Kinesis stream or SQS queue, and how. `sam local start-api` serves API
 * routes but never polls a stream or queue, so `dev sam:start` does it instead
 * (see event-pollers.ts), following these the way the Lambda service would.
 */

export interface KinesisSource {
  readonly kind: 'kinesis';
  /** The mapping's logical id, for logs. */
  readonly id: string;
  /** Function and stream logical ids - also their local names. */
  readonly functionId: string;
  readonly streamId: string;
  readonly batchSize: number;
  readonly startingPosition: 'LATEST' | 'TRIM_HORIZON';
  readonly bisectBatchOnFunctionError: boolean;
  /** -1 (the default) retries until the records expire; locally, until stopped. */
  readonly maximumRetryAttempts: number;
  readonly reportBatchItemFailures: boolean;
  /** Logical id of the SQS queue failed batches are reported to, if any. */
  readonly onFailureQueueId?: string;
}

export interface SqsSource {
  readonly kind: 'sqs';
  readonly id: string;
  readonly functionId: string;
  readonly queueId: string;
  readonly batchSize: number;
  readonly reportBatchItemFailures: boolean;
}

export type EventSource = KinesisSource | SqsSource;

interface Resource {
  readonly Type?: string;
  readonly Properties?: Readonly<Record<string, unknown>>;
}

/** The logical id a Ref or Fn::GetAtt points at, if it is one. */
function target(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const ref = (value as { Ref?: unknown }).Ref;
  if (typeof ref === 'string') return ref;
  const getAtt = (value as { 'Fn::GetAtt'?: unknown })['Fn::GetAtt'];
  const name = Array.isArray(getAtt) ? getAtt[0] : getAtt;
  return typeof name === 'string' ? name.split('.')[0] : undefined;
}

const number = (value: unknown, fallback: number): number =>
  typeof value === 'number' ? value : fallback;

export function findEventSources(template: {
  readonly Resources?: Readonly<Record<string, unknown>>;
}): EventSource[] {
  const resources = (template.Resources ?? {}) as Readonly<Record<string, Resource>>;
  const sources: EventSource[] = [];

  for (const [id, raw] of Object.entries(resources)) {
    if (raw.Type !== 'AWS::Lambda::EventSourceMapping') continue;
    const props = raw.Properties ?? {};
    if (props['Enabled'] === false) continue;

    const functionId = target(props['FunctionName']);
    const sourceId = target(props['EventSourceArn']);
    if (functionId === undefined || sourceId === undefined) continue;
    const sourceType = resources[sourceId]?.Type;
    const responseTypes = props['FunctionResponseTypes'];
    const reportBatchItemFailures =
      Array.isArray(responseTypes) && responseTypes.includes('ReportBatchItemFailures');

    if (sourceType === 'AWS::Kinesis::Stream') {
      const destination = (props['DestinationConfig'] as { OnFailure?: { Destination?: unknown } })
        ?.OnFailure?.Destination;
      const onFailureQueueId = target(destination);
      sources.push({
        kind: 'kinesis',
        id,
        functionId,
        streamId: sourceId,
        batchSize: number(props['BatchSize'], 100),
        startingPosition: props['StartingPosition'] === 'TRIM_HORIZON' ? 'TRIM_HORIZON' : 'LATEST',
        bisectBatchOnFunctionError: props['BisectBatchOnFunctionError'] === true,
        maximumRetryAttempts: number(props['MaximumRetryAttempts'], -1),
        reportBatchItemFailures,
        ...(onFailureQueueId !== undefined &&
        resources[onFailureQueueId]?.Type === 'AWS::SQS::Queue'
          ? { onFailureQueueId }
          : {}),
      });
    } else if (sourceType === 'AWS::SQS::Queue') {
      sources.push({
        kind: 'sqs',
        id,
        functionId,
        queueId: sourceId,
        batchSize: number(props['BatchSize'], 10),
        reportBatchItemFailures,
      });
    }
  }

  return sources.toSorted((a, b) => a.id.localeCompare(b.id));
}
