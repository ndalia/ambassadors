import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../src/server/auth';
const m = vi.hoisted(() => ({ rpc: vi.fn(), resolve: vi.fn(), inventory: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/hosted-auth', () => ({ getHostedAppOrigin: () => 'https://invited.example.test', resolveHostedPrincipal: m.resolve }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStock: m.inventory }));
import { GET as contextRead } from '../../src/app/api/v1/customers/[id]/context/route';
import { GET as feedbackRead } from '../../src/app/api/v1/customers/[id]/recommendation-feedback/route';
import { GET as previewRead } from '../../src/app/api/v1/customers/[id]/recommendation-preview/route';
import { GET as relationshipRead } from '../../src/app/api/v1/customers/[id]/relationship-objective/route';
import { GET as catalogRead } from '../../src/app/api/v1/catalog-source/route';
import { GET as stockRead } from '../../src/app/api/v1/stock-source/route';
import { POST as catalogWrite } from '../../src/app/api/integrations/zapier/catalog-updates/route';
import { POST as stockWrite } from '../../src/app/api/integrations/zapier/stock-adjustments/route';
import { GET as knowledgeRead } from '../../src/app/api/v1/knowledge/route';
const origin = 'https://invited.example.test';
const operator: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now()+60000 };
const customer = { id: 'maya', name: 'Maya Chen', consented: true, segment: 'loyal', budgetCents: 5000, preferredStyles: [], preferredColors: [], size: 'N/A', beauty: { routineInterests: ['hydration'], productPreferences: ['lightweight'], vipEarlyAccess: true, source: 'customer_confirmation', updatedAt: new Date().toISOString() } };
const profile = { customer, revision: 3, notes: 'Prefers a lightweight daily routine.', messagePreference: 'proactive', purchaseHistory: [], feedbackRevision: 2 };
const product = { id: 'dew-essence', name: 'Daily Dew Essence', category: 'Essence', color: 'clear', tags: [], priceCents: 3200, isSale: false, imageHint: 'clear essence', beauty: { routineStep: 'essence', benefits: ['hydration'], features: ['lightweight'] } };
const params = { params: Promise.resolve({ id: 'maya' }) };
function request(path: string) { return new Request(`${origin}/api/v1/${path}`); }
beforeEach(() => {
 vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO','false'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED','true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN',origin);
 vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED','false'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED','false');
 m.resolve.mockResolvedValue(operator); m.inventory.mockResolvedValue([{ product, onlineQty: 10, storeQty: 0 }]);
 m.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
  if (name === 'ambassadors_hosted_rate_limit') return { allowed: true, retryAfterSeconds: 0 };
  if (name === 'ambassadors_local_zapier_catalog_source') return { products: [{ product, revision: 0, lastSourceAt: null }], total: 1, limit: 200, receipts: [], token: 'private-source-token', providerConfig: 'private-provider-config' };
  if (name === 'ambassadors_local_zapier_stock_source') return { rows: [{ productId: product.id, productName: product.name, locationId: 'ONLINE', revision: 0, quantity: 10, lastSourceAt: null }], total: 1, limit: 400, receipts: [], token: 'private-source-token' };
  if (name === 'ambassadors_hosted_readiness') return { version: 'invited-mvp-v1', ready: true, missing: [] };
  if (name === 'ambassadors_local_context_get') return profile;
  if (name === 'ambassadors_local_recommendation_feedback_get') return { customerId: 'maya', revision: 2, feedback: [] };
  if (name === 'ambassadors_local_merchant_order_history') return [];
  if (name === 'ambassadors_relationship_workspace') return { customerId: 'maya', brain: { fingerprint: 'canonical-fingerprint', customer: { profile: customer } }, objective: null, proposal: null, history: [], historyLimit: 20, runtime: { enabled: false, lastWorkerCheckAt: null } };
  if (name === 'ambassadors_relationship_knowledge_list') return { scope: args.p_scope ?? 'all', customerId: args.p_customer ?? null, filter: args.p_filter, heads: [], nextCursor: null, counts: { all: 0, needs_review: 0, active: 0 } };
  throw new Error(`Unexpected RPC ${name}`);
 });
});
afterEach(() => vi.unstubAllEnvs());
describe('hosted staff customer profile business reads', () => {
 it.each([operator, { ...operator, actorId: 'manager_demo', role: 'manager' as const }])('loads matching canonical context and feedback for $role without local persona transport', async staff => {
  m.resolve.mockResolvedValue(staff);
  const [context, feedback] = await Promise.all([contextRead(request('customers/maya/context'),params), feedbackRead(request('customers/maya/recommendation-feedback'),params)]);
  expect(context.status).toBe(200); expect(feedback.status).toBe(200);
  const contextBody = (await context.json()).data; const feedbackBody = (await feedback.json()).data;
  expect(contextBody.customer.id).toBe('maya'); expect(contextBody.feedbackRevision).toBe(feedbackBody.revision);
  expect(contextBody.recommendations[0].product.id).toBe(product.id);
 });
 it('keeps the hosted Operator preview sourced only from canonical profile/feedback/history', async () => {
  const response = await previewRead(request('customers/maya/recommendation-preview'), params);
  expect(response.status).toBe(200); expect((await response.json()).data).toMatchObject({ customerId: 'maya', profileRevision: 3, brainRevision: null, feedbackRevision: 2 });
  expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_local_recommendation_preview_get')).toBe(false);
  expect(m.rpc.mock.calls.some(call => /memory|agent_brain/.test(call[0]))).toBe(false);
 });
 it('loads the relationship panel and scoped knowledge list through the same hosted principal', async () => {
  expect((await relationshipRead(request('customers/maya/relationship-objective'),params)).status).toBe(200);
  expect((await knowledgeRead(request('knowledge?scope=customer&customerId=maya'))).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_relationship_workspace', { p_org:'northline', p_actor:'operator_demo', p_customer:'maya' });
 });
 it('does not give a customer staff feedback, preview, relationship or knowledge reads', async () => {
  m.resolve.mockResolvedValue({ ...operator, actorId:'maya', role:'customer', customerId:'maya' });
  for (const action of [() => feedbackRead(request('customers/maya/recommendation-feedback'),params), () => previewRead(request('customers/maya/recommendation-preview'),params), () => relationshipRead(request('customers/maya/relationship-objective'),params), () => knowledgeRead(request('knowledge?scope=customer&customerId=maya'))]) expect((await action()).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('preserves customer context ownership and rejects unknown feedback query fields', async () => {
  m.resolve.mockResolvedValue({ ...operator, actorId:'jordan', role:'customer', customerId:'jordan' });
  expect((await contextRead(request('customers/maya/context'),params)).status).toBe(403);
  expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_local_context_get')).toBe(false);
  m.resolve.mockResolvedValue(operator);
  expect((await feedbackRead(request('customers/maya/recommendation-feedback?customerId=jordan'),params)).status).toBe(400);
  expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_local_recommendation_feedback_get')).toBe(false);
 });
});

describe('hosted authoritative catalog and stock reads', () => {
 it('returns canonical snapshots without exposing or claiming integration configuration', async () => {
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN','private-source-token-which-must-never-be-returned');
  vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED','true'); vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED','true');
  const catalog = await catalogRead(request('catalog-source')); const stock = await stockRead(request('stock-source'));
  expect(catalog.status).toBe(200); expect(stock.status).toBe(200);
  const catalogBody = (await catalog.json()).data; const stockBody = (await stock.json()).data;
  expect(catalogBody).toMatchObject({ enabled:false, configured:false, products:[{ product:{ id:product.id } }] });
  expect(stockBody).toMatchObject({ enabled:false, configured:false, rows:[{ productId:product.id, quantity:10 }] });
  expect(JSON.stringify([catalogBody,stockBody])).not.toMatch(/private-source-token|private-provider-config/);
 });
 it('requires staff scope and rejects extra source selectors without loading a snapshot', async () => {
  m.resolve.mockResolvedValue({ ...operator, actorId:'maya', role:'customer', customerId:'maya' });
  expect((await catalogRead(request('catalog-source'))).status).toBe(403);
  expect((await stockRead(request('stock-source'))).status).toBe(403);
  m.resolve.mockResolvedValue(operator);
  expect((await catalogRead(request('catalog-source?orgId=other'))).status).toBe(400);
  expect((await stockRead(request('stock-source?productId=other'))).status).toBe(400);
  expect(m.rpc.mock.calls.some(call => /_zapier_(catalog|stock)_source/.test(call[0]))).toBe(false);
 });
 it('does not enable catalog or stock ingestion when their read snapshots are enabled', async () => {
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN','a'.repeat(40)); vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED','true'); vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED','true');
  const mutation = (path:string) => new Request(`${origin}/api/integrations/zapier/${path}`,{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(40),'content-type':'application/json'},body:'{}'});
  expect((await catalogWrite(mutation('catalog-updates'))).status).toBe(403);
  expect((await stockWrite(mutation('stock-adjustments'))).status).toBe(403);
  expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_local_zapier_catalog_update' || call[0] === 'ambassadors_local_zapier_stock_adjustment')).toBe(false);
 });
});
