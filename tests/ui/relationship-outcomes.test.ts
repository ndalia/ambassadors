// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RelationshipOperations } from '../../src/components/RelationshipOperations';
import Dashboard from '../../src/app/(workspace)/dashboard/page';
import { getRelationshipOutcomes } from '../../src/lib/api-client';
import type { RelationshipOutcomes } from '../../src/contracts';

const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'operator_demo' as string | null, selectCustomer: vi.fn() }));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
const outcomes: RelationshipOutcomes = { asOf: '2026-10-29T06:00:00Z', windowStart: '2026-10-28T06:00:00Z', periodHours: 24, sales: { completedOrders: 8 }, marketing: { promotionsAccepted: 2, followupsAccepted: 4 }, support: { repliesReceived: 12, repliesResolved: 5, operatorRepliesAccepted: 3, recoveryPurchasesCompleted: 2 }, backlog: { unresolvedReplies: 7, pendingResponses: 1, responseAttention: 2, acknowledgedResponseUncertainty: 0, pendingRecoveryApprovals: 1, fulfillmentCases: 2 }, attention: [
  { kind: 'operator_response', id: 'response-1', customerId: 'alex', customerName: 'Alex Rivera', referenceId: 'resolved-reply-1', replyStatus: 'resolved', status: 'needs_attention', reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', createdAt: '2026-10-29T05:50:00Z' },
  { kind: 'incoming_reply', id: 'reply-2', customerId: 'maya', customerName: 'Maya Chen', referenceId: 'reply-2', replyStatus: 'reviewed', status: 'reviewed', reasonCode: null, createdAt: '2026-10-29T05:00:00Z' },
  { kind: 'recovery_offer', id: 'offer-1', customerId: 'priya', customerName: 'Priya Shah', referenceId: 'recovery-case-1', replyStatus: null, status: 'proposed', reasonCode: null, createdAt: '2026-10-29T04:00:00Z' },
  { kind: 'fulfillment_case', id: 'case-1', customerId: 'maya', customerName: 'Maya Chen', referenceId: 'case-1', replyStatus: null, status: 'pending', reasonCode: null, createdAt: '2026-10-29T03:00:00Z' },
] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
function renderPanel() { return createElement(RelationshipOperations, { key: session.persona }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.authMode = 'local-demo'; session.persona = 'operator_demo'; session.selectCustomer.mockReset().mockResolvedValue(true); navigation.push.mockReset(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('reads the authenticated workspace projection without writing or exposing integration credentials', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok(outcomes)); vi.stubGlobal('fetch', fetchMock); await getRelationshipOutcomes();
  expect(fetchMock.mock.calls[0]).toEqual(['/api/v1/outcomes', { method: 'GET', credentials: 'same-origin', cache: 'no-store' }]);
});

it('keeps 24-hour outcomes and current backlog separate without summing overlapping sales and recovery counts', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(outcomes))); await act(async () => root.render(renderPanel()));
  expect(container.textContent).toContain('Sales · last 24 hours'); expect(container.textContent).toContain('Completed orders8'); expect(container.textContent).toContain('Promotions accepted2'); expect(container.textContent).toContain('Operator responses accepted3'); expect(container.textContent).toContain('Recovery purchases completed2');
  expect(container.textContent).toContain('Current backlog'); expect(container.textContent).toContain('Includes older work that is still open.'); expect(container.textContent).toContain('Unresolved replies7'); expect(container.textContent).toContain('Recovery purchases are also included in completed orders.'); expect(container.textContent).toContain('not delivery or reading'); expect(container.textContent).not.toMatch(/conversion|revenue|%/i);
  expect(container.querySelectorAll('li')).toHaveLength(4); expect(container.textContent).toContain('Open fulfillment cases2');
});

it('selects exact attention customers and uses only the allowed inbox and approval routes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(outcomes))); await act(async () => root.render(renderPanel()));
  await click('Review response'); expect(session.selectCustomer).toHaveBeenLastCalledWith('alex'); expect(navigation.push).toHaveBeenLastCalledWith('/customer-replies?customerId=alex&replyId=resolved-reply-1');
  await click('Open reply'); expect(session.selectCustomer).toHaveBeenLastCalledWith('maya'); expect(navigation.push).toHaveBeenLastCalledWith('/customer-replies?customerId=maya&replyId=reply-2');
  await click('Review offer'); expect(session.selectCustomer).toHaveBeenLastCalledWith('priya'); expect(navigation.push).toHaveBeenLastCalledWith('/approvals');
  await click('Open case'); expect(session.selectCustomer).toHaveBeenLastCalledWith('maya'); expect(navigation.push).toHaveBeenLastCalledWith('/operator?caseId=case-1');
});

it('does not navigate on failed customer selection or a deferred action from an old persona', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(outcomes))); session.selectCustomer.mockResolvedValue(false);
  await act(async () => root.render(renderPanel())); await click('Review response'); expect(container.textContent).toContain('customer could not be opened'); expect(navigation.push).not.toHaveBeenCalled();
  let finish: (value: boolean) => void = () => {}; session.selectCustomer.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  await click('Open reply'); session.persona = 'manager_demo'; await act(async () => root.render(renderPanel())); await act(async () => finish(true)); expect(navigation.push).not.toHaveBeenCalled();
});

it('shows unavailable counts on a failed initial read and retains a clearly marked previous snapshot on later failure', async () => {
  let current: 'unavailable' | 'ready' | 'offline' = 'unavailable';
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => current === 'ready' ? ok(outcomes) : current === 'unavailable' ? fail('NOT_CONFIGURED', 'Not configured') : Promise.reject(new TypeError('offline'))));
  await act(async () => root.render(renderPanel())); expect(container.textContent).toContain('Counts are unavailable.'); expect(container.querySelector('dd')).toBeNull(); expect(container.textContent).not.toContain('No attention items');
  current = 'ready'; await click('Refresh outcomes'); expect(container.textContent).toContain('Completed orders8');
  current = 'offline'; await click('Refresh outcomes'); expect(container.textContent).toContain('last successful snapshot remains below'); expect(container.textContent).toContain('Completed orders8');
});

it('discards a deferred old-persona snapshot and limits attention to five safe metadata rows', async () => {
  let finish: (value: Response) => void = () => {}; let reads = 0;
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => ++reads === 1 ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(ok({ ...outcomes, sales: { completedOrders: 9 }, attention: Array.from({ length: 6 }, (_, index) => ({ ...outcomes.attention[0], id: 'response-' + index, customerName: 'Customer ' + index })) }))));
  await act(async () => root.render(renderPanel())); session.persona = 'manager_demo'; await act(async () => root.render(renderPanel())); await act(async () => finish(ok({ ...outcomes, sales: { completedOrders: 999 } })));
  expect(container.textContent).toContain('Completed orders9'); expect(container.textContent).not.toContain('Completed orders999'); expect(container.querySelectorAll('li')).toHaveLength(5); expect(container.textContent).not.toContain('Customer 5');
});

it('mounts the independent relationship snapshot when legacy dashboard data is unavailable', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => path === '/api/v1/outcomes' ? ok(outcomes) : path === '/api/v1/dashboard' ? fail('NOT_CONFIGURED', 'Legacy metrics unavailable') : ok([])));
  await act(async () => root.render(createElement(Dashboard))); expect(container.textContent).toContain('Legacy metrics unavailable'); expect(container.textContent).toContain('Relationship operations'); expect(container.textContent).toContain('Completed orders8');
});

it('labels legacy metrics by their actual purchase and service-timing scope', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => path === '/api/v1/outcomes' ? ok(outcomes) : path === '/api/v1/dashboard' ? ok({ totalRequests: 10, completedOutcomes: 8, orders: 8, escalations: 1, operatorMinutes: 1, automatedPlaybookReuses: 0, a2aRequests: 2, topFailureCodes: [], dataMode: 'live_demo' }) : ok([])));
  await act(async () => root.render(createElement(Dashboard))); expect(container.textContent).toContain('Recorded workspace activity'); expect(container.textContent).not.toContain('Persisted local demo data'); expect(container.textContent).toContain('Purchase attempts'); expect(container.textContent).toContain('Completed purchase attempts'); expect(container.textContent).toContain('Completed A2A exchanges'); expect(container.textContent).toContain('Resolution service time'); expect(container.textContent).toContain('Recorded processing time; not human work'); expect(container.textContent).not.toContain('Operator effort'); expect(container.textContent).not.toContain('% of requests'); expect(container.textContent).toContain('Open cases'); expect(container.textContent!.indexOf('Relationship operations')).toBeLessThan(container.textContent!.indexOf('Purchase attempts'));
});

it('keeps manager-reviewed uncertainty visible separately from actionable review and accepted outcomes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok({ ...outcomes, support: { ...outcomes.support, operatorRepliesAccepted: 0 }, backlog: { unresolvedReplies: 0, pendingResponses: 0, responseAttention: 0, acknowledgedResponseUncertainty: 2, pendingRecoveryApprovals: 0, fulfillmentCases: 0 }, attention: [] })));
  await act(async () => root.render(renderPanel()));
  expect(container.textContent).toContain('Response outcomes needing review0'); expect(container.textContent).toContain('Reviewed · send outcome still unknown2'); expect(container.textContent).toContain('Operator responses accepted0'); expect(container.textContent).toContain('No attention items are recorded.');
});

it('keeps hosted care actions available while hiding excluded messaging and worker links', async () => {
  session.authMode = 'supabase';
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/outcomes') return ok(outcomes);
    if (path === '/api/v1/dashboard') return ok({ totalRequests: 1, completedOutcomes: 1, orders: 1, escalations: 0, operatorMinutes: 0, automatedPlaybookReuses: 0, a2aRequests: 0, topFailureCodes: [], dataMode: 'live_demo' });
    return ok([]);
  }));
  await act(async () => root.render(createElement(Dashboard)));
  expect(container.querySelector('a[href="/customer-replies/queue"]')).toBeNull();
  expect(container.querySelector('a[href="/workflows#worker-health"]')).toBeNull();
  expect(container.textContent).not.toContain('Completed A2A exchanges');
  expect(Array.from(container.querySelectorAll('button')).some(item => item.textContent === 'Review response')).toBe(false);
  expect(Array.from(container.querySelectorAll('button')).some(item => item.textContent === 'Open reply')).toBe(true);
  await click('Open reply'); expect(navigation.push).toHaveBeenLastCalledWith('/customer-replies?customerId=maya&replyId=reply-2');
  await click('Review offer'); expect(navigation.push).toHaveBeenLastCalledWith('/approvals');
  await click('Open case'); expect(navigation.push).toHaveBeenLastCalledWith('/operator?caseId=case-1');
});
