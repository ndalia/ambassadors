import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { beautyPreferencePatch } from '../beauty-validation';
import type { ZapierCustomerRevision, ZapierCustomerSource, ZapierCustomerUpdateReceipt } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';

const preference = z.string().trim().min(1).max(40).transform(value => value.toLowerCase());
const patch = z.object({ beauty: beautyPreferencePatch.optional(), preferredStyles: z.array(preference).max(12).optional(), preferredColors: z.array(preference).max(12).optional(),
  size: z.string().trim().min(1).max(12).optional(), budgetCents: z.number().int().min(0).max(1_000_000).optional() }).strict()
  .refine(value => Object.keys(value).length > 0, 'At least one preference is required.');
export const zapierCustomerUpdateInput = z.object({ eventId: z.string().min(8).max(160).refine(value => value === value.trim()),
  customerId: z.string().min(1).max(120), occurredAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()),
  expectedRevision: z.number().int().min(0).max(2_147_483_647), patch }).strict();
const updateEndpoint = '/api/integrations/zapier/customer-updates';
function local(): boolean { return process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'; }
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
function validToken(): string | undefined {
  const token = process.env.AMBASSADORS_ZAPIER_TOKEN;
  return token && token.length >= 32 && token.trim() === token ? token : undefined;
}

/** Pure configuration predicates for staff setup status. They never compare a credential or touch the database. */
export function isZapierTokenConfigured(): boolean {
  return Boolean(validToken());
}

export function isZapierAppOriginConfigured(): boolean {
  const rawOrigin = process.env.AMBASSADORS_APP_ORIGIN ?? '';
  let expected: URL;
  try { expected = new URL(rawOrigin); } catch { return false; }
  return expected.origin === rawOrigin && expected.protocol === 'http:' && loopbackHosts.has(expected.hostname) && !expected.username && !expected.password
    && expected.pathname === '/' && !expected.search && !expected.hash;
}

export function isMockZapierDatabaseConfigured(): boolean {
  try { assertMockZapierDatabase(); return true; } catch { return false; }
}

export function assertMockZapierDatabase(): void {
  const configured = process.env.SUPABASE_URL;
  let url: URL;
  try { url = new URL(configured ?? ''); } catch { throw new AppError('NOT_CONFIGURED', 'The mock integration requires a loopback Supabase URL.'); }
  if (url.protocol !== 'http:' || !loopbackHosts.has(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new AppError('NOT_CONFIGURED', 'The mock integration requires a loopback Supabase URL.');
  }
}
export function assertZapierRequest(request: Request, capability: 'customer_updates' | 'order_events' | 'catalog_updates' | 'stock_adjustments' | 'shipment_delays' = 'customer_updates'): void {
  const url = new URL(request.url);
  const host = request.headers.get('host') || url.host;
  const expectedOrigin = process.env.AMBASSADORS_APP_ORIGIN;
  let expected: URL;
  try { expected = new URL(expectedOrigin ?? ''); } catch { throw new AppError('UNAUTHORIZED', 'The local integration origin is required.'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (!local() || expected.protocol !== 'http:' || !loopback.includes(expected.hostname) || expected.username || expected.password
    || expected.pathname !== '/' || expected.search || expected.hash || !loopback.includes(url.hostname)
    || `${url.protocol}//${host}` !== expectedOrigin || request.headers.has('origin') || request.headers.has('sec-fetch-site')
    || (forwardedHost !== null && forwardedHost !== host)
    || (forwardedFor !== null && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(forwardedFor))) {
    throw new AppError('UNAUTHORIZED', 'This integration requires an authenticated local server request.');
  }
  const token = validToken();
  const enabled = capability === 'customer_updates' ? process.env.AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED
    : capability === 'order_events' ? process.env.AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED
    : capability === 'shipment_delays' ? process.env.AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED
    : capability === 'catalog_updates' ? process.env.AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED : process.env.AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED;
  if (enabled !== 'true' || !token || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'The Zapier integration is not configured.');
  }
  const authorization = request.headers.get('authorization');
  const supplied = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!supplied || Buffer.byteLength(supplied) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
    throw new AppError('UNAUTHORIZED', 'The integration credential is required.');
  }
}
function receipt(result: ZapierCustomerUpdateReceipt): ZapierCustomerUpdateReceipt {
  return { id: result.id, eventId: result.eventId, customerId: result.customerId, status: result.status, reason: result.reason,
    expectedRevision: result.expectedRevision, revision: result.revision, appliedFields: result.appliedFields,
    occurredAt: result.occurredAt, receivedAt: result.receivedAt, appliedAt: result.appliedAt };
}
export async function getZapierCustomerRevision(customerId: string): Promise<ZapierCustomerRevision> {
  const result = await rpc<ZapierCustomerRevision>('ambassadors_local_zapier_customer_revision', { p_org: ORG_ID, p_customer: customerId });
  return { customerId: result.customerId, revision: result.revision };
}
export async function applyZapierCustomerUpdate(input: z.infer<typeof zapierCustomerUpdateInput>): Promise<ZapierCustomerUpdateReceipt> {
  return receipt(await rpc<ZapierCustomerUpdateReceipt>('ambassadors_local_zapier_customer_update', { p_org: ORG_ID, p_event_id: input.eventId,
    p_customer: input.customerId, p_occurred_at: input.occurredAt, p_expected_revision: input.expectedRevision, p_patch: input.patch }));
}
export async function getZapierCustomerSource(principal: Principal, customerId: string): Promise<ZapierCustomerSource> {
  if (!local() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The local customer integration source is unavailable.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required.');
  const result = await rpc<Pick<ZapierCustomerSource, 'customerId' | 'revision' | 'receipts'>>('ambassadors_local_zapier_customer_source', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customerId });
  return { customerId: result.customerId, revision: result.revision, receipts: result.receipts.map(receipt),
    enabled: process.env.AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED === 'true', configured: Boolean(validToken()), endpoint: updateEndpoint,
    revisionEndpoint: `/api/integrations/zapier/customers/${encodeURIComponent(customerId)}/revision` };
}
