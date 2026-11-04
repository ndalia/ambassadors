import type {
  CustomerSmsConsentReceipt,
  CustomerSmsPreferences,
  CustomerSmsRevocationReceipt,
  GrantCustomerSmsConsentInput,
  RevokeCustomerSmsConsentInput,
} from '../../contracts/portal-sms';
import type { Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { getSmsConfigurationState, getSmsDeliveryScope } from './runtime';
import { createSmsCustomerControls } from './repository';

function repository(principal: Principal) {
  const value = createSmsCustomerControls({ enabled: true, now: Date.now, rpc, principal, deliveryScope: getSmsDeliveryScope() });
  if (!value) throw new AppError('NOT_CONFIGURED', 'Customer SMS controls are unavailable.');
  return value;
}

function requireMutationConfiguration(): void {
  if (getSmsConfigurationState() !== 'server_configured') {
    throw new AppError('NOT_CONFIGURED', 'Customer SMS controls are not configured.');
  }
}

export async function getCustomerSmsPreferences(principal: Principal): Promise<CustomerSmsPreferences> {
  const status = await repository(principal).getPreferences();
  const configuration = getSmsConfigurationState();
  return { ...status, configuration, canGrant: status.canGrant && configuration === 'server_configured' };
}

export async function grantCustomerSmsConsent(principal: Principal, input: GrantCustomerSmsConsentInput): Promise<CustomerSmsConsentReceipt> {
  requireMutationConfiguration();
  return repository(principal).grantConsent(input);
}

export async function revokeCustomerSmsConsent(principal: Principal, input: RevokeCustomerSmsConsentInput): Promise<CustomerSmsRevocationReceipt> {
  return repository(principal).revokeConsent(input);
}

export async function getCustomerSmsReceipt(principal: Principal, id: string) {
  return repository(principal).getReceipt(id);
}
