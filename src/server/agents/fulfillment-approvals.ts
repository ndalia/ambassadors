import { z } from 'zod';
import type { FulfillmentApproval, FulfillmentApprovalList, FulfillmentApprovalReceipt } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';

const cents = z.number().int().nonnegative().safe();
const timestamp = z.string().datetime({ offset: true });
const approval = z.object({
  caseId: z.uuid(), orderId: z.uuid(), customerId: id,
  product: z.object({ id, name: z.string().min(1).max(300), color: z.string().min(1).max(120) }),
  quantity: z.number().int().positive().max(100), unitPriceCents: cents, totalCents: cents, location: z.literal('SF-STORE'),
  consentReference: z.uuid().nullable(), expiresAt: timestamp.nullable(), approvalStatus: z.enum(['active', 'expired', 'missing']),
  canApprove: z.boolean(), blockedReason: z.enum(['ACTIVE_APPROVAL', 'CASE_NOT_PENDING', 'SCOPE_MISMATCH', 'CUSTOMER_DISABLED', 'PRICE_CHANGED', 'OVER_BUDGET', 'POLICY_LIMIT', 'STOCK_UNAVAILABLE']).nullable(),
});
const approvalList = z.object({ customerId: id, cases: z.array(approval) });
const receipt = z.object({ id: z.uuid(), caseId: z.uuid(), orderId: z.uuid(), customerId: id, totalCents: cents, expiresAt: timestamp, simulated: z.literal(true) });
export const fulfillmentApprovalInput = z.object({ customerId: id, expectedConsentReference: z.uuid(), approved: z.literal(true), idempotencyKey }).strict();

function access(principal: Principal, expectedCustomerId?: string): void {
  if (!principal || principal.orgId !== ORG_ID || (expectedCustomerId === undefined
    ? !['operator', 'manager'].includes(principal.role)
    : principal.role !== 'customer' || principal.customerId !== expectedCustomerId || principal.actorId !== expectedCustomerId)) {
    throw new AppError('UNAUTHORIZED', 'The fulfillment approval is outside this session.');
  }
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Fulfillment approvals require the configured local database.');
  }
}
function verified<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The persisted fulfillment approval could not be verified.');
  return result.data;
}
export async function listFulfillmentApprovals(principal: Principal, expectedCustomerId: string): Promise<FulfillmentApprovalList> {
  access(principal, id.parse(expectedCustomerId));
  const result = verified(approvalList, await rpc('ambassadors_local_fulfillment_approvals', { p_org: ORG_ID, p_actor: principal.actorId }));
  if (result.customerId !== expectedCustomerId || result.cases.some(item => item.customerId !== expectedCustomerId)) throw new AppError('UNAUTHORIZED', 'The fulfillment approvals are outside this storefront.');
  return result;
}
export async function getFulfillmentApproval(principal: Principal, caseId: string): Promise<FulfillmentApproval> {
  access(principal);
  const expectedCase = z.uuid().parse(caseId);
  const result = verified(approval, await rpc('ambassadors_local_fulfillment_approval_get', { p_org: ORG_ID, p_actor: principal.actorId, p_case: expectedCase }));
  if (result.caseId !== expectedCase) throw new AppError('INTERNAL_ERROR', 'The fulfillment approval does not match the requested case.');
  return result;
}
export async function reapproveFulfillment(principal: Principal, caseId: string, input: z.infer<typeof fulfillmentApprovalInput>): Promise<FulfillmentApprovalReceipt> {
  access(principal, input.customerId);
  const parsed = fulfillmentApprovalInput.parse(input);
  const expectedCase = z.uuid().parse(caseId);
  const result = verified(receipt, await rpc('ambassadors_local_fulfillment_reapprove', { p_org: ORG_ID, p_actor: principal.actorId,
    p_case: expectedCase, p_expected_consent: parsed.expectedConsentReference, p_key: parsed.idempotencyKey }));
  if (result.customerId !== parsed.customerId || result.caseId !== expectedCase) throw new AppError('UNAUTHORIZED', 'The fulfillment approval receipt is outside this storefront.');
  return result;
}
