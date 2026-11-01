import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../src/server/auth';
const m = vi.hoisted(() => ({ rpc: vi.fn(), resolve: vi.fn(), snapshot: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/hosted-auth', () => ({ getHostedAppOrigin: () => 'https://invited.example.test', resolveHostedPrincipal: m.resolve }));
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerRecommendationSnapshot: m.snapshot }));
import { GET as approvalRead } from '../../src/app/api/v1/cases/[id]/purchase-approval/route';
import { POST as resolveCase } from '../../src/app/api/v1/cases/[id]/resolve/route';
import { POST as approvePlaybook } from '../../src/app/api/v1/playbooks/[id]/approve/route';
import { GET as listRecovery, POST as reportRecovery } from '../../src/app/api/v1/recovery-cases/route';
import { GET as readRecovery } from '../../src/app/api/v1/recovery-cases/[id]/route';
import { POST as proposeRecovery } from '../../src/app/api/v1/recovery-cases/[id]/proposals/route';
import { POST as decideRecovery } from '../../src/app/api/v1/recovery-offers/[id]/decision/route';
import { POST as revokeRecovery } from '../../src/app/api/v1/recovery-offers/[id]/revoke/route';
import { GET as outcomes } from '../../src/app/api/v1/outcomes/route';
import { AppError } from '../../src/server/errors';
const origin = 'https://invited.example.test';
const caseId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const consentId = '33333333-3333-4333-8333-333333333333';
const context = { params: Promise.resolve({ id: caseId }) };
const operator: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60000 };
const manager: Principal = { ...operator, actorId: 'manager_demo', role: 'manager' };
const approval = { caseId, orderId, customerId: 'maya', product: { id: 'dew-lip-drop', name: 'Cushion Lip Veil', color: 'clear' }, quantity: 1, unitPriceCents: 2400, totalCents: 2400,
 location: 'SF-STORE', consentReference: consentId, expiresAt: new Date(Date.now() + 60000).toISOString(), approvalStatus: 'active', canApprove: false, blockedReason: 'ACTIVE_APPROVAL' };
const recoveryCase = { id: caseId, customerId: 'jordan', version: 1, state: 'reported', order: { productId: 'dew-cleanser', productName: 'Soft Reset Cleanser', color: 'clear' } };
const product = { id: 'dew-travel-cleanser', name: 'Soft Reset Travel', category: 'Travel', color: 'clear', tags: [], priceCents: 1400, isSale: false, imageHint: 'clear travel', beauty: { routineStep: 'travel', benefits: ['cleanse'], features: ['lightweight'] } };
beforeEach(() => {
 vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true');
 vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false');
 m.resolve.mockResolvedValue(operator);
 m.snapshot.mockResolvedValue({ context: { customer: { id: 'jordan', name: 'Jordan', consented: true, budgetCents: 5000, preferredStyles: [], preferredColors: [], beauty: { routineInterests: ['cleanse'], productPreferences: ['lightweight'] } }, purchaseHistory: [] },
 inventory: [{ product: { ...product, id: 'dew-cleanser', name: 'Soft Reset Cleanser' }, onlineQty: 10, storeQty: 0 }, { product, onlineQty: 10, storeQty: 0 }], feedback: [] });
 m.rpc.mockImplementation(async (name: string) => {
  if (name === 'ambassadors_hosted_readiness') return { version: 'invited-mvp-v1', ready: true, missing: [] };
  if (name === 'ambassadors_local_fulfillment_approval_get') return approval;
  if (name === 'ambassadors_local_recovery_cases_list') return { cases: [recoveryCase] };
  if (name === 'ambassadors_local_relationship_outcomes') return { asOf: '2026-11-02T00:00:00Z', windowStart: '2026-11-01T00:00:00Z', periodHours: 24, sales: { completedOrders: 1 }, marketing: { promotionsAccepted: 0, followupsAccepted: 0 }, support: { repliesReceived: 0, repliesResolved: 0, operatorRepliesAccepted: 0, recoveryPurchasesCompleted: 0 }, backlog: { fulfillmentCases: 0, unresolvedReplies: 0, pendingResponses: 0, responseAttention: 0, acknowledgedResponseUncertainty: 0, pendingRecoveryApprovals: 0 }, attention: [] };
  return recoveryCase;
 });
});
afterEach(() => vi.unstubAllEnvs());
function request(path: string, input?: unknown, requestOrigin = origin) { return new Request(`${origin}/api/v1/${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { origin: requestOrigin, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }); }
describe('hosted full-story staff boundaries', () => {
 it.each([operator, manager])('reads authoritative current purchase approval for $role over HTTPS', async staff => {
  m.resolve.mockResolvedValue(staff);
  const response = await approvalRead(request(`cases/${caseId}/purchase-approval`), context);
  expect(response.status).toBe(200); expect((await response.json()).data).toEqual(approval);
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_fulfillment_approval_get', { p_org: 'northline', p_actor: staff.actorId, p_case: caseId });
 });
 it('denies customers and unauthenticated staff reads before the approval RPC', async () => {
  m.resolve.mockResolvedValue({ ...operator, actorId: 'maya', customerId: 'maya', role: 'customer' });
  expect((await approvalRead(request(`cases/${caseId}/purchase-approval`), context)).status).toBe(403);
  m.resolve.mockRejectedValue(new AppError('UNAUTHORIZED', 'No active session.'));
  expect((await approvalRead(request(`cases/${caseId}/purchase-approval`), context)).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('does not accept a stale or mismatched case projection as authoritative approval', async () => {
  const original = m.rpc.getMockImplementation()!;
  m.rpc.mockImplementation(async (name: string, ...args) => name === 'ambassadors_local_fulfillment_approval_get' ? { ...approval, caseId: orderId } : original(name, ...args));
  expect((await approvalRead(request(`cases/${caseId}/purchase-approval`), context)).status).toBe(500);
 });
 it('permits saved case lists/details and the recorded outcomes view without messaging configuration', async () => {
  expect((await listRecovery(request('recovery-cases?customerId=jordan'))).status).toBe(200);
  expect((await readRecovery(request(`recovery-cases/${caseId}`), context)).status).toBe(200);
  expect((await outcomes(request('outcomes'))).status).toBe(200);
 });
 it('reports and proposes only with the Operator principal and canonical matched product', async () => {
  expect((await reportRecovery(request('recovery-cases', { orderId, delayEvidence: 'The saved shipment has a confirmed carrier delay.', idempotencyKey: 'hosted-recovery-report' }))).status).toBe(200);
  expect((await proposeRecovery(request(`recovery-cases/${caseId}/proposals`, { productId: product.id, expectedVersion: 1, idempotencyKey: 'hosted-recovery-propose' }), context)).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_recovery_offer_propose', expect.objectContaining({ p_actor: 'operator_demo', p_product: product.id, p_expected_version: 1 }));
 });
 it('keeps recovery review/revocation Manager-only and same-origin', async () => {
  const input = { decision: 'approve', expectedVersion: 1, reviewNotes: 'The fixed recovery offer is appropriate for this saved case.', idempotencyKey: 'hosted-recovery-decide' };
  expect((await decideRecovery(request(`recovery-offers/${caseId}/decision`, input), context)).status).toBe(403);
  m.resolve.mockResolvedValue(manager);
  expect((await decideRecovery(request(`recovery-offers/${caseId}/decision`, input, 'https://other.test'), context)).status).toBe(403);
  expect((await decideRecovery(request(`recovery-offers/${caseId}/decision`, input), context)).status).toBe(200);
  const { decision: _decision, ...revoke } = input;
  expect((await revokeRecovery(request(`recovery-offers/${caseId}/revoke`, revoke), context)).status).toBe(200);
 });
 it('retains actor binding and role separation on resolution and playbook approval', async () => {
  const resolution = { operatorId: 'operator_demo', storeId: 'SF-STORE', resolution: 'Reserve-location fulfillment completed with the customer approval.', evidence: 'Stock reserved at SF-STORE; saved order and customer consent verified.', idempotencyKey: 'hosted-human-resolve' };
  expect((await resolveCase(request(`cases/${caseId}/resolve`, resolution), context)).status).toBe(200);
  expect((await resolveCase(request(`cases/${caseId}/resolve`, { ...resolution, operatorId: 'manager_demo' }), context)).status).toBe(403);
  const review = { approverId: 'manager_demo', decision: 'approve', notes: 'Reviewed the bounded fulfillment procedure and its saved evidence.', idempotencyKey: 'hosted-playbook-approve' };
  expect((await approvePlaybook(request(`playbooks/${caseId}/approve`, review), context)).status).toBe(403);
  m.resolve.mockResolvedValue(manager);
  expect((await approvePlaybook(request(`playbooks/${caseId}/approve`, review), context)).status).toBe(200);
 });
});
