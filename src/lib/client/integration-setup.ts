import { ApiError, request } from '@/lib/api-client';
import type { IntegrationSetup, ZapierSetupCapabilityId, ZapierSetupState } from '@/contracts/integration-setup';

const capabilityIds: ZapierSetupCapabilityId[] = [
  'customer_updates',
  'order_events',
  'shipment_delays',
  'catalog_updates',
  'stock_adjustments',
];
const capabilityStates: ZapierSetupState[] = [
  'disabled',
  'server_configured',
  'local_constraints_incomplete',
  'hosted_unavailable',
];
const workspaceModes = new Set(['local_demo', 'hosted', 'unavailable']);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validEndpointTemplate(value: unknown): boolean {
  return value === undefined || (typeof value === 'string'
    && value.length <= 240
    && /^\/api\/integrations\/zapier\/[a-z0-9/_?={}.-]+$/u.test(value));
}

function validSetup(value: unknown): value is IntegrationSetup {
  if (!record(value) || typeof value.asOf !== 'string' || !Number.isFinite(Date.parse(value.asOf))
    || typeof value.workspaceMode !== 'string' || !workspaceModes.has(value.workspaceMode)) return false;
  if (!record(value.zapier) || value.zapier.transport !== 'local_only' || value.zapier.providerConnection !== 'not_checked'
    || !Array.isArray(value.zapier.capabilities) || value.zapier.capabilities.length !== capabilityIds.length) return false;
  const ids = new Set<string>();
  for (const capability of value.zapier.capabilities) {
    if (!record(capability) || typeof capability.id !== 'string' || !capabilityIds.includes(capability.id as ZapierSetupCapabilityId)
      || ids.has(capability.id) || typeof capability.state !== 'string' || !capabilityStates.includes(capability.state as ZapierSetupState)
      || !validEndpointTemplate(capability.endpointTemplate)) return false;
    ids.add(capability.id);
  }
  if (ids.size !== capabilityIds.length || !record(value.sms)
    || !['disabled', 'configuration_incomplete', 'server_configured'].includes(String(value.sms.state))
    || value.sms.purpose !== 'demo_notification' || value.sms.providerCapability !== 'not_checked'
    || value.sms.senderRegistration !== 'not_checked' || value.sms.deliveryEvidence !== 'not_checked') return false;
  return true;
}

export async function getIntegrationSetup(signal?: AbortSignal) {
  const result = await request<IntegrationSetup>('/integrations/setup', undefined, undefined, signal);
  if (!validSetup(result.data)) throw new ApiError('INVALID_RESPONSE', 'The integration configuration could not be verified.');
  return result;
}
