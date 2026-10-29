import type { FulfillmentApproval } from '../../contracts';

const reasons: Record<NonNullable<FulfillmentApproval['blockedReason']>, string> = {
  ACTIVE_APPROVAL: 'Your current approval is still active.', CASE_NOT_PENDING: 'This request is no longer waiting for fulfillment.',
  SCOPE_MISMATCH: 'This request needs a team review before it can be approved.', CUSTOMER_DISABLED: 'Customer approval is not available for this profile.',
  PRICE_CHANGED: 'The item price changed. Our team needs to review the request.', OVER_BUDGET: 'This request is above the customer budget.',
  POLICY_LIMIT: 'This request needs a team review under the fulfillment policy.', STOCK_UNAVAILABLE: 'Store stock is no longer available for this request.',
};
export function fulfillmentBlockedReason(reason: FulfillmentApproval['blockedReason']) { return reason ? reasons[reason] ?? 'This request cannot be approved right now.' : ''; }
