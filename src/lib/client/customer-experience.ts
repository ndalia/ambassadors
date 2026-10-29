import type { CustomerExperience, CustomerExperienceReason } from '../../contracts';
import { ApiError, enqueueCustomerExperience } from '../api-client';

export async function startCustomerExperience(customerId: string, idempotencyKey: string, expectedActorId: 'operator_demo' | 'manager_demo'): Promise<CustomerExperience> {
  const command = (await enqueueCustomerExperience({ customerId, idempotencyKey, expectedActorId })).data;
  if (command.customerId !== customerId) throw new ApiError('INVALID_RESPONSE', 'The saved experience does not match this customer.');
  return command;
}

export function customerExperienceBlocksNew(command: CustomerExperience): boolean {
  return command.state === 'queued' || command.state === 'running'
    || command.state === 'needs_attention' && command.effectiveOutcome === null
    || command.state === 'accepted' && command.effectiveOutcome !== 'accepted';
}

const reasons: Record<CustomerExperienceReason, string> = {
  CONSENT_REQUIRED: 'Customer permission is required.', PROMOTIONS_DISABLED: 'The customer does not allow promotional messages.',
  CONTACT_UNAVAILABLE: 'Connect a verified Telegram chat for this customer.', CONTACT_CHANGED: 'The connected chat changed after this experience was requested.',
  STALE_RECOMMENDATION: 'The customer context or catalog changed after this experience was requested.', TRANSPORT_DISABLED: 'Telegram sending is disabled.',
  REQUEST_EXPIRED: 'The original sending window expired.', PROVIDER_OUTCOME_UNKNOWN: 'The provider outcome is not yet confirmed.',
  REASONING_FAILED: 'Personalized reasoning did not complete.', DELIVERY_FAILED: 'The full card set was not accepted.',
  NO_RECOMMENDATIONS: 'No eligible recommendations were available.', INTERNAL_ERROR: 'Processing needs investigation.',
};
export function customerExperienceCopy(command: CustomerExperience): { label: string; detail: string } {
  if (command.effectiveOutcome === 'accepted') return { label: 'Accepted by Telegram', detail: 'The introduction and complete product-card set were accepted. Delivery and reading are not confirmed.' };
  if (command.effectiveOutcome === 'failed') return { label: 'Experience failed', detail: command.reasonCode ? reasons[command.reasonCode] : 'The saved evidence confirms this attempt failed.' };
  if (command.state === 'queued') return { label: 'Experience queued', detail: 'The request is saved. Processing continues when you leave this page.' };
  if (command.state === 'running') return { label: command.step === 'reasoning' ? 'Preparing personalized reasoning' : command.step === 'delivery' ? 'Submitting the card set to Telegram' : 'Preparing the customer experience', detail: 'The saved workflow continues independently of this browser tab.' };
  if (customerExperienceBlocksNew(command)) return { label: 'Outcome needs investigation', detail: 'The complete outcome is unconfirmed. A new experience is blocked while the saved evidence is reconciled.' };
  if (command.state === 'failed') return { label: 'Experience failed', detail: command.reasonCode ? reasons[command.reasonCode] : 'Preparation stopped before the experience completed.' };
  return { label: command.state === 'cancelled' ? 'Experience cancelled' : 'Experience skipped', detail: command.reasonCode ? reasons[command.reasonCode] : 'This request did not complete a card set.' };
}
