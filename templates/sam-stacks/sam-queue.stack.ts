import path from 'node:path';
import { Duration, Stack, type StackProps } from 'aws-cdk-lib';
import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { LambdaIntegration, RestApi } from 'aws-cdk-lib/aws-apigateway';
import type { Construct } from 'constructs';

// This file is cdk/lib/stacks/sam/, four levels below the package root.
const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..', '..');

export class SAMQueueStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const queue = new Queue(this, 'WorkQueue', {
      visibilityTimeout: Duration.seconds(30),
    });

    const producer = new NodejsFunction(this, 'ProducerFunction', {
      entry: path.join(REPO_ROOT, 'src/sam/queue-producer.handler.ts'),
      runtime: Runtime.NODEJS_24_X,
      environment: {
        QUEUE_URL: queue.queueUrl,
      },
    });

    queue.grantSendMessages(producer);

    const consumer = new NodejsFunction(this, 'ConsumerFunction', {
      entry: path.join(REPO_ROOT, 'src/sam/queue-consumer.handler.ts'),
      runtime: Runtime.NODEJS_24_X,
    });

    consumer.addEventSource(new SqsEventSource(queue, { batchSize: 10 }));

    const api = new RestApi(this, 'WorkApi');
    const messages = api.root.addResource('messages');

    messages.addMethod('POST', new LambdaIntegration(producer));
  }
}
