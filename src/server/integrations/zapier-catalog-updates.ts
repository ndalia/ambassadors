import { hostedPilotEnabled, operationalRuntimeEnabled } from '../runtime';
import { z } from 'zod';
import { beautyProductPatch } from '../beauty-validation';
import type { ZapierCatalogRevision, ZapierCatalogSource, ZapierCatalogUpdateReceipt } from '../../contracts';
import type { Principal } from '../auth';
import { ORG_ID, isDbConfigured, rpc } from '../db';
import { AppError } from '../errors';
import { encodeCatalogSourceCursor, type ParsedCatalogSourcePage } from '../source-pages';
import { id } from '../validation';
const tag = z.string().trim().min(1).max(40).transform(value => value.toLowerCase());
const patch = z.object({ beauty: beautyProductPatch.optional(), priceCents: z.number().int().min(1).max(1_000_000).optional(), isSale: z.boolean().optional(),
  tags: z.array(tag).max(12).transform(values => [...new Set(values)].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))).optional() }).strict().refine(value => Object.keys(value).length > 0);
export const zapierCatalogUpdateInput = z.object({ eventId: z.string().min(8).max(160).refine(value => value === value.trim()), productId: id,
  occurredAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()), expectedRevision: z.number().int().min(0).max(2_147_483_647), patch }).strict();
const timestamp = z.string().datetime({ offset: true });
const revision = z.object({ productId: id, revision: z.number().int().nonnegative().max(2_147_483_647) });
const receipt = z.object({ id: z.uuid(), eventId: z.string().min(8).max(160), productId: id, status: z.enum(['applied', 'ignored_stale', 'conflict']),
  reason: z.enum(['SOURCE_EVENT_NOT_NEWER', 'REVISION_MISMATCH', 'EVENT_TIME_IN_FUTURE', 'CATALOG_DRIFT']).nullable(), expectedRevision: z.number().int().nonnegative().max(2_147_483_647),
  revision: z.number().int().nonnegative().max(2_147_483_647), appliedFields: z.array(z.enum(['priceCents', 'isSale', 'tags', 'beauty'])).max(4), occurredAt: timestamp, receivedAt: timestamp, appliedAt: timestamp.nullable() });
const product = z.object({ id, name: z.string().min(1).max(300), category: z.string().min(1).max(160), color: z.string().min(1).max(160), tags: z.array(z.string()).max(100),
  priceCents: z.number().int().positive().safe(), isSale: z.boolean(), imageHint: z.string().max(500), beauty: beautyProductPatch.extend({ launch: z.object({ campaignId: id, earlyAccessAt: timestamp, publicReleaseAt: timestamp }).optional() }).optional() });
const source = z.object({ products: z.array(z.object({ product, revision: revision.shape.revision, lastSourceAt: timestamp.nullable() })).max(200), total: z.number().int().nonnegative().safe(), limit: z.literal(200), receipts: z.array(receipt).max(20) });
const sourcePageProduct = z.object({ product, revision: revision.shape.revision, lastSourceAt: timestamp.nullable() });
const sourcePage = z.object({
  products: z.array(sourcePageProduct).max(50),
  total: z.number().int().nonnegative().safe(),
  limit: z.number().int().min(1).max(50),
  nextCursor: z.object({ name: z.string().min(1).max(300), id }).strict().nullable(),
  receipts: z.array(receipt).max(20),
});
function verify<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The catalog source could not be verified.'); return parsed.data; }
function verifyReceipt(value: z.infer<typeof receipt>): ZapierCatalogUpdateReceipt {
  if (new Set(value.appliedFields).size !== value.appliedFields.length || (value.status === 'applied'
    ? value.reason !== null || value.appliedAt === null || value.revision !== value.expectedRevision + 1
    : value.reason === null || value.appliedAt !== null || value.appliedFields.length !== 0
      || (value.status === 'ignored_stale' ? value.reason !== 'SOURCE_EVENT_NOT_NEWER' : value.reason === 'SOURCE_EVENT_NOT_NEWER'))) throw new AppError('INTERNAL_ERROR', 'The catalog receipt could not be verified.');
  return value;
}
export async function applyZapierCatalogUpdate(input: z.infer<typeof zapierCatalogUpdateInput>): Promise<ZapierCatalogUpdateReceipt> {
  const result = verifyReceipt(verify(receipt, await rpc('ambassadors_local_zapier_catalog_update', { p_org: ORG_ID, p_event_id: input.eventId, p_product: input.productId,
    p_occurred_at: input.occurredAt, p_expected_revision: input.expectedRevision, p_patch: input.patch })));
  if (result.eventId !== input.eventId || result.productId !== input.productId || result.expectedRevision !== input.expectedRevision || Date.parse(result.occurredAt) !== Date.parse(input.occurredAt) || result.appliedFields.some(field => !(field in input.patch))) throw new AppError('INTERNAL_ERROR', 'The catalog receipt could not be verified.');
  return result;
}
export async function getZapierCatalogRevision(productId: string): Promise<ZapierCatalogRevision> {
  const productIdValidated = id.parse(productId);
  const result = verify(revision, await rpc('ambassadors_local_zapier_catalog_revision', { p_org: ORG_ID, p_product: productIdValidated }));
  if (result.productId !== productIdValidated) throw new AppError('INTERNAL_ERROR', 'The catalog revision could not be verified.');
  return result;
}
export async function getZapierCatalogSource(principal: Principal): Promise<ZapierCatalogSource> {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The catalog source requires the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  const result = verify(source, await rpc('ambassadors_local_zapier_catalog_source', { p_org: ORG_ID, p_actor: principal.actorId }));
  if (result.products.length > result.total || new Set(result.products.map(row => row.product.id)).size !== result.products.length) throw new AppError('INTERNAL_ERROR', 'The catalog source could not be verified.');
  result.receipts.forEach(verifyReceipt);
  const hosted = hostedPilotEnabled();
  const token = hosted ? undefined : process.env.AMBASSADORS_ZAPIER_TOKEN;
  return { ...result, enabled: !hosted && process.env.AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED === 'true', configured: Boolean(token && token.length >= 32 && token.trim() === token),
    endpoint: '/api/integrations/zapier/catalog-updates', revisionEndpointTemplate: '/api/integrations/zapier/catalog/{productId}/revision' };
}

export async function getZapierCatalogSourcePage(principal: Principal, page: ParsedCatalogSourcePage) {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The catalog source requires the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  const result = verifyPage(await rpc<unknown>('ambassadors_local_zapier_catalog_source_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_q: page.q || null,
    p_after_name: page.after?.name ?? null,
    p_after_id: page.after?.id ?? null,
    p_limit: page.limit,
  }));
  if (result.limit !== page.limit || result.products.length > page.limit || result.products.length > result.total
    || new Set(result.products.map(row => row.product.id)).size !== result.products.length
    || (result.nextCursor !== null && (result.products.length !== page.limit
      || result.nextCursor.name !== result.products[result.products.length - 1]?.product.name
      || result.nextCursor.id !== result.products[result.products.length - 1]?.product.id))) {
    throw new AppError('INTERNAL_ERROR', 'The catalog source page could not be verified.');
  }
  result.receipts.forEach(verifyReceipt);
  const hosted = hostedPilotEnabled();
  const token = hosted ? undefined : process.env.AMBASSADORS_ZAPIER_TOKEN;
  return {
    products: result.products,
    total: result.total,
    limit: result.limit,
    nextCursor: result.nextCursor ? encodeCatalogSourceCursor(page.scope, result.nextCursor) : null,
    receipts: result.receipts,
    enabled: !hosted && process.env.AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED === 'true',
    configured: Boolean(token && token.length >= 32 && token.trim() === token),
    endpoint: '/api/integrations/zapier/catalog-updates',
    revisionEndpointTemplate: '/api/integrations/zapier/catalog/{productId}/revision',
  };
}

function verifyPage(value: unknown): z.infer<typeof sourcePage> {
  const parsed = sourcePage.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The catalog source page could not be verified.');
  return parsed.data;
}
