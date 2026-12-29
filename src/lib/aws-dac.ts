import { stringify } from 'yaml';

/**
 * A starting awsdac (AWS diagram-as-code) diagram from a CDK app's synthesised
 * stacks, for `dev docs:arch --init --from-cdk` - generated once, then edited by
 * hand. Canvas > AWS Cloud > Region > one box per stack, ordered so that a stack
 * sits left of the stacks it uses.
 *
 * Inside a stack, the architecture - APIs, functions, tables, queues - is laid
 * out in columns by what references what: a resource sits left of the ones it
 * calls. Supporting infrastructure (the VPC, keys, network ACLs) is drawn in a
 * column of its own and not linked, since everything would link to it. Roles,
 * policies, SSM parameters, log groups and CDK's own helpers fold away.
 *
 * Links are drawn for references within a stack, and across stacks through the
 * SSM parameters one stack writes and another reads.
 */

/** awsdac's icon definitions, pinned to the release `dev docs:arch` installs. */
export const DAC_DEFINITIONS_URL =
  'https://raw.githubusercontent.com/awslabs/diagram-as-code/da4efc00b55e6158b913e24952262edf8c61d496/definitions/definition-for-aws-icons-light.yaml';

export interface CfnTemplate {
  readonly Resources?: Readonly<Record<string, CfnResource>>;
  readonly Parameters?: Readonly<Record<string, { Type?: unknown; Default?: unknown }>>;
}

interface CfnResource {
  readonly Type?: string;
  readonly Properties?: Readonly<Record<string, unknown>>;
  readonly Metadata?: Readonly<Record<string, unknown>>;
}

export interface SynthesisedStack {
  readonly name: string;
  readonly template: CfnTemplate;
}

interface Look {
  /** awsdac's own definition for the CloudFormation type, or a named preset. */
  readonly type?: string;
  readonly preset?: string;
  /** Supporting infrastructure: drawn apart, and not linked to. */
  readonly infra?: true;
}

/** The resources drawn, and how. Anything else folds into the construct owning it. */
const LOOKS: Readonly<Record<string, Look>> = {
  'AWS::Lambda::Function': { type: 'AWS::Lambda::Function' },
  'AWS::ApiGateway::RestApi': { preset: 'Amazon API Gateway' },
  'AWS::ApiGatewayV2::Api': { type: 'AWS::ApiGatewayV2::Api' },
  'AWS::AppSync::GraphQLApi': { preset: 'AWS AppSync' },
  'AWS::DynamoDB::Table': { type: 'AWS::DynamoDB::Table' },
  'AWS::DSQL::Cluster': { preset: 'Amazon Aurora' },
  'AWS::RDS::DBCluster': { type: 'AWS::RDS::DBCluster' },
  'AWS::ElastiCache::ReplicationGroup': { preset: 'Amazon ElastiCache' },
  'AWS::S3::Bucket': { type: 'AWS::S3::Bucket' },
  'AWS::SQS::Queue': { type: 'AWS::SQS::Queue' },
  'AWS::SNS::Topic': { type: 'AWS::SNS::Topic' },
  'AWS::Events::Rule': { type: 'AWS::Events::Rule' },
  'AWS::Events::EventBus': { preset: 'Amazon EventBridge' },
  'AWS::StepFunctions::StateMachine': { preset: 'AWS Step Functions' },
  'AWS::Kinesis::Stream': { type: 'AWS::Kinesis::Stream' },
  'AWS::Cognito::UserPool': { type: 'AWS::Cognito::UserPool' },
  'AWS::CloudFront::Distribution': { preset: 'Amazon CloudFront' },
  'AWS::ElasticLoadBalancingV2::LoadBalancer': {
    type: 'AWS::ElasticLoadBalancingV2::LoadBalancer',
  },
  'AWS::ECS::Service': { type: 'AWS::ECS::Service' },
  'AWS::SecretsManager::Secret': { type: 'AWS::SecretsManager::Secret' },
  'AWS::WAFv2::WebACL': { type: 'AWS::WAFv2::WebACL', infra: true },
  'AWS::EC2::VPC': { preset: 'Virtual private cloud (VPC)', infra: true },
  'AWS::EC2::VPCEndpoint': { type: 'AWS::EC2::VPCEndpoint', infra: true },
  'AWS::EC2::NetworkAcl': { preset: 'Network access control list', infra: true },
  'AWS::KMS::Key': { preset: 'AWS Key Management Service (AWS KMS)', infra: true },
  'AWS::Signer::SigningProfile': { preset: 'AWS Signer', infra: true },
};

interface Node {
  readonly stack: string;
  readonly title: string;
  readonly look: Look;
}

/** awsdac ids: letters and digits only. */
const ident = (...parts: readonly string[]): string => parts.join('').replace(/[^A-Za-z0-9]/g, '');

/** Every logical id a value references through Ref or Fn::GetAtt. */
function references(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) references(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'Ref' && typeof inner === 'string') into.add(inner);
      else if (key === 'Fn::GetAtt') {
        const target = Array.isArray(inner) ? inner[0] : inner;
        if (typeof target === 'string') into.add(target.split('.')[0] ?? target);
      }
      references(inner, into);
    }
  }
  return into;
}

/** CDK's own machinery: custom resource providers, triggers, log retention. */
const isCdkHelper = (construct: string): boolean =>
  construct.startsWith('AWSCDK') ||
  construct.startsWith('Custom::') ||
  construct.startsWith('LogRetention');

/** Orders stacks so each sits left of the stacks it links to; ties alphabetically. */
function orderStacks(
  names: readonly string[],
  links: readonly (readonly [string, string])[],
): string[] {
  const remaining = new Set(names);
  const ordered: string[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter(
        (name) => !links.some(([from, to]) => to === name && from !== name && remaining.has(from)),
      )
      .toSorted((a, b) => a.localeCompare(b));
    // A cycle: take the first left, alphabetically, and carry on.
    const next = ready[0] ?? [...remaining].toSorted((a, b) => a.localeCompare(b))[0] ?? '';
    ordered.push(next);
    remaining.delete(next);
  }
  return ordered;
}

/** Columns within a stack: the longest chain of links reaching each resource. */
function columns(
  ids: readonly string[],
  links: readonly (readonly [string, string])[],
  nodes: Map<string, Node>,
): string[][] {
  const flow = ids
    .filter((id) => nodes.get(id)?.look.infra !== true)
    .toSorted((a, b) => a.localeCompare(b));
  const infra = ids
    .filter((id) => nodes.get(id)?.look.infra === true)
    .toSorted((a, b) => a.localeCompare(b));
  const inside = links.filter(([from, to]) => flow.includes(from) && flow.includes(to));
  const depth = new Map(flow.map((id) => [id, 0]));
  // At most one pass per resource: enough for any chain, and bounded on a cycle.
  for (let pass = 0; pass < flow.length; pass++) {
    for (const [from, to] of inside)
      depth.set(to, Math.max(depth.get(to) ?? 0, (depth.get(from) ?? 0) + 1));
  }
  const result: string[][] = [];
  for (const id of flow) (result[depth.get(id) ?? 0] ??= []).push(id);
  return [...result.filter((column) => column !== undefined), ...(infra.length > 0 ? [infra] : [])];
}

export function buildAwsDac(
  stacks: readonly SynthesisedStack[],
  options: { region: string },
): string {
  const nodes = new Map<string, Node>();
  /** stack/logicalId -> the construct that owns it, drawn or not. */
  const owner = new Map<string, string>();

  for (const { name, template } of stacks) {
    for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
      const path = resource.Metadata?.['aws:cdk:path'];
      const construct = (typeof path === 'string' ? path.split('/')[1] : undefined) ?? logicalId;
      const id = ident(name, construct);
      owner.set(`${name}/${logicalId}`, id);
      const look = resource.Type === undefined ? undefined : LOOKS[resource.Type];
      if (look === undefined || isCdkHelper(construct) || nodes.has(id)) continue;
      nodes.set(id, { stack: name, title: construct, look });
    }
  }

  // SSM parameter name -> the drawn construct whose value it publishes.
  const published = new Map<string, string>();
  for (const { name, template } of stacks) {
    for (const resource of Object.values(template.Resources ?? {})) {
      const parameterName = resource.Properties?.['Name'];
      if (resource.Type !== 'AWS::SSM::Parameter' || typeof parameterName !== 'string') continue;
      const target = [...references(resource.Properties?.['Value'])]
        .map((ref) => owner.get(`${name}/${ref}`))
        .find((id) => id !== undefined && nodes.has(id));
      if (target !== undefined) published.set(parameterName, target);
    }
  }

  const linkKeys = new Set<string>();
  for (const { name, template } of stacks) {
    // Another stack's parameter, read through an SSM-typed CloudFormation parameter.
    const reads = new Map<string, string | undefined>();
    for (const [id, parameter] of Object.entries(template.Parameters ?? {})) {
      if (
        String(parameter.Type).startsWith('AWS::SSM::Parameter::Value') &&
        typeof parameter.Default === 'string'
      ) {
        reads.set(id, published.get(parameter.Default));
      }
    }
    for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
      const from = owner.get(`${name}/${logicalId}`);
      if (from === undefined || !nodes.has(from)) continue;
      for (const ref of references(resource.Properties)) {
        const to = reads.has(ref) ? reads.get(ref) : owner.get(`${name}/${ref}`);
        const target = to === undefined ? undefined : nodes.get(to);
        if (to !== undefined && to !== from && target !== undefined && target.look.infra !== true) {
          linkKeys.add(`${from}|${to}`);
        }
      }
    }
  }
  const links = [...linkKeys]
    .toSorted((a, b) => a.localeCompare(b))
    .map((key) => key.split('|') as [string, string]);

  const stackOf = (id: string): string => nodes.get(id)?.stack ?? '';
  const order = orderStacks(
    stacks
      .map((stack) => stack.name)
      .filter((name) => [...nodes.values()].some((node) => node.stack === name)),
    links.map(([from, to]) => [stackOf(from), stackOf(to)] as const),
  );

  const resources: Record<string, unknown> = {
    Canvas: { Type: 'AWS::Diagram::Canvas', Children: ['AWSCloud'] },
    AWSCloud: { Type: 'AWS::Diagram::Cloud', Preset: 'AWSCloudNoLogo', Children: ['Region'] },
    Region: {
      Type: 'AWS::Region',
      Title: options.region,
      Direction: 'horizontal',
      Align: 'top',
      Children: order.map((name) => ident(name, 'Stack')),
    },
  };
  for (const name of order) {
    const ids = [...nodes].filter(([, node]) => node.stack === name).map(([id]) => id);
    const stackColumns = columns(ids, links, nodes);
    resources[ident(name, 'Stack')] = {
      Type: 'AWS::Diagram::Resource',
      Title: name,
      BorderColor: 'rgba(125, 137, 152, 255)',
      Direction: 'horizontal',
      Align: 'center',
      Children: stackColumns.map((_, i) => ident(name, 'Column', String(i + 1))),
    };
    stackColumns.forEach((column, i) => {
      resources[ident(name, 'Column', String(i + 1))] = {
        Type: 'AWS::Diagram::VerticalStack',
        Children: column,
      };
    });
  }
  for (const [id, node] of [...nodes].toSorted(([a], [b]) => a.localeCompare(b))) {
    resources[id] = {
      Type: node.look.type ?? 'AWS::Diagram::Resource',
      ...(node.look.preset === undefined ? {} : { Preset: node.look.preset }),
      Title: node.title,
    };
  }

  const diagram = {
    Diagram: {
      DefinitionFiles: [{ Type: 'URL', Url: DAC_DEFINITIONS_URL }],
      Resources: resources,
      Links: links.map(([from, to]) => ({
        Source: from,
        SourcePosition: 'E',
        Target: to,
        TargetPosition: 'W',
        // Right angles: links from one resource to many share a trunk instead of fanning out.
        Type: 'orthogonal',
        TargetArrowHead: { Type: 'Open' },
      })),
    },
  };

  const header = [
    '# Architecture diagram in awsdac (AWS diagram-as-code) format, generated from the',
    '# CDK app by `dev docs:arch --init --from-cdk` as a starting point: edit it freely.',
    '# `dev docs:arch` renders it to docs/aws-dac.png, and the dev-docs-arch hook does so',
    '# whenever it changes. Format: https://github.com/awslabs/diagram-as-code/blob/main/doc/introduction.md',
    '',
  ];
  return `${header.join('\n')}${stringify(diagram, { lineWidth: 0 })}`;
}
