import path from 'node:path';
import { Stack, type StackProps } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LambdaIntegration, RestApi } from 'aws-cdk-lib/aws-apigateway';
import { Key } from 'aws-cdk-lib/aws-kms';
import type { Construct } from 'constructs';

// This file is cdk/lib/stacks/sam/, four levels below the package root.
const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..', '..');

export class SAMDynamoDBStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const table = new Table(this, 'DynamoItemsTable', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
    });

    // Encrypts the item's `secret` field before it is written.
    const key = new Key(this, 'DynamoItemsKey', { enableKeyRotation: true });

    const fn = new NodejsFunction(this, 'DynamoItemsFunction', {
      entry: path.join(REPO_ROOT, 'src/sam/dynamo.handler.ts'),
      runtime: Runtime.NODEJS_24_X,
      environment: {
        TABLE_NAME: table.tableName,
        KMS_KEY_ID: key.keyId,
      },
    });

    table.grantReadWriteData(fn);
    key.grantEncryptDecrypt(fn);

    const api = new RestApi(this, 'ItemsApi');
    const items = api.root.addResource('dynamo-items');
    const item = items.addResource('{id}');

    const integration = new LambdaIntegration(fn);
    items.addMethod('GET', integration);
    items.addMethod('POST', integration);
    item.addMethod('GET', integration);
  }
}
