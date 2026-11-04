import type { Principal } from '../auth';
import { ORG_ID, isDbConfigured } from '../db';
import { AppError } from '../errors';
import { hostedPilotEnabled } from '../runtime';
import { getSmsConfigurationState } from '../notifications/runtime';
import type { IntegrationSetup, ZapierSetupCapabilityId, ZapierSetupState } from '../../contracts/integration-setup';
import { isMockZapierDatabaseConfigured, isZapierAppOriginConfigured, isZapierTokenConfigured } from './zapier-customer-updates';

const capabilities: { id: ZapierSetupCapabilityId; flag: string; endpointTemplate: string }[] = [
  { id: 'customer_updates', flag: 'AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED', endpointTemplate: '/api/integrations/zapier/customer-updates' },
  { id: 'order_events', flag: 'AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', endpointTemplate: '/api/integrations/zapier/order-events' },
  { id: 'shipment_delays', flag: 'AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', endpointTemplate: '/api/integrations/zapier/shipment-delay-events' },
  { id: 'catalog_updates', flag: 'AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', endpointTemplate: '/api/integrations/zapier/catalog-updates' },
  { id: 'stock_adjustments', flag: 'AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', endpointTemplate: '/api/integrations/zapier/stock-adjustments' },
];

function assertStaff(principal: Principal): asserts principal is Principal {
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) {
    throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  }
}

function workspaceMode(): IntegrationSetup['workspaceMode'] {
  const rawMode = process.env.AMBASSADORS_AUTH_MODE;
  const mode = rawMode?.trim().toLowerCase();
  if (mode === 'supabase') return hostedPilotEnabled() ? 'hosted' : 'unavailable';
  if (rawMode === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true') return 'local_demo';
  return 'unavailable';
}

function zapierState(flag: string, mode: IntegrationSetup['workspaceMode']): ZapierSetupState {
  if (process.env[flag] !== 'true') return 'disabled';
  if (mode === 'hosted' || process.env.AMBASSADORS_AUTH_MODE?.trim().toLowerCase() === 'supabase') return 'hosted_unavailable';
  const localReady = mode === 'local_demo' && isDbConfigured() && isMockZapierDatabaseConfigured()
    && isZapierAppOriginConfigured() && isZapierTokenConfigured();
  return localReady ? 'server_configured' : 'local_constraints_incomplete';
}

export function getIntegrationSetup(principal: Principal): IntegrationSetup {
  assertStaff(principal);
  const mode = workspaceMode();
  const manager = principal.role === 'manager';
  return {
    asOf: new Date().toISOString(),
    workspaceMode: mode,
    zapier: {
      transport: 'local_only',
      providerConnection: 'not_checked',
      capabilities: capabilities.map(capability => ({
        id: capability.id,
        state: zapierState(capability.flag, mode),
        ...(manager ? { endpointTemplate: capability.endpointTemplate } : {}),
      })),
    },
    sms: {
      state: getSmsConfigurationState(),
      purpose: 'demo_notification',
      providerCapability: 'not_checked',
      senderRegistration: 'not_checked',
      deliveryEvidence: 'not_checked',
    },
  };
}
