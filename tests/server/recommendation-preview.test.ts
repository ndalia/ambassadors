import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, CustomerContextView, Product } from '../../src/contracts';
import type { Principal } from '../../src/server/auth';
import type { ProductStock } from '../../src/server/repositories/reads';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn(), customer: vi.fn(), inventory: vi.fn(), hosted: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc, isDbConfigured: mocks.configured }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer, getCatalogWithStock: mocks.inventory }));
vi.mock('../../src/server/hosted-auth', () => ({ resolveHostedPrincipal: mocks.hosted, getHostedAppOrigin: () => 'https://hosted.invalid' }));

import { getCustomerRecommendationPreview } from '../../src/server/agents/recommendation-preview';
import { advanceTask, getTask } from '../../src/server/agents/customer-agent';
import { getCustomerContext } from '../../src/server/agents/customer-context';
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { GET } from '../../src/app/api/v1/customers/[id]/recommendation-preview/route';

const origin = 'http://127.0.0.1:3000';
const taskId = '11111111-1111-4111-8111-111111111111';
const operator: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60000 };
const owner: Principal = { ...operator, actorId: 'maya', customerId: 'maya', role: 'customer' };
const profile: Customer = { id: 'maya', name: 'Maya', segment: 'new', preferredStyles: ['technical'], preferredColors: ['olive'],
  size: 'M', budgetCents: 9000, consented: true };
type Memory = { key: 'preferred_styles' | 'preferred_colors'; value: string[] };
const confirmed: Memory[] = [{ key: 'preferred_styles', value: ['classic'] }, { key: 'preferred_colors', value: ['navy'] }];
const item = (id: string, tags: string[] = ['classic'], color = 'navy', extra: Partial<Product> = {}): ProductStock => ({
  product: { id, name: `${id} layer`, category: 'Outerwear', tags, color, priceCents: 5000, isSale: false, imageHint: '', ...extra }, onlineQty: 1, storeQty: 0,
});
let snapshot: { customer: Customer; profileRevision: number; brainRevision: number | null; memories: Memory[]; purchaseHistory: CustomerContextView['purchaseHistory'] };
let inventory: ProductStock[];
let feedback: { productId: string; productName: string; value: 'more_like_this' | 'not_for_me'; updatedAt: string }[];
let merchant: unknown[];
let historical: Record<string, unknown>;
function request(persona: string | null = 'operator_demo', search = '', headers: Record<string, string> = {}, urlOrigin = origin) {
  return new Request(`${urlOrigin}/api/v1/customers/maya/recommendation-preview${search}`, { headers: {
    ...(persona ? { cookie: issueSession(persona).cookie.split(';')[0] } : {}), ...headers,
  } });
}
const route = (req = request()) => GET(req, { params: Promise.resolve({ id: 'maya' }) });
const fresh = () => advanceTask(owner, taskId, { expectedVersion: 1, idempotencyKey: 'preview-parity-advance' });
async function parity() {
  const preview = await getCustomerRecommendationPreview(operator, 'maya');
  const task = await fresh();
  const proposals = task.checkpoint!.proposals!.proposals;
  expect(preview.recommendations.map(row => ({ productId: row.product.id, priceCents: row.product.priceCents, rationale: row.reason })))
    .toEqual(proposals);
  return preview;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_CONTEXT_LAYER_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'recommendation-preview-fixture-secret-at-least-32-characters');
  mocks.configured.mockReturnValue(true);
  snapshot = { customer: structuredClone(profile), profileRevision: 7, brainRevision: 12, memories: structuredClone(confirmed), purchaseHistory: [] };
  inventory = [item('A', ['technical'], 'olive'), item('B'), item('C'), item('D')]; feedback = []; merchant = [];
  historical = { id: taskId, state: 'running', brainRevision: 12, memoryConsentId: 'private-consent-id', stale: false,
    checkpoint: { step: 'profile_loaded', brainRevision: 12 } };
  mocks.customer.mockImplementation(async () => structuredClone(snapshot.customer));
  mocks.inventory.mockImplementation(async () => structuredClone(inventory));
  mocks.hosted.mockResolvedValue(operator);
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, any>) => {
    if (name === 'ambassadors_local_recommendation_preview_get') return structuredClone(snapshot);
    if (name === 'ambassadors_local_context_get') return { customer: structuredClone(snapshot.customer), revision: snapshot.profileRevision,
      notes: 'private context note', source: 'operator_demo', updatedAt: '2026-10-29T00:00:00Z', purchaseHistory: structuredClone(snapshot.purchaseHistory) };
    if (name === 'ambassadors_local_recommendation_feedback_get') return { customerId: 'maya', revision: 4, feedback: structuredClone(feedback) };
    if (name === 'ambassadors_local_merchant_order_history') return structuredClone(merchant);
    if (name === 'ambassadors_get_agent_task') return structuredClone(historical);
    if (name === 'ambassadors_get_customer_agent_brain') return { agent: { id: 'private-agent-id', brainRevision: snapshot.brainRevision },
      memoryConsentId: 'private-consent-id', memories: structuredClone(snapshot.memories) };
    if (name === 'ambassadors_advance_agent_task') return { ...historical, ...args.p_payload };
    throw new Error(`Unexpected RPC: ${name}`);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('effective recommendation preview and fresh task parity', () => {
  it('reproduces the profile/execution mismatch and previews the actual fresh task order', async () => {
    expect((await getCustomerContext(operator, 'maya')).recommendations.slice(0, 3).map(row => row.product.id)).toEqual(['A', 'B', 'C']);
    const before = structuredClone(snapshot);
    const preview = await parity();
    expect(preview.recommendations.slice(0, 3).map(row => row.product.id)).toEqual(['B', 'C', 'D']);
    expect(preview.recommendations.map(row => row.score)).toEqual([36, 36, 36, 17]);
    expect(preview).toMatchObject({ customerId: 'maya', profileRevision: 7, brainRevision: 12, feedbackRevision: 4,
      preferences: { styles: { values: ['classic'], source: 'customer_confirmed' }, colors: { values: ['navy'], source: 'customer_confirmed' } } });
    expect(snapshot).toEqual(before);
    expect(mocks.rpc.mock.calls.filter(call => call[0] === 'ambassadors_local_recommendation_preview_get')[0][1])
      .toEqual({ p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya' });
  });

  it.each([
    ['styles only', [{ key: 'preferred_styles', value: ['classic'] }], 'customer_confirmed', 'profile'],
    ['colors only', [{ key: 'preferred_colors', value: ['navy'] }], 'profile', 'customer_confirmed'],
    ['empty styles', [{ key: 'preferred_styles', value: [] }], 'customer_confirmed', 'profile'],
    ['empty colors', [{ key: 'preferred_colors', value: [] }], 'profile', 'customer_confirmed'],
    ['both empty', [{ key: 'preferred_styles', value: [] }, { key: 'preferred_colors', value: [] }], 'customer_confirmed', 'customer_confirmed'],
    ['missing memory', [], 'profile', 'profile'],
  ] as const)('matches execution with %s and independently attributes each field', async (_label, memories, styles, colors) => {
    snapshot.memories = memories.map(memory => ({ key: memory.key, value: [...memory.value] }));
    const preview = await parity();
    expect(preview.preferences.styles).toEqual({ values: memories.find(row => row.key === 'preferred_styles')?.value ?? profile.preferredStyles, source: styles });
    expect(preview.preferences.colors).toEqual({ values: memories.find(row => row.key === 'preferred_colors')?.value ?? profile.preferredColors, source: colors });
  });

  it('reports no existing agent without bootstrapping or loading its brain', async () => {
    snapshot.memories = []; snapshot.brainRevision = null;
    const preview = await getCustomerRecommendationPreview(operator, 'maya');
    expect(preview.brainRevision).toBeNull();
    expect(preview.preferences.styles.source).toBe('profile');
    expect(mocks.rpc.mock.calls.map(call => call[0])).toEqual([
      'ambassadors_local_recommendation_preview_get', 'ambassadors_local_recommendation_feedback_get', 'ambassadors_local_merchant_order_history',
    ]);
    expect(mocks.customer).not.toHaveBeenCalled();
  });

  it.each(['true', 'false'])('preserves history, feedback, budget and stock composition with context=%s', async enabled => {
    vi.stubEnv('AMBASSADORS_CONTEXT_LAYER_ENABLED', enabled);
    inventory.push(item('purchased', ['heritage'], 'black'), item('affinity', ['heritage'], 'black'), item('over', ['classic'], 'navy', { priceCents: 9001 }),
      { ...item('out'), onlineQty: 0, storeQty: 0 });
    snapshot.purchaseHistory = [{ orderId: 'checkout-history', productId: 'B', productName: 'B layer', totalCents: 5000, purchasedAt: '2026-10-28T00:00:00Z' }];
    merchant = [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', customerId: 'maya', externalOrderId: 'merchant-history', productId: 'purchased',
      productName: 'purchased layer', quantity: 1, paidTotalCents: 5000, currency: 'USD', source: 'merchant_reported', occurredAt: '2026-10-29T00:00:00Z', receivedAt: '2026-10-29T00:00:00Z' }];
    feedback = [{ productId: 'C', productName: 'C layer', value: 'not_for_me', updatedAt: '2026-10-29T00:00:00Z' },
      { productId: 'purchased', productName: 'purchased layer', value: 'more_like_this', updatedAt: '2026-10-29T00:00:00Z' }];
    const preview = await parity();
    const ids = preview.recommendations.map(row => row.product.id);
    expect(ids).not.toContain('C'); expect(ids).not.toContain('purchased'); expect(ids).not.toContain('over'); expect(ids).not.toContain('out');
    expect(ids.includes('B')).toBe(enabled === 'false');
    expect(preview.recommendations.find(row => row.product.id === 'affinity')).toMatchObject({ factors: { style: 7, feedback: 12 } });
    expect(preview.preferences.styles.values).toEqual(['classic']);
    expect(preview.recommendations.find(row => row.product.id === 'affinity')!.reason).toContain('recorded purchase history');
  });

  it('preserves an empty result and the ten-result limit', async () => {
    inventory = Array.from({ length: 12 }, (_, n) => item(`item-${String(n).padStart(2, '0')}`));
    expect((await parity()).recommendations).toHaveLength(10);
    feedback = inventory.map(row => ({ productId: row.product.id, productName: row.product.name, value: 'not_for_me', updatedAt: '2026-10-29T00:00:00Z' }));
    expect((await parity()).recommendations).toEqual([]);
  });

  it('caps task rationales at 500 code points while keeping full preview reasons', async () => {
    snapshot.memories = []; snapshot.customer.preferredStyles = Array.from({ length: 12 }, (_, n) => `${n}${'𐐀'.repeat(18)}`);
    inventory = [item('long', snapshot.customer.preferredStyles, 'olive')];
    inventory[0].product.name = '𐐀'.repeat(140);
    feedback = [{ productId: 'long', productName: inventory[0].product.name, value: 'more_like_this', updatedAt: '2026-10-29T00:00:00Z' }];
    const preview = await getCustomerRecommendationPreview(operator, 'maya');
    const task = await fresh();
    expect(Array.from(preview.recommendations[0].reason).length).toBeGreaterThan(500);
    const rationale = task.checkpoint!.proposals!.proposals[0].rationale;
    expect(Array.from(rationale)).toHaveLength(500); expect(rationale.endsWith('…')).toBe(true);
  });

  it('does not rewrite historical task proposals when preferences change', async () => {
    historical = { ...historical, state: 'input_required', checkpoint: { step: 'proposals_ready', proposals: { proposals: [{ productId: 'A', priceCents: 5000, rationale: 'Original historical rationale' }], requiresCustomerApproval: true, simulated: true } } };
    const before = await getTask(owner, taskId);
    await getCustomerRecommendationPreview(operator, 'maya');
    expect(await getTask(owner, taskId)).toEqual(before);
    expect(mocks.rpc.mock.calls.some(call => call[0] === 'ambassadors_advance_agent_task')).toBe(false);
  });

  it('loads proposal preferences after a deferred brain refresh observes a profile revision', async () => {
    snapshot.memories = [];
    const started = Promise.withResolvers<void>();
    const refreshed = Promise.withResolvers<void>();
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name, args) => {
      if (name === 'ambassadors_get_customer_agent_brain') {
        started.resolve();
        await refreshed.promise;
      }
      return original(name, args);
    });
    const pending = fresh();
    await started.promise;
    snapshot.customer.preferredStyles = ['classic']; snapshot.customer.preferredColors = ['navy'];
    snapshot.brainRevision = 13;
    refreshed.resolve();
    const result = await pending;
    expect(result.checkpoint).toMatchObject({ brainRevision: 13, proposals: {
      proposals: [expect.objectContaining({ productId: 'B' }), expect.objectContaining({ productId: 'C' }),
        expect.objectContaining({ productId: 'D' }), expect.objectContaining({ productId: 'A' })],
    } });
    expect(result.checkpoint!.proposals!.proposals[0].rationale).toContain('classic style');
  });
});

describe('recommendation preview HTTP boundary', () => {
  it.each([
    { ...operator, orgId: 'foreign' }, { ...operator, role: 'manager' },
    { ...operator, actorId: 'unknown_operator' }, owner,
  ])('denies invalid service principal $actorId/$role/$orgId before reads', async principal => {
    await expect(getCustomerRecommendationPreview(principal as Principal, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.inventory).not.toHaveBeenCalled();
  });

  it('returns only the frozen DTO and records completion after all observed reads', async () => {
    const before = Date.now();
    const response = await route(); const { data } = await response.json();
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(data).sort()).toEqual(['brainRevision', 'checkedAt', 'customerId', 'feedbackRevision', 'preferences', 'profileRevision', 'recommendations']);
    expect(Date.parse(data.checkedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(data.checkedAt)).toBeLessThanOrEqual(Date.now());
    expect(JSON.stringify(data)).not.toMatch(/private|consent|provenance|receipt|notes|contact|agentId|memoryId/i);
  });

  it.each([null, 'manager_demo', 'maya'])('denies persona %s before customer or persistence reads', async persona => {
    expect((await route(request(persona))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.customer).not.toHaveBeenCalled(); expect(mocks.inventory).not.toHaveBeenCalled();
  });

  it.each([
    ['different port', {}, 'http://127.0.0.1:3001'], ['different host', {}, 'http://localhost:3000'],
    ['forged host', { host: 'localhost:3000' }, origin], ['cross origin', { origin: 'https://other.invalid' }, origin],
    ['cross site', { 'sec-fetch-site': 'cross-site' }, origin], ['same site', { 'sec-fetch-site': 'same-site' }, origin],
    ['forwarded host', { 'x-forwarded-host': 'evil.invalid' }, origin], ['external bearer', { authorization: 'Bearer fixture' }, origin],
  ] as const)('denies %s before reads', async (_label, headers, urlOrigin) => {
    expect((await route(request('operator_demo', '', headers, urlOrigin))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['?customerId=jordan', '?limit=3', '?x=1&x=2'])('rejects all query parameters: %s', async query => {
    expect((await route(request('operator_demo', query))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('accepts ordinary same-origin browser GETs and explicit same-origin headers', async () => {
    expect((await route(request('operator_demo', '', { origin, 'sec-fetch-site': 'same-origin' }))).status).toBe(200);
  });

  it('accepts Next-normalized localhost URLs with the configured loopback Host and Origin', async () => {
    expect((await route(request('operator_demo', '', { host: '127.0.0.1:3000', origin }, 'http://localhost:3000'))).status).toBe(200);
  });

  it('denies a public URL with a forged configured loopback Host before reads', async () => {
    expect((await route(request('operator_demo', '', { host: '127.0.0.1:3000', origin }, 'https://public.invalid'))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.inventory).not.toHaveBeenCalled();
  });

  it('denies a public configured origin even with a valid local Operator cookie', async () => {
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'https://hosted.invalid');
    expect((await route(request('operator_demo', '', {}, 'https://hosted.invalid'))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.inventory).not.toHaveBeenCalled();
  });

  it('fails closed when configuration is disabled and hosted is unsupported', async () => {
    mocks.configured.mockReturnValue(false);
    expect((await route()).status).toBe(503);
    mocks.configured.mockReturnValue(true); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    expect((await route()).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    expect((await route(new Request('https://hosted.invalid/api/v1/customers/maya/recommendation-preview'))).status).toBe(503);
    expect(mocks.hosted).toHaveBeenCalledOnce(); expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['UNAUTHORIZED', 'NOT_FOUND', 'INTERNAL_ERROR'])('surfaces RPC %s failures without profile fallback', async code => {
    mocks.rpc.mockRejectedValueOnce(new AppError(code, 'Safe failure'));
    const response = await route();
    expect((await response.json()).error.code).toBe(code);
    expect(mocks.inventory).not.toHaveBeenCalled(); expect(mocks.customer).not.toHaveBeenCalled();
  });

  it.each(['ambassadors_local_recommendation_feedback_get', 'ambassadors_local_merchant_order_history'])('surfaces observed input failures from %s', async failing => {
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name, args) => { if (name === failing) throw new AppError('INTERNAL_ERROR', 'Read failed'); return original(name, args); });
    expect((await route()).status).toBe(500);
    expect(mocks.customer).not.toHaveBeenCalled();
  });

  it.each(['wrong customer', 'duplicate key', 'memory without agent', 'unexpected field', 'unconsented'])('rejects invalid RPC input snapshot: %s', async variant => {
    if (variant === 'wrong customer') snapshot.customer.id = 'jordan';
    if (variant === 'duplicate key') snapshot.memories = [confirmed[0], confirmed[0]];
    if (variant === 'memory without agent') snapshot.brainRevision = null;
    if (variant === 'unexpected field') Object.assign(snapshot, { notes: 'must never leak' });
    if (variant === 'unconsented') snapshot.customer.consented = false;
    expect((await route()).status).toBe(500);
    expect(mocks.inventory).not.toHaveBeenCalled(); expect(mocks.rpc).toHaveBeenCalledOnce();
  });
});
