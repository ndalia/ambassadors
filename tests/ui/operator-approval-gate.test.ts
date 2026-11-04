// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Operator from '../../src/app/(workspace)/operator/page';
import type { AgentRun, Customer, FulfillmentApproval, HumanCase, Playbook, Product } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null }));
const navigation = vi.hoisted(() => ({ query: '' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams(navigation.query) }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));

const maya: Customer = { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true };
const jordan: Customer = { ...maya, id: 'jordan', name: 'Jordan Lee' };
const product: Product = { id: 'cream-top', name: 'Cream top', category: 'tops', color: 'cream', tags: ['minimal'], priceCents: 5500, isSale: false, imageHint: 'Cream top' };
const caseA: HumanCase = { id: 'case-a', runId: 'run-a', customerId: 'maya', productId: product.id, state: 'pending', failureCode: 'STORE_FULFILLMENT_RULE_MISSING', summary: 'First pending fulfillment case' };
const caseB: HumanCase = { ...caseA, id: 'case-b', runId: 'run-b', customerId: 'jordan', summary: 'Second pending fulfillment case' };
const cases = [caseA, caseB];
const runA: AgentRun = { id: 'run-a', customerId: 'maya', state: 'needs_human', task: 'Fulfill Maya order', events: [{ id: 'event-a', runId: 'run-a', type: 'tool_failed', actor: 'brand_agent', timestamp: '2026-10-29T05:00:00Z', summary: 'RUN A TRACE' }] };
const runB: AgentRun = { id: 'run-b', customerId: 'jordan', state: 'needs_human', task: 'Fulfill Jordan order', events: [{ id: 'event-b', runId: 'run-b', type: 'tool_failed', actor: 'brand_agent', timestamp: '2026-10-29T05:01:00Z', summary: 'RUN B TRACE' }] };
const resolvedRunA: AgentRun = { ...runA, state: 'completed', receiptId: 'receipt-a', events: [...runA.events, { id: 'event-resolved-a', runId: 'run-a', type: 'human_resolved', actor: 'operator', timestamp: '2026-10-29T05:02:00Z', summary: 'Store fulfillment completed with receipt.' }, { id: 'event-playbook-a', runId: 'run-a', type: 'playbook_proposed', actor: 'brand_agent', timestamp: '2026-10-29T05:03:00Z', summary: 'A reusable playbook was proposed.' }] };
const proposedPlaybook: Playbook = { id: 'playbook-a', code: 'TRANSFER_FROM_STORE_UNDER_LIMIT', status: 'proposed', description: 'Fulfill an approved order from store stock under the limit.', constraints: { maxOrderValueCents: 10000, storeStockGte: 1, customerConsentRequired: true }, sourceCaseId: caseA.id, enabled: false };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });

function approval(caseId: string, status: FulfillmentApproval['approvalStatus'], expiresAt: string | null, blockedReason: FulfillmentApproval['blockedReason'] = null): FulfillmentApproval {
  return { caseId, orderId: `order-${caseId}`, customerId: caseId === caseA.id ? 'maya' : 'jordan', product: { id: product.id, name: product.name, color: product.color }, quantity: 1, unitPriceCents: product.priceCents, totalCents: product.priceCents, location: 'SF-STORE', consentReference: status === 'missing' ? null : `consent-${caseId}`, expiresAt, approvalStatus: status, canApprove: false, blockedReason };
}

let approvals: Map<string, FulfillmentApproval>;
let approvalReadErrors: Set<string>;
let deferSecondRunARead: boolean;
let runAReads: number;
let finishLateRunA: Array<(response: Response) => void>;
let root: Root;
let container: HTMLDivElement;

function installApi(options: { loseResolutionResponse?: boolean } = {}) {
  let committedAfterLostResponse = false;
  let resolutionApprovalReads = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/cases') return ok(committedAfterLostResponse ? [{ ...caseA, state: 'resolved', resolution: 'Fulfill the consented order from SF-STORE under Northline standing policy for orders up to $100.', evidence: 'Policy review: SF-STORE fulfillment only, order value at most $100, and existing product-scoped customer consent required. The server validates stock and consent before creating the receipt.' }, caseB] : cases);
    if (path === '/api/v1/customers') return ok([maya, jordan]);
    if (path === '/api/v1/catalog') return ok([product]);
    if (path === '/api/v1/playbooks') return ok(committedAfterLostResponse ? [proposedPlaybook] : []);
    if (path.startsWith('/api/v1/cases/') && path.endsWith('/purchase-approval')) {
      const caseId = path.split('/')[4];
      if (approvalReadErrors.has(caseId)) throw new TypeError('Approval status could not be read.');
      if (committedAfterLostResponse && caseId === caseA.id) {
        resolutionApprovalReads++;
        if (resolutionApprovalReads > 0) return ok(approval(caseId, 'active', '2035-01-01T00:00:00Z', 'CASE_NOT_PENDING'));
      }
      return ok(approvals.get(caseId) ?? approval(caseId, 'missing', null));
    }
    if (path === '/api/v1/runs/run-a/summary') {
      runAReads++;
      if (deferSecondRunARead && runAReads > 1) return new Promise<Response>((resolve) => { finishLateRunA.push(resolve); });
      const run = committedAfterLostResponse ? resolvedRunA : runA;
      return ok({ id: run.id, customerId: run.customerId, state: run.state, task: run.task, ...(run.receiptId ? { receiptId: run.receiptId } : {}) });
    }
    if (path === '/api/v1/runs/run-b/summary') return ok({ id: runB.id, customerId: runB.customerId, state: runB.state, task: runB.task });
    if (path === '/api/v1/runs/run-a/events/page?limit=20') {
      const run = committedAfterLostResponse ? resolvedRunA : runA;
      return ok({ items: run.events, total: run.events.length, nextCursor: null, limit: 20 });
    }
    if (path === '/api/v1/runs/run-b/events/page?limit=20') return ok({ items: runB.events, total: runB.events.length, nextCursor: null, limit: 20 });
    if (init.method === 'POST' && path === '/api/v1/cases/case-a/resolve') {
      const body = JSON.parse(init.body as string) as { resolution: string; evidence: string };
      if (options.loseResolutionResponse) { committedAfterLostResponse = true; throw new TypeError('Connection closed after the resolution committed.'); }
      return ok({ ...caseA, state: 'resolved', resolution: body.resolution, evidence: body.evidence });
    }
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function button(label: string) {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}\n${container.textContent}`);
  return found;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function chooseCase(text: string) {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('.case-select')).find((item) => item.textContent?.includes(text));
  if (!found) throw new Error(`Missing case choice: ${text}`);
  await act(async () => found.click());
}
async function submitResolutionForm() {
  const form = container.querySelector<HTMLFormElement>('.resolution-form');
  if (!form) throw new Error('Missing resolution form.');
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}
async function prepareFinalAction() {
  await click('Use resolution notes');
  await submitResolutionForm();
}
function finalActionButton() {
  const found = container.querySelector<HTMLButtonElement>('.review-actions button[type="submit"]');
  if (!found) throw new Error(`Missing final resolution button.\n${container.textContent}`);
  return found;
}
async function mountOperator() { await act(async () => root.render(createElement(Operator))); }
function caseDetail() { return container.querySelector<HTMLElement>('.case-detail'); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.persona = 'operator_demo'; navigation.query = '';
  approvals = new Map(); approvalReadErrors = new Set(); deferSecondRunARead = false; runAReads = 0; finishLateRunA = [];
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(['expired', 'missing'] as const)('keeps final resolution disabled for %s customer approval', async (status) => {
  approvals.set(caseA.id, status === 'expired' ? approval(caseA.id, 'expired', '2000-01-01T00:00:00Z') : approval(caseA.id, 'missing', null));
  const fetchMock = installApi(); await mountOperator(); await prepareFinalAction();

  expect(finalActionButton().disabled).toBe(true);
  expect(finalActionButton().textContent).toBe('Waiting for customer approval');
  expect(fetchMock.mock.calls.some(([path, init]) => path.endsWith('/resolve') && init?.method === 'POST')).toBe(false);
});

it('keeps resolution disabled when approval status cannot be confirmed', async () => {
  approvalReadErrors.add(caseA.id);
  const fetchMock = installApi(); await mountOperator(); await prepareFinalAction();

  expect(container.querySelector('[aria-label="Customer purchase approval"]')?.textContent).toContain('Approval status is not confirmed.');
  expect(finalActionButton().disabled).toBe(true);
  expect(fetchMock.mock.calls.some(([path, init]) => path.endsWith('/resolve') && init?.method === 'POST')).toBe(false);
});

it('allows final resolution with an active, unexpired, unblocked customer grant', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  const fetchMock = installApi(); await mountOperator(); await prepareFinalAction();
  expect(finalActionButton().disabled).toBe(false);

  await act(async () => finalActionButton().click());
  const writes = fetchMock.mock.calls.filter(([path, init]) => path === '/api/v1/cases/case-a/resolve' && init?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0][1]?.body as string)).toMatchObject({ operatorId: 'operator_demo', storeId: 'SF-STORE' });
});

it('describes an active but blocked grant as blocked, not expired', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z', 'STOCK_UNAVAILABLE'));
  await installApi(); await mountOperator(); await prepareFinalAction();
  const panel = container.querySelector('[aria-label="Customer purchase approval"]');

  expect(panel?.textContent).toContain('Approval remains active; fulfillment is blocked.');
  expect(panel?.textContent).toContain('Store stock is no longer available for this request.');
  expect(panel?.textContent).not.toContain('expired');
  expect(finalActionButton().disabled).toBe(true);
});

it('drops approval readiness when selecting another case', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  approvals.set(caseB.id, approval(caseB.id, 'missing', null));
  await installApi(); await mountOperator(); await prepareFinalAction();
  expect(finalActionButton().disabled).toBe(false);

  await chooseCase('Jordan Lee'); await prepareFinalAction();
  expect(caseDetail()?.textContent).toContain(caseB.summary);
  expect(container.querySelector('[aria-label="Customer purchase approval"]')?.textContent).toContain('This request has no current customer approval.');
  expect(finalActionButton().disabled).toBe(true);
});

it('does not paint a deferred run A resolution over the selected case B', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  deferSecondRunARead = true;
  const fetchMock = installApi(); await mountOperator(); await prepareFinalAction();
  await act(async () => finalActionButton().click());
  expect(runAReads).toBeGreaterThan(1);
  expect(finishLateRunA.length).toBeGreaterThan(0);

  await chooseCase('Jordan Lee');
  expect(caseDetail()?.textContent).toContain('RUN B TRACE');
  for (const finish of finishLateRunA) await act(async () => finish(ok(runA)));

  expect(caseDetail()?.textContent).toContain(caseB.summary);
  expect(caseDetail()?.textContent).toContain('RUN B TRACE');
  expect(caseDetail()?.textContent).not.toContain('RUN A TRACE');
  expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/cases/case-b/resolve')).toBe(false);
});

it('reconciles a committed resolution after the response is lost', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  const fetchMock = installApi({ loseResolutionResponse: true }); await mountOperator(); await prepareFinalAction();
  await act(async () => finalActionButton().click());

  expect(caseDetail()?.textContent).toContain('Fulfillment completed.');
  expect(caseDetail()?.textContent).toContain('Receipt ID: receipt-a');
  expect(caseDetail()?.textContent).toContain('Proposed learning');
  expect(caseDetail()?.textContent).toContain('Transfer from store under limit');
  expect(caseDetail()?.textContent).not.toContain('Waiting for customer approval');
  expect(container.querySelector('.resolution-form')).toBeNull();
  expect(fetchMock.mock.calls.filter(([path, init]) => path === '/api/v1/cases/case-a/resolve' && init?.method === 'POST')).toHaveLength(1);
  expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/cases')).toHaveLength(2);
  expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/runs/run-a/summary').length).toBeGreaterThan(1);
  expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/playbooks')).toHaveLength(2);
  expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/cases/case-a/purchase-approval')).toBe(true);
});


it('immediately replaces a StrictMode cleanup read and ignores its late approval response', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  const fetchMock = installApi(); const original = fetchMock.getMockImplementation()!;
  let finishOld!: (response: Response) => void; let reads = 0;
  fetchMock.mockImplementation((path: string, init: RequestInit = {}) => path === '/api/v1/cases/case-a/purchase-approval' && ++reads === 1
    ? new Promise<Response>(resolve => { finishOld = resolve; }) : original(path, init));
  await act(async () => root.render(createElement(StrictMode, null, createElement(Operator))));
  expect(reads).toBe(2);
  await prepareFinalAction(); expect(finalActionButton().disabled).toBe(false);
  const approvalCalls = fetchMock.mock.calls.filter(([path]) => path === '/api/v1/cases/case-a/purchase-approval');
  expect(approvalCalls[0][1].signal?.aborted).toBe(true);
  await act(async () => finishOld(ok(approval(caseA.id, 'expired', '2000-01-01T00:00:00Z'))));
  expect(finalActionButton().disabled).toBe(false);
  expect(fetchMock.mock.calls.some(([path, init]) => path.endsWith('/resolve') && init.method === 'POST')).toBe(false);
});

it('keeps the current StrictMode read in flight when an abandoned read settles', async () => {
  vi.useFakeTimers();
  const fetchMock = installApi(); const original = fetchMock.getMockImplementation()!;
  const pending: Array<(response: Response) => void> = [];
  fetchMock.mockImplementation((path: string, init: RequestInit = {}) => path === '/api/v1/cases/case-a/purchase-approval'
    ? new Promise<Response>(resolve => pending.push(resolve)) : original(path, init));
  await act(async () => root.render(createElement(StrictMode, null, createElement(Operator))));
  expect(pending).toHaveLength(2);
  await prepareFinalAction(); expect(finalActionButton().disabled).toBe(true);
  await act(async () => pending[0](ok(approval(caseA.id, 'active', '2035-01-01T00:00:00Z'))));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(pending).toHaveLength(2); expect(finalActionButton().disabled).toBe(true);
  await act(async () => pending[1](ok(approval(caseA.id, 'active', '2035-01-01T00:00:00Z'))));
  expect(finalActionButton().disabled).toBe(false);
});

it('aborts approval reads on case change and unmount without letting an old grant unlock another case', async () => {
  const fetchMock = installApi(); const original = fetchMock.getMockImplementation()!;
  const pending = new Map<string, { signal?: AbortSignal; finish: (response: Response) => void }>();
  fetchMock.mockImplementation((path: string, init: RequestInit = {}) => path.endsWith('/purchase-approval')
    ? new Promise<Response>(finish => pending.set(path.split('/')[4], { signal: init.signal ?? undefined, finish })) : original(path, init));
  await mountOperator(); await chooseCase('Jordan Lee'); await prepareFinalAction();
  expect(pending.get(caseA.id)?.signal?.aborted).toBe(true); expect(finalActionButton().disabled).toBe(true);
  await act(async () => pending.get(caseA.id)!.finish(ok(approval(caseA.id, 'active', '2035-01-01T00:00:00Z'))));
  expect(finalActionButton().disabled).toBe(true); expect(caseDetail()?.textContent).toContain(caseB.summary);
  await act(async () => root.unmount()); expect(pending.get(caseB.id)?.signal?.aborted).toBe(true);
  await act(async () => pending.get(caseB.id)!.finish(ok(approval(caseB.id, 'active', '2035-01-01T00:00:00Z'))));
  expect(fetchMock.mock.calls.some(([path, init]) => path.endsWith('/resolve') && init.method === 'POST')).toBe(false);
});

it('can replace a held approval read explicitly without reusing its late successful result', async () => {
  approvals.set(caseA.id, approval(caseA.id, 'missing', null));
  const fetchMock = installApi(); const original = fetchMock.getMockImplementation()!;
  let finishOld!: (response: Response) => void; let reads = 0; let firstSignal: AbortSignal | undefined;
  fetchMock.mockImplementation((path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/cases/case-a/purchase-approval' && ++reads === 1) { firstSignal = init.signal ?? undefined; return new Promise<Response>(resolve => { finishOld = resolve; }); }
    return original(path, init);
  });
  await mountOperator(); expect(button('Refresh approval status').disabled).toBe(false);
  await click('Refresh approval status'); expect(firstSignal?.aborted).toBe(true); expect(reads).toBe(2);
  await prepareFinalAction(); expect(finalActionButton().disabled).toBe(true);
  await act(async () => finishOld(ok(approval(caseA.id, 'active', '2035-01-01T00:00:00Z'))));
  expect(finalActionButton().disabled).toBe(true);
});

it('checks current approval immediately when a hidden case view becomes visible', async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  approvals.set(caseA.id, approval(caseA.id, 'active', '2035-01-01T00:00:00Z'));
  const fetchMock = installApi(); await mountOperator();
  expect(fetchMock.mock.calls.filter(([path]) => path.endsWith('/purchase-approval'))).toHaveLength(0);
  await act(async () => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
  expect(fetchMock.mock.calls.filter(([path]) => path.endsWith('/purchase-approval'))).toHaveLength(1);
  await prepareFinalAction(); expect(finalActionButton().disabled).toBe(false);
});
