import { operationalRuntimeEnabled, hostedPilotEnabled } from '../runtime';
import { z } from 'zod';
import { beautyPreferencePatch } from '../beauty-validation';
import type { CustomerRecommendationPreview } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, rpc } from '../db';
import { AppError } from '../errors';
import { handle } from '../http';
import { id } from '../validation';
import { assertLocalOutreachRequest } from '../notifications/local-outreach-http';
import { getCustomerContext, getFreshRecommendationInputs } from './customer-context';
import { effectiveRecommendationPreferences, rankPurchaseRecommendations } from './recommendation-personalization';

const revision = z.number().int().nonnegative().safe();
const preference = z.string().min(1).max(40);
const snapshotSchema = z.object({
  customer: z.object({ id, name: z.string(), segment: z.enum(['high_value', 'new', 'loyal']),
    preferredStyles: z.array(preference).max(12), preferredColors: z.array(preference).max(12),
    beauty: beautyPreferencePatch.extend({ vipEarlyAccess: z.boolean(), source: z.string(), updatedAt: z.string().datetime({ offset: true }) }).optional(),
    size: z.string(), budgetCents: z.number().int().nonnegative(), consented: z.literal(true), lastPurchased: z.string().optional() }).strict(),
  profileRevision: revision, brainRevision: revision.nullable(),
  memories: z.array(z.object({ key: z.enum(['preferred_styles', 'preferred_colors']), value: z.array(preference).max(8) }).strict()).max(2),
  purchaseHistory: z.array(z.object({ orderId: id, productId: id, productName: z.string(), totalCents: z.number().int().nonnegative(),
    purchasedAt: z.string().datetime({ offset: true }) }).strict()).max(5),
}).strict();

export async function getCustomerRecommendationPreview(principal: Principal, customerId: string): Promise<CustomerRecommendationPreview> {
  if (!principal || principal.orgId !== 'northline' || principal.role !== 'operator' || principal.actorId !== 'operator_demo') {
    throw new AppError('UNAUTHORIZED', 'An Operator session is required for this preview.');
  }
  if (!operationalRuntimeEnabled() || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Recommendation preview requires the configured local demo.');
  }
  const customer = id.parse(customerId);
  if (hostedPilotEnabled()) {
    const context = await getCustomerContext(principal, customer);
    if (!context.customer.consented) throw new AppError('CONSENT_REQUIRED', 'Recommendation permission is required.');
    return { customerId: customer, checkedAt: new Date().toISOString(), profileRevision: context.revision, brainRevision: null,
      feedbackRevision: context.feedbackRevision ?? 0, preferences: {
        styles: { values: context.customer.preferredStyles, source: 'profile' },
        colors: { values: context.customer.preferredColors, source: 'profile' },
      }, recommendations: context.recommendations };
  }
  const parsed = snapshotSchema.safeParse(await rpc('ambassadors_local_recommendation_preview_get', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: customer,
  }));
  if (!parsed.success || parsed.data.customer.id !== customer
    || new Set(parsed.data.memories.map(memory => memory.key)).size !== parsed.data.memories.length
    || (parsed.data.brainRevision === null && parsed.data.memories.length > 0)) {
    throw new AppError('INTERNAL_ERROR', 'The effective recommendation inputs could not be verified.');
  }
  const saved = parsed.data;
  const effective = effectiveRecommendationPreferences(saved.customer, saved.memories);
  const inputs = await getFreshRecommendationInputs(principal, customer, saved.purchaseHistory);
  const ranked = rankPurchaseRecommendations(effective.customer, inputs.history, inputs.inventory, inputs.feedback);
  return { customerId: customer, checkedAt: new Date().toISOString(), profileRevision: saved.profileRevision,
    brainRevision: saved.brainRevision, feedbackRevision: inputs.feedbackRevision,
    preferences: effective.preferences, recommendations: ranked.entries };
}

export function recommendationPreviewRequest(request: Request, customerId: Promise<string>) {
  return handle(request, async principal => {
    if (!operationalRuntimeEnabled() || !isDbConfigured()) {
      throw new AppError('NOT_CONFIGURED', 'Recommendation preview is supported only in the local demo.');
    }
    if (!hostedPilotEnabled()) assertLocalOutreachRequest(request);
    const url = new URL(request.url);
    const expected = process.env.AMBASSADORS_APP_ORIGIN;
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if ((origin !== null && origin !== expected) || (site !== null && site !== 'same-origin')) {
      throw new AppError('UNAUTHORIZED', 'Recommendation preview requires the configured local app origin.');
    }
    if (url.searchParams.size) throw new AppError('INVALID_INPUT', 'Recommendation preview does not accept query parameters.');
    return getCustomerRecommendationPreview(principal, await customerId);
  }, { role: 'operator' });
}
