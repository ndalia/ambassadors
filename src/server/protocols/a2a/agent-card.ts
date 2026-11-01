import { A2A_PROTOCOL_VERSION, type AgentCard } from '@a2a-js/sdk';
import { getHostedAppOrigin } from '../../hosted-auth';
import { isSupabaseAuthMode } from '../../auth';
import { CHECKPOINT_EXTENSION_URI } from './checkpoint-context';

const checkpointExtension = {
  uri: CHECKPOINT_EXTENSION_URI,
  description: 'Optional checkpointed execution of recommend_and_prepare_cart; clients explicitly resume each persisted checkpoint.',
  required: false,
  params: {},
};

export function publicRequestOrigin(request: Request): string {
  if (isSupabaseAuthMode()) return getHostedAppOrigin();
  const url = new URL(request.url);
  return `${url.protocol}//${request.headers.get('host') || url.host}`;
}

export function buildAgentCard(origin: string): AgentCard {
  const skincare = process.env.AMBASSADORS_DEMO_SCENARIO === 'skincare';
  const authRequirement = { schemes: { demoBearer: { list: [] } } };
  return {
    name: skincare ? 'Dew Edit Demo Agent' : 'Northline Apparel Demo Agent',
    description: 'A fictional demo agent that proposes personalized catalog items. It never creates an order, makes a purchase, or mints purchase consent. Customer-scoped task snapshots and explicitly committed checkpoints are persisted in Supabase. Active synchronous execution streams cannot resume after a server restart; the client must explicitly retry or continue a checkpoint.',
    supportedInterfaces: [{
      url: new URL('/api/a2a', origin).toString(),
      protocolBinding: 'JSONRPC',
      tenant: 'northline',
      protocolVersion: A2A_PROTOCOL_VERSION,
    }],
    provider: { organization: skincare ? 'Dew Edit Fictional Demo' : 'Northline Apparel Demo', url: skincare ? 'https://dew-edit.example' : 'https://northline.example' },
    version: '1.0.0',
    capabilities: { streaming: true, pushNotifications: false, extensions: [checkpointExtension], extendedAgentCard: false },
    securitySchemes: {
      demoBearer: {
        scheme: {
          $case: 'httpAuthSecurityScheme',
          value: {
            description: 'Customer-scoped opaque bearer delegation with an explicit expiry. Hosted delegations are persisted and revocable; local mode uses a server-configured demo token.',
            scheme: 'Bearer',
            bearerFormat: 'opaque',
          },
        },
      },
    },
    securityRequirements: [authRequirement],
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [{
      id: 'recommend_and_prepare_cart',
      name: 'Recommend and prepare a cart proposal',
      description: 'Accepts one application/json data part with customerId, budgetCents, preferredStyles, intent="recommend_and_prepare_cart", and customerApprovalRequired=true. Returns up to three in-stock catalog proposals based on the delegated customer profile and approved budget cap. The response always requires separate customer approval; this skill does not create a cart, order, or purchase consent.',
      tags: ['recommendations', 'catalog', 'personalization'],
      examples: [JSON.stringify({ customerId: 'maya', budgetCents: skincare ? 8000 : 15000, preferredStyles: skincare ? [] : ['wide-leg'], intent: 'recommend_and_prepare_cart', customerApprovalRequired: true })],
      inputModes: ['application/json'],
      outputModes: ['application/json'],
      securityRequirements: [authRequirement],
    }],
    signatures: [],
  };
}
