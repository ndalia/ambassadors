import { A2A_PROTOCOL_VERSION, type AgentCard } from '@a2a-js/sdk';

export function publicRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  return `${url.protocol}//${request.headers.get('host') || url.host}`;
}

export function buildAgentCard(origin: string): AgentCard {
  const authRequirement = { schemes: { demoBearer: { list: [] } } };
  return {
    name: 'Northline Apparel Demo Agent',
    description: 'A fictional demo agent that proposes personalized catalog items. It never creates an order, makes a purchase, or mints purchase consent. A2A task history is held in memory and may not survive a restart; recommendation telemetry is persisted.',
    supportedInterfaces: [{
      url: new URL('/api/a2a', origin).toString(),
      protocolBinding: 'JSONRPC',
      tenant: 'northline',
      protocolVersion: A2A_PROTOCOL_VERSION,
    }],
    provider: { organization: 'Northline Apparel Demo', url: 'https://northline.example' },
    version: '1.0.0',
    capabilities: { streaming: true, pushNotifications: false, extensions: [], extendedAgentCard: false },
    securitySchemes: {
      demoBearer: {
        scheme: {
          $case: 'httpAuthSecurityScheme',
          value: {
            description: 'Local demo bearer token, bound to one customer profile and an explicit expiry.',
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
      examples: ['{"customerId":"maya","budgetCents":15000,"preferredStyles":["wide-leg"],"intent":"recommend_and_prepare_cart","customerApprovalRequired":true}'],
      inputModes: ['application/json'],
      outputModes: ['application/json'],
      securityRequirements: [authRequirement],
    }],
    signatures: [],
  };
}
