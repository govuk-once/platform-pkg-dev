import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildAwsDac, DAC_DEFINITIONS_URL, type SynthesisedStack } from './aws-dac.js';

const at = (stack: string, construct: string, child = 'Resource') => ({
  'aws:cdk:path': `${stack}/${construct}/${child}`,
});

/**
 * Shaped like identifier-exchange: an API stack whose handlers read the data
 * stack's cluster endpoint through an SSM parameter, and a network stack the
 * handlers' VPC config references.
 */
const STACKS: readonly SynthesisedStack[] = [
  {
    name: 'NetworkStack',
    template: {
      Resources: {
        Vpc8378EB38: { Type: 'AWS::EC2::VPC', Metadata: at('NetworkStack', 'Vpc') },
        KeyAB12: { Type: 'AWS::KMS::Key', Metadata: at('NetworkStack', 'DataKey') },
      },
    },
  },
  {
    name: 'ApiStack',
    template: {
      Parameters: {
        SsmClusterEndpoint: {
          Type: 'AWS::SSM::Parameter::Value<String>',
          Default: '/app/cluster-endpoint',
        },
      },
      Resources: {
        Api1234: { Type: 'AWS::ApiGateway::RestApi', Metadata: at('ApiStack', 'Api') },
        ApiMethodGet: {
          Type: 'AWS::ApiGateway::Method',
          Metadata: at('ApiStack', 'Api', 'Default/GET/Resource'),
          Properties: {
            RestApiId: { Ref: 'Api1234' },
            Integration: { Uri: { 'Fn::GetAtt': ['GetHandler5678', 'Arn'] } },
          },
        },
        GetHandler5678: {
          Type: 'AWS::Lambda::Function',
          Metadata: at('ApiStack', 'GetHandler'),
          Properties: {
            Environment: { Variables: { CLUSTER_ENDPOINT: { Ref: 'SsmClusterEndpoint' } } },
            KmsKeyArn: { 'Fn::ImportValue': 'key' },
            Role: { 'Fn::GetAtt': ['GetHandlerRole', 'Arn'] },
          },
        },
        GetHandlerRole: {
          Type: 'AWS::IAM::Role',
          Metadata: at('ApiStack', 'GetHandler', 'ServiceRole/Resource'),
        },
        LogsAB: { Type: 'AWS::Logs::LogGroup', Metadata: at('ApiStack', 'GetHandlerLogs') },
        Provider: {
          Type: 'AWS::Lambda::Function',
          Metadata: at('ApiStack', 'AWSCDK.TriggerCustomResourceProvider'),
        },
      },
    },
  },
  {
    name: 'DataStack',
    template: {
      Resources: {
        Cluster1: { Type: 'AWS::DSQL::Cluster', Metadata: at('DataStack', 'Cluster') },
        ClusterEndpointParam: {
          Type: 'AWS::SSM::Parameter',
          Metadata: at('DataStack', 'ClusterEndpointParameter'),
          Properties: {
            Name: '/app/cluster-endpoint',
            Value: { 'Fn::GetAtt': ['Cluster1', 'Endpoint'] },
          },
        },
      },
    },
  },
];

type Dac = {
  Diagram: {
    DefinitionFiles: { Url: string }[];
    Resources: Record<
      string,
      { Type: string; Preset?: string; Title?: string; Children?: string[] }
    >;
    Links: { Source: string; Target: string; Type: string }[];
  };
};

const yaml = buildAwsDac(STACKS, { region: 'eu-west-2' });
const dac = parse(yaml) as Dac;
const resources = dac.Diagram.Resources;

describe('buildAwsDac', () => {
  it('nests a box per stack in the region, ordered so a stack sits left of the stacks it uses', () => {
    expect(resources['Region']).toMatchObject({ Type: 'AWS::Region', Title: 'eu-west-2' });
    expect(resources['Region']?.Children).toEqual([
      'ApiStackStack',
      'DataStackStack',
      'NetworkStackStack',
    ]);
    expect(resources['ApiStackStack']).toMatchObject({
      Type: 'AWS::Diagram::Resource',
      Title: 'ApiStack',
    });
  });

  it('draws the architecture, folding roles, logs, parameters and CDK helpers away', () => {
    const titles = Object.values(resources)
      .map((r) => r.Title)
      .filter((t): t is string => t !== undefined && !/Stack$|^eu-west-2$/.test(t));
    expect(titles.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'Api',
      'Cluster',
      'DataKey',
      'GetHandler',
      'Vpc',
    ]);
    expect(resources['ApiStackGetHandler']).toEqual({
      Type: 'AWS::Lambda::Function',
      Title: 'GetHandler',
    });
    expect(resources['DataStackCluster']).toMatchObject({ Preset: 'Amazon Aurora' });
  });

  it('lays a stack out in columns by what calls what', () => {
    expect(resources['ApiStackStack']?.Children).toEqual(['ApiStackColumn1', 'ApiStackColumn2']);
    expect(resources['ApiStackColumn1']?.Children).toEqual(['ApiStackApi']);
    expect(resources['ApiStackColumn2']?.Children).toEqual(['ApiStackGetHandler']);
  });

  it('links within a stack and across stacks through SSM parameters, never to infrastructure', () => {
    expect(dac.Diagram.Links.map((l) => `${l.Source} -> ${l.Target}`)).toEqual([
      'ApiStackApi -> ApiStackGetHandler',
      'ApiStackGetHandler -> DataStackCluster',
    ]);
    expect(dac.Diagram.Links.every((l) => l.Type === 'orthogonal')).toBe(true);
  });

  it('puts supporting infrastructure in a column of its own', () => {
    expect(resources['NetworkStackStack']?.Children).toEqual(['NetworkStackColumn1']);
    expect(resources['NetworkStackColumn1']?.Children).toEqual([
      'NetworkStackDataKey',
      'NetworkStackVpc',
    ]);
  });

  it('pins the icon definitions to the installed awsdac, as the --init starter does', () => {
    expect(dac.Diagram.DefinitionFiles[0]?.Url).toBe(DAC_DEFINITIONS_URL);
    const starter = readFileSync(
      new URL('../../templates/docs/aws-dac.yaml', import.meta.url),
      'utf8',
    );
    expect(starter).toContain(DAC_DEFINITIONS_URL);
    expect(yaml.startsWith('# Architecture diagram in awsdac')).toBe(true);
  });

  it('survives stacks that reference each other both ways', () => {
    const cyclic: SynthesisedStack[] = [
      {
        name: 'A',
        template: {
          Parameters: { P: { Type: 'AWS::SSM::Parameter::Value<String>', Default: '/b' } },
          Resources: {
            FnA: {
              Type: 'AWS::Lambda::Function',
              Metadata: at('A', 'FnA'),
              Properties: { E: { Ref: 'P' } },
            },
            ParamA: {
              Type: 'AWS::SSM::Parameter',
              Properties: { Name: '/a', Value: { Ref: 'FnA' } },
            },
          },
        },
      },
      {
        name: 'B',
        template: {
          Parameters: { P: { Type: 'AWS::SSM::Parameter::Value<String>', Default: '/a' } },
          Resources: {
            FnB: {
              Type: 'AWS::Lambda::Function',
              Metadata: at('B', 'FnB'),
              Properties: { E: { Ref: 'P' } },
            },
            ParamB: {
              Type: 'AWS::SSM::Parameter',
              Properties: { Name: '/b', Value: { Ref: 'FnB' } },
            },
          },
        },
      },
    ];
    const both = parse(buildAwsDac(cyclic, { region: 'eu-west-2' })) as Dac;
    expect(both.Diagram.Resources['Region']?.Children).toEqual(['AStack', 'BStack']);
    expect(both.Diagram.Links).toHaveLength(2);
  });
});
