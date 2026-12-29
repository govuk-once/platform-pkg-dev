# SAM Local Development

Run your CDK Lambda + API Gateway stack locally using SAM CLI and LocalStack.

## Quick Start

```sh
dev sam:start
```

This does everything: synths the CDK app with the SAM Aspect, starts LocalStack
(DynamoDB, S3, KMS), provisions tables, and launches the API on
`http://localhost:3000`.

## Commands

| Command                 | What it does                                            |
| ----------------------- | ------------------------------------------------------- |
| `dev sam:start [entry...]` | Synth → LocalStack up → provision resources → start API, stream/queue consumers and local CDC |
| `dev sam:synth [entry]` | Synthesise only (outputs to `cdk/.aws-sam/`)            |
| `dev sam:migrate`       | Re-run the migrator Lambdas against the running stack   |
| `dev sam:stop`          | Tear down LocalStack and clean up Lambda containers     |

Add `--built` to `sam:start` or `sam:synth` to bundle every Lambda once, up front, and serve
it from warm containers instead of hot reload - see [Feature and load tests](#feature-and-load-tests).

## Prerequisites

- Docker running
- SAM CLI installed (`brew install aws-sam-cli` or via `dev hooks install`)

## Example: DynamoDB (dynamo)

The dynamo example scaffolds an API with a DynamoDB-backed items endpoint.

### Endpoints

| Method | Path                 | Description    |
| ------ | -------------------- | -------------- |
| `GET`  | `/dynamo-items`      | List all items |
| `GET`  | `/dynamo-items/{id}` | Get one item   |
| `POST` | `/dynamo-items`      | Create an item |

### Create an item

Include a `secret` to see it encrypted with KMS before it is stored (see
[Encrypted fields](#encrypted-fields-kms)).

```sh
curl -X POST http://localhost:3000/dynamo-items \
  -H 'Content-Type: application/json' \
  -d '{"id": "item-1", "name": "First item", "category": "demo", "secret": "api-key-123"}'
```

Response (201):

```json
{
  "pk": "item-1",
  "id": "item-1",
  "name": "First item",
  "category": "demo",
  "createdAt": "2026-11-05T09:00:00.000Z",
  "secret": {
    "encrypted": "YTgwOTEyMTgtYzFl...",
    "decrypted": "api-key-123"
  }
}
```

### List all items

```sh
curl http://localhost:3000/dynamo-items
```

Response (200): an array of items in the same shape. Items created without a
`secret` have no `secret` field.

### Get a single item

```sh
curl http://localhost:3000/dynamo-items/item-1
```

Response (200): the item, in the same shape as the create response.

### Create several items

```sh
curl -X POST http://localhost:3000/dynamo-items \
  -H 'Content-Type: application/json' \
  -d '{"id": "item-2", "name": "Second item", "secret": "another-key-456"}'

curl -X POST http://localhost:3000/dynamo-items \
  -H 'Content-Type: application/json' \
  -d '{"id": "item-3", "name": "No secret", "status": "active"}'

curl http://localhost:3000/dynamo-items
```

## Encrypted fields (KMS)

The dynamo and DSQL examples each create a KMS key (LocalStack provides KMS
locally). If a POST body includes `secret`, the Lambda encrypts it with that key
and stores only the ciphertext: the `secretCiphertext` attribute in DynamoDB, the
`secret_ciphertext` column in DSQL. The plaintext is never written.

So you can see the stored value really is encrypted, every response from these
examples returns both sides:

```json
"secret": {
  "encrypted": "YTgwOTEyMTgtYzFl...",
  "decrypted": "api-key-123"
}
```

`encrypted` is exactly what is in the database; `decrypted` comes from a KMS
`Decrypt` call made for the response. That is for the demo only. A real API
should not return the decrypted secret.

Without a `secret` in the POST body there is nothing to encrypt, so the stored
ciphertext is empty and the response has no `secret` field.

The item id is bound into the ciphertext (the KMS encryption context), so a
ciphertext copied onto another item will not decrypt.

Locally, each key is reached through the alias `alias/<KeyLogicalId>`, which
`dev sam:start` creates in LocalStack and passes to the Lambda as `KMS_KEY_ID`.
Deployed, `KMS_KEY_ID` is the real key id.

## Example: DSQL (dsql)

The DSQL example runs an Aurora DSQL-backed items API against a local DSQL
emulator. It has the same shape as the dynamo example, including the encrypted
`secret` field, which is stored in its own `secret_ciphertext` column.

| Method | Path               | Description    |
| ------ | ------------------ | -------------- |
| `GET`  | `/dsql-items`      | List all items |
| `GET`  | `/dsql-items/{id}` | Get one item   |
| `POST` | `/dsql-items`      | Create an item |

```sh
curl -X POST http://localhost:3000/dsql-items \
  -H 'Content-Type: application/json' \
  -d '{"id": "item-1", "name": "Demo", "secret": "api-key-123"}'

curl http://localhost:3000/dsql-items/item-1
curl http://localhost:3000/dsql-items
```

Response (200) for the single item:

```json
{
  "id": "item-1",
  "name": "Demo",
  "secret": {
    "encrypted": "NjdhMjExNzQtM2Mx...",
    "decrypted": "api-key-123"
  },
  "createdAt": "2026-11-09T10:41:00.181Z"
}
```

The handler connects as `admin`. Deployed, it uses verified TLS and mints an IAM
auth token per connection with `DsqlSigner`. Locally, `dev sam:start` sets
`DSQL_LOCAL_ENDPOINT` to the emulator, which accepts any token over a plain
connection (its certificate is self-signed, so unverified TLS would add no
protection). The table comes
from the stack's `sam:dsql-schema` metadata, applied to the emulator on start.

## Example: SQS Queue (queue)

The queue example scaffolds an API where a POST sends a message to an SQS queue,
which triggers a consumer Lambda. You can see the consumer processing messages in
the SAM logs.

### Endpoints

| Method | Path        | Description                 |
| ------ | ----------- | --------------------------- |
| `POST` | `/messages` | Send a message to the queue |

### Send a message

```sh
curl -X POST http://localhost:3000/messages \
  -H 'Content-Type: application/json' \
  -d '{"action": "process-order", "orderId": "ORD-001"}'
```

Response (202):

```json
{
  "messageId": "a1b2c3d4-...",
  "status": "queued"
}
```

### Watching the producer

The producer Lambda logs each message to the SAM terminal before sending it to
SQS. Watch for lines like:

```
Sending to queue: {"id":"a1b2c3d4-...","action":"process-order","orderId":"ORD-001","sentAt":"2026-11-05T09:00:00.000Z"}
Message sent: a1b2c3d4-...
```

### Triggering the consumer

`dev sam:start` delivers the queue to the consumer itself (see
[Streams, queues and local CDC](#streams-queues-and-local-cdc)): send a message and the consumer's
logs appear in the same terminal. To invoke it by hand with a test event instead, use
`sam local invoke` in a separate terminal:

```sh
# From the package root, invoke the consumer with a test SQS event
sam local invoke ConsumerFunction40CB859D \
  -t cdk/.aws-sam/*QueueStack.template.json \
  --docker-network sam-local \
  --region eu-west-2 \
  -e - <<'EOF'
{
  "Records": [
    {
      "messageId": "test-001",
      "body": "{\"action\":\"process-order\",\"orderId\":\"ORD-001\"}",
      "attributes": {},
      "messageAttributes": {},
      "md5OfBody": "",
      "eventSource": "aws:sqs",
      "eventSourceARN": "arn:aws:sqs:eu-west-2:000000000000:queue",
      "awsRegion": "eu-west-2"
    }
  ]
}
EOF
```

You'll see the consumer output:

```
Consumer received 1 message(s)
Processing message: {"action":"process-order","orderId":"ORD-001"}
  messageId: test-001
  body.action: process-order
All messages processed
```

### Full flow: producer → SQS → consumer

Run these in separate terminals to see the complete flow:

**Terminal 1** — start the API:

```sh
dev sam:start
```

**Terminal 2** — send a message via the producer, then invoke the consumer:

```sh
# Send a message (producer sends to LocalStack SQS)
curl -X POST http://localhost:3000/messages \
  -H 'Content-Type: application/json' \
  -d '{"action": "send-email", "to": "user@example.com"}'

# Trigger the consumer manually with a test event
sam local invoke ConsumerFunction40CB859D \
  -t cdk/.aws-sam/*QueueStack.template.json \
  --docker-network sam-local \
  --region eu-west-2 \
  -e - <<'EOF'
{
  "Records": [
    {
      "messageId": "manual-test",
      "body": "{\"action\":\"send-email\",\"to\":\"user@example.com\"}",
      "attributes": {},
      "messageAttributes": {},
      "md5OfBody": "",
      "eventSource": "aws:sqs",
      "eventSourceARN": "arn:aws:sqs:eu-west-2:000000000000:queue",
      "awsRegion": "eu-west-2"
    }
  ]
}
EOF
```

## Both examples together

If you selected both examples during `dev init`, two stacks are created:

- `*DynamoStack` — items CRUD on port 3000
- `*QueueStack` — message queue on port 3000

SAM serves all routes from all stacks on the same port. You can use both
simultaneously:

```sh
# Create an item (dynamo stack)
curl -X POST http://localhost:3000/dynamo-items \
  -H 'Content-Type: application/json' \
  -d '{"id": "item-1", "name": "Hello", "secret": "api-key-123"}'

# Send a message (queue stack)
curl -X POST http://localhost:3000/messages \
  -H 'Content-Type: application/json' \
  -d '{"action": "notify", "target": "item-1"}'

# List items
curl http://localhost:3000/dynamo-items
```

## How it works

The layout `dev cdk:init --sam` creates:

```
cdk/bin/app.ts                     the main app (cdk.json runs it; no SAM code)
cdk/bin/sam.app.ts                 the local-only SAM app `dev sam:start` runs
cdk/lib/stacks/sam/sam-*.stack.ts  the example stacks
src/sam/*.handler.ts               their Lambda handlers
```

Both apps are run by `dev cdk:app`, which bundles the app with esbuild before
running it. Relative imports are written the normal way, with `.js` (`'../lib/stacks/sam/sam-dsql.stack.js'`),
and resolve to the `.ts` files.

`src/` is the Lambda package: it has its own `package.json` (the handlers' runtime
libraries, such as `pg` and the AWS SDK clients) and `tsconfig.json`, and is
listed in `pnpm-workspace.yaml`. Add a handler dependency there, not at the root:

```sh
pnpm --filter ./src add zod
```

1. **CDK Aspect** (`SAMLocalAspect` from `@govuk-connect/dev/sam`) — redirects
   each local Lambda to the esbuild wrapper: every `NodejsFunction`, from its own
   `entry`, and any other function with `sam:source-entry` metadata (which also
   overrides a `NodejsFunction`'s entry). Entries may be absolute, e.g.
   `path.join(REPO_ROOT, 'src/routes/thing/thing.handler.ts')` - the repo root is
   stripped, since the container mounts it as `/var/task`. Locally every Lambda
   also drops its `architecture` (e.g. `ARM_64`) for the default x86_64, which is
   what SAM's Docker images run; deploys keep it. Also collects DynamoDB table
   definitions for local provisioning.

2. **esbuild wrapper** (`.sam/wrapper.mjs`) — bundles your TypeScript handler on
   the fly inside the Lambda container. Caches by mtime so only changed files
   rebuild (~600ms first hit, instant on cache).

3. **LocalStack** (Docker) — provides DynamoDB, S3, KMS locally. The Aspect
   injects endpoint env vars so the AWS SDK clients connect to LocalStack
   automatically.

4. **SAM CLI** — runs the Lambda containers and API Gateway locally, routing
   HTTP requests to your handlers.

### Hot reload

Edit your handler source (`src/sam/dynamo.handler.ts`, `src/sam/queue-producer.handler.ts`, etc.) and hit the
endpoint again — the wrapper detects the file change and rebundles automatically.
No restart needed.

### Port

The API listens on `SAM_PORT` from the environment or the package's `.env`, else 3000. `dev cucumber`
and `dev k6` follow it, unless `BASE_URL` is set.

```bash
# .env
SAM_PORT=3100
```

The stream and queue consumers are served on `SAM_LAMBDA_PORT` (default 3001), the same way.
`dev sam:start` refuses to start while its port is in use - a second one would rebuild the
code the first is serving.

### Several apps together

Name more than one app entry and their stacks run as one local stack - say the main app and a
decoupled one whose consumers read the main app's data:

```bash
dev sam:start ./cdk/bin/main.app.ts ./cdk/bin/decoupled.app.ts --built
```

### Streams, queues and local CDC

`sam local start-api` only serves API routes; it never reads a stream or queue. So when the
stacks have Lambda event source mappings, `dev sam:start` also runs `sam local start-lambda`
and delivers to each function the way the Lambda service does:

- **Kinesis** - each shard from the mapping's starting position (`LATEST`: what arrives after
  `sam:start`), in batches of `batchSize`, as a `KinesisStreamEvent`. Reported item failures
  retry from the first failed record; a function error retries the batch, halved first with
  `bisectBatchOnError`; after `retryAttempts` the batch is skipped and, with an `onFailure` SQS
  destination, AWS's failure record is sent there.
- **SQS** - batches of up to `batchSize` as an `SQSEvent`. Processed messages are deleted, any
  reported failed are left; on a function error the batch is left to come back after the
  visibility timeout - and reach the dead-letter queue after `maxReceiveCount`, which
  LocalStack applies.

Each batch is logged in the `sam:start` terminal, with the function's own logs beside it.

**Local CDC for Aurora DSQL.** When a stack gives DSQL a CDC target - a Kinesis stream that a
role assumed by `dsql.amazonaws.com` may write to - `dev sam:start` captures the emulator's row
changes onto that stream, as DSQL does in AWS. It reads the emulator's PostgreSQL write-ahead
log through a logical replication slot (`test_decoding`, polled over SQL; the emulator runs with
`wal_level=logical`), from just after the migrators, and puts one record per committed insert,
update or delete:

```json
{
  "source": "dev-local-cdc",
  "schema": "public",
  "table": "linked_identifiers",
  "operation": "INSERT",
  "new": { "id": "…", "service": "app" },
  "old": null,
  "transactionId": "746",
  "commitTimestamp": "2026-12-29T15:30:17.900Z",
  "lsn": "0/1550E78"
}
```

This record shape is provisional: it carries what DSQL's CDC does, but is not yet matched to a
record captured from a deployed environment.

### Migrator Lambdas

A Lambda that runs your migrations should not be on the API - and with no API Gateway integration it
is not. Mark it as a migrator and `dev sam:start` invokes it once, after LocalStack and the DSQL
emulator are up and before the API starts. A failed migration (non-zero exit or a Lambda error
response) stops the start. `dev sam:migrate` re-runs them against the running stack;
`dev sam:start --skip-migrations` starts without them.

```ts
const migrator = new NodejsFunction(this, 'Migrator', {
  entry: path.join(REPO_ROOT, 'src/migrations/migrate.handler.ts'),
  environment: { DB_HOST: cluster.attrEndpoint, DB_NAME: 'postgres' }, // the deployed values
});
migrator.node.addMetadata('sam:migrator', {
  event: { direction: 'up' }, // optional, default {}
  order: 0, // optional; lower runs first, ties by logical id
  // Local only: applied on SAM_LOCAL synths, on top of the function's own environment.
  environment: { DB_HOST: 'sam-dsql-emulator', DB_PORT: '5432' },
});
```

Like every wrapped Lambda it also gets the local endpoints (`AWS_ENDPOINT_URL_*` for LocalStack and
`DSQL_LOCAL_ENDPOINT=sam-dsql-emulator`), runs on the `sam-local` Docker network so those hostnames
resolve, and has its timeout raised to at least 900s.

### Feature and load tests

Every example route ships with tests beside its handler:

| File                          | Run with       | Extends                                              |
| ----------------------------- | -------------- | ---------------------------------------------------- |
| `src/sam/*.handler.feature`   | `dev cucumber` | `src/cucumber.mjs` -> `@govuk-connect/dev/cucumber`  |
| `src/sam/*.handler.steps.ts`  | `dev cucumber` | shared steps and `ApiWorld` in `src/support/http.steps.ts` |
| `src/sam/*.handler.k6.ts`     | `dev k6`       | `devK6Options` from `@govuk-connect/dev/k6`          |

Hot reload rebundles a handler on every request, which would make load tests measure esbuild. Run
the tests against a built API instead:

```bash
dev sam:start --built   # bundles each Lambda into cdk/.aws-sam/built/, warm containers
dev cucumber            # in another terminal
dev k6                  # or: dev k6 src/sam/dsql.handler.k6.ts -- --vus 20 --duration 1m
```

Both call `BASE_URL` (default `http://127.0.0.1:3000`); set it to test a deployed environment.
`dev k6` installs the pinned k6 binary (checksum-verified, cached in `~/.gds-dev/cache/k6`) into
`node_modules/.bin` on first use. Step definitions are shared across all features, so step text
must be unique - name the route in a route's own steps.

## Troubleshooting

**Port 3000 in use** — stop the previous SAM session with `dev sam:stop` or
`Ctrl+C`, then retry.

**LocalStack not ready** — the init script waits up to 30 seconds. If it times
out, run `dev sam:stop` then `dev sam:start` again.

**esbuild not found** — ensure `esbuild` and `@esbuild/linux-x64` are in your
`devDependencies`. Run `dev sync` to add them.

**Handler not found** — check that the `NodejsFunction` `entry` (or `sam:source-entry`
metadata) points at the real file, inside the repo root (e.g. `src/sam/dynamo.handler.ts`).
Stack files run with their own `import.meta.dirname`, so a stack in `cdk/lib/stacks/`
reaches the repo root with `path.join(import.meta.dirname, '..', '..', '..')`.
