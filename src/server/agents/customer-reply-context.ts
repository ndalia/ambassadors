import { z } from 'zod';
import type { CustomerReplyContextReceipt, CustomerReplyContextWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';
import { customerContextInput } from './customer-context';
import { customerRepliesEnabled } from './customer-replies';

const fields = ['preferredStyles', 'preferredColors', 'size', 'budgetCents', 'notes'] as const;
const inputPatch = customerContextInput.pick({ preferredStyles: true, preferredColors: true, size: true, budgetCents: true, notes: true }).partial().strict();
const version = z.number().int().nonnegative().max(2_147_483_647);
export const customerReplyContextInput = z.object({ expectedReplyVersion: version.min(1), expectedContextRevision: version,
  patch: inputPatch.refine(value => Object.keys(value).length > 0), idempotencyKey }).strict();
const values = z.object({ preferredStyles: z.array(z.string().min(1).max(40)).max(12), preferredColors: z.array(z.string().min(1).max(40)).max(12),
  size: z.string().min(1).max(12), budgetCents: z.number().int().min(0).max(1_000_000), notes: z.string() });
const receiptSchema = z.object({ id: z.uuid(), replyId: z.uuid(), replyVersion: version.min(1), customerId: id,
  previousContextRevision: version, contextRevision: version, appliedFields: z.array(z.enum(fields)).min(1).max(5),
  previousValues: values.partial().strict(), patch: values.extend({ notes: z.string().max(2000) }).partial().strict(),
  appliedBy: z.literal('operator_demo'), appliedAt: z.string().datetime({ offset: true }) });
const workspaceSchema = z.object({ replyId: z.uuid(), replyVersion: version.min(1), customerId: id,
  current: values.extend({ revision: version }), receipt: receiptSchema.nullable(), canApply: z.boolean(),
  blockedReason: z.enum(['OPERATOR_REQUIRED', 'ALREADY_APPLIED', 'CONSENT_WITHDRAWN', 'CONTACT_CHANGED', 'FEATURE_DISABLED']).nullable() });

function access(principal: Principal, mutation = false): void {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Reply-linked context requires the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role) || (mutation && principal.role !== 'operator')) throw new AppError('UNAUTHORIZED', 'An operator must apply reply-linked context.');
}
function verified<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The reply-linked context could not be verified.');
  return result.data;
}
function verifyReceipt(receipt: CustomerReplyContextReceipt): CustomerReplyContextReceipt {
  const keys = [...receipt.appliedFields].sort();
  if (new Set(keys).size !== keys.length || receipt.contextRevision !== receipt.previousContextRevision + 1
    || JSON.stringify(Object.keys(receipt.patch).sort()) !== JSON.stringify(keys)
    || JSON.stringify(Object.keys(receipt.previousValues).sort()) !== JSON.stringify(keys)
    || keys.some(field => JSON.stringify(receipt.patch[field]) === JSON.stringify(receipt.previousValues[field]))) {
    throw new AppError('INTERNAL_ERROR', 'The context application receipt could not be verified.');
  }
  return receipt;
}

export async function getCustomerReplyContext(principal: Principal, replyId: string): Promise<CustomerReplyContextWorkspace> {
  access(principal);
  const sourceId = z.uuid().parse(replyId);
  const result = verified(workspaceSchema, await rpc('ambassadors_local_reply_context_get', { p_org: ORG_ID, p_actor: principal.actorId, p_reply: sourceId }));
  if (result.replyId !== sourceId || result.canApply !== (result.blockedReason === null)) throw new AppError('INTERNAL_ERROR', 'The reply-linked context could not be verified.');
  if (result.receipt) {
    verifyReceipt(result.receipt);
    if (result.receipt.replyId !== result.replyId || result.receipt.customerId !== result.customerId || result.receipt.replyVersion > result.replyVersion
      || result.receipt.contextRevision > result.current.revision || result.canApply) throw new AppError('INTERNAL_ERROR', 'The reply-linked context could not be verified.');
  }
  if (principal.role !== 'operator') return { ...result, canApply: false, blockedReason: 'OPERATOR_REQUIRED' };
  if (result.canApply && !customerRepliesEnabled()) return { ...result, canApply: false, blockedReason: 'FEATURE_DISABLED' };
  return result;
}

export async function applyCustomerReplyContext(principal: Principal, replyId: string, raw: unknown): Promise<CustomerReplyContextReceipt> {
  access(principal, true);
  const sourceId = z.uuid().parse(replyId);
  const input = customerReplyContextInput.parse(raw);
  const result = verifyReceipt(verified(receiptSchema, await rpc('ambassadors_local_reply_context_apply', { p_org: ORG_ID, p_actor: principal.actorId,
    p_reply: sourceId, p_expected_reply_version: input.expectedReplyVersion, p_expected_context_revision: input.expectedContextRevision,
    p_patch: input.patch, p_key: input.idempotencyKey, p_enabled: customerRepliesEnabled() })));
  if (result.replyId !== sourceId || result.replyVersion !== input.expectedReplyVersion || result.previousContextRevision !== input.expectedContextRevision
    || result.appliedBy !== principal.actorId || result.appliedFields.some(field => !(field in input.patch) || JSON.stringify(result.patch[field]) !== JSON.stringify(input.patch[field]))) {
    throw new AppError('INTERNAL_ERROR', 'The context application receipt could not be verified.');
  }
  return result;
}
