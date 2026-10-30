// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AutomationInvestigations } from '../../src/components/AutomationInvestigations';
import { getAutomationReviews, getAutomationReview, acknowledgeAutomationReview } from '../../src/lib/api-client';
import type { AutomationReviewItem, AutomationReviewReceipt } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null, selectedCustomerId: 'maya' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const item = (sourceId: string, sourceKind: AutomationReviewItem['sourceKind'] = 'purchase_workflow', customerId = 'maya'): AutomationReviewItem => ({ sourceId, sourceKind, sourceVersion: 7, reviewPhase: 'delivery', reviewHistory: [], customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee', workflowId: sourceKind === 'telegram_refresh' ? 'recommendation_refresh' : 'personalized_followup', state: 'needs_attention', effectiveOutcome: null, step: 'delivery', attempt: 1, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:01:00Z', review: { version: 0, status: 'unreviewed', receiptId: null, notes: null, reviewedBy: null, reviewedAt: null, canAcknowledge: true, blockedReason: null } });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
const fail = (code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: 'Request failed' } }), { status: code === 'INTERNAL_ERROR' ? 500 : 409 });
let rows: AutomationReviewItem[]; let root: Root; let container: HTMLDivElement; const fetchMock = vi.fn(); const receipts = new Map<string, AutomationReviewReceipt>();
let loseAfterCommit: boolean; let forceConflict: boolean; let lateProof: boolean; let blockList: (() => Promise<Response>) | null; let blockDetail: ((id: string) => Promise<Response>) | null;
const projection = (value: AutomationReviewItem) => ({ ...value, review: { ...value.review, canAcknowledge: session.persona === 'manager_demo' && value.review.status === 'unreviewed' && value.state === 'needs_attention' && value.effectiveOutcome === null, blockedReason: session.persona !== 'manager_demo' && value.review.status === 'unreviewed' && value.state === 'needs_attention' && value.effectiveOutcome === null ? 'MANAGER_REQUIRED' as const : value.review.blockedReason } });
function listResponse(path: string) { const query = new URLSearchParams(path.split('?')[1]); const customerId = query.get('customerId'); const filter = query.get('filter'); const scoped = rows.filter((row) => !customerId || row.customerId === customerId); const needsReview = (row: AutomationReviewItem) => row.review.status === 'unreviewed' && row.state === 'needs_attention' && row.effectiveOutcome === null; const matching = scoped.filter((row) => filter === 'unreviewed' ? needsReview(row) : filter === 'reviewed' ? row.reviewHistory.length > 0 : true); return ok({ customerId, filter, counts: { needsReview: scoped.filter(needsReview).length, reviewedAttention: scoped.filter((row) => row.review.status === 'acknowledged' && row.state === 'needs_attention' && row.effectiveOutcome === null).length, activity: scoped.length }, total: matching.length, limit: 50, items: matching.map(projection) }); }
function defaultFetch(path: string, input: RequestInit): Response | Promise<Response> {
  if (path.startsWith('/api/v1/automation-reviews?')) return blockList ? blockList() : listResponse(path);
  const sourceId = decodeURIComponent(path.split('/')[5]); const row = rows.find((value) => value.sourceId === sourceId)!;
  if (input.method === 'GET') return blockDetail ? blockDetail(sourceId) : ok(projection(row));
  const command = JSON.parse(input.body as string); const saved = receipts.get(command.idempotencyKey); if (saved) return ok(saved);
  if (forceConflict) { forceConflict = false; row.sourceVersion++; return fail('CONFLICT'); }
  if (row.review.version !== command.expectedReviewVersion || row.sourceVersion !== command.expectedSourceVersion) return fail('CONFLICT');
  const receipt: AutomationReviewReceipt = { id: 'review-' + row.sourceId + '-' + row.reviewPhase, sourceKind: row.sourceKind, sourceId: row.sourceId, sourceVersion: row.sourceVersion, customerId: row.customerId, reviewPhase: row.reviewPhase, reviewVersion: 1, notes: command.notes, reviewedBy: 'manager_demo', reviewedAt: '2026-10-29T08:03:00Z' };
  receipts.set(command.idempotencyKey, receipt); row.reviewHistory.push(receipt); row.review = { version: 1, status: 'acknowledged', receiptId: receipt.id, notes: receipt.notes, reviewedBy: receipt.reviewedBy, reviewedAt: receipt.reviewedAt, canAcknowledge: false, blockedReason: 'ALREADY_ACKNOWLEDGED' };
  if (lateProof) { row.state = 'accepted'; row.effectiveOutcome = 'accepted'; row.sourceVersion++; }
  if (loseAfterCommit) { loseAfterCommit = false; return fail('INTERNAL_ERROR'); }
  return ok(receipt);
}
const posts = () => fetchMock.mock.calls.filter(([, input]) => input.method === 'POST');
async function render() { await act(async () => root.render(createElement(AutomationInvestigations))); }
async function click(label: string) { await act(async () => { const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.getAttribute('aria-label') === label || button.textContent === label || button.textContent?.startsWith(label + ' ·')); if (!found) throw new Error('Missing ' + label + '\n' + container.textContent); found.click(); }); }
async function selectRow(id: string) { const row = rows.find((value) => value.sourceId === id)!; await click('Inspect automation ' + row.sourceKind + ' ' + id + ' for ' + row.customerName); }
async function notes(text: string) { await act(async () => { const field = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function allCustomers() { await act(async () => { const field = container.querySelector<HTMLSelectElement>('select')!; field.value = 'all'; field.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; session.selectedCustomerId = 'maya'; rows = [item('job-a'), item('refresh-b', 'telegram_refresh'), item('merchant-c', 'merchant_notification', 'jordan')]; receipts.clear(); loseAfterCommit = false; forceConflict = false; lateProof = false; blockList = null; blockDetail = null; fetchMock.mockReset(); fetchMock.mockImplementation(defaultFetch); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('scopes counts and source families, makes all customers explicit, and preserves reviewed late outcomes', async () => {
  rows.push({ ...item('legacy-accepted'), state: 'accepted', reasonCode: null }); await render(); expect(container.textContent).toContain('Needs review · 2'); expect(container.textContent).toContain('All activity · 3'); expect(container.textContent).not.toContain('Jordan Lee'); await click('All activity'); expect(container.textContent).toContain('Recorded accepted · verification unavailable'); expect(container.textContent).not.toContain('Accepted by Telegram');
  await allCustomers(); expect(container.textContent).toContain('Jordan Lee'); expect(container.textContent).toContain('Store purchase'); expect(container.textContent).toContain('Showing oldest 4 of 4'); await selectRow('job-a'); await notes('Checked the provider evidence carefully.'); lateProof = true; await click('Acknowledge investigation'); await click('Reviewed'); expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Reviewed uncertainty: 0'); expect(container.textContent).not.toContain('Reviewed · 0');
});
it.each(['purchase_workflow', 'merchant_notification'] as const)('distinguishes a %s shipment-delay investigation without changing outcome or review authority', async (sourceKind) => {
  rows = [{ ...item('delay-job', sourceKind), workflowId: 'shipment_delay_update' }];
  await render(); await selectRow('delay-job');
  expect(container.textContent).toContain('Shipment delay update'); expect(container.textContent).toContain(sourceKind === 'merchant_notification' ? 'Merchant shipment update' : 'Shipment report workflow'); expect(container.textContent).not.toContain('Shipment recovery offer'); expect(container.textContent).not.toContain('Checkout workflow'); expect(container.textContent).toContain('Needs investigation · outcome unknown'); expect(container.textContent).not.toContain('Accepted by Telegram');
  await notes('Checked the recorded delay-notice provider attempt.'); await click('Acknowledge investigation');
  expect(posts()[0][0]).toBe('/api/v1/automation-reviews/' + sourceKind + '/delay-job/acknowledge'); expect(JSON.parse(posts()[0][1].body)).toMatchObject({ expectedSourceVersion: 7, expectedReviewVersion: 0 }); expect(container.textContent).toContain('Manager reviewed · outcome still unknown');
  session.persona = 'operator_demo'; await render(); await click('Reviewed'); await selectRow('delay-job'); expect(container.querySelector('textarea')).toBeNull(); expect(posts()).toHaveLength(1);
});
it('acknowledges with exact versions and GETs current outcome rather than treating immutable receipt as the state', async () => {
  await render(); await selectRow('job-a'); await notes('Checked the original provider request and receipt.'); lateProof = true; await click('Acknowledge investigation');
  expect(JSON.parse(posts()[0][1].body)).toMatchObject({ expectedSourceVersion: 7, expectedReviewVersion: 0, notes: 'Checked the original provider request and receipt.' }); expect(Object.keys(JSON.parse(posts()[0][1].body)).sort()).toEqual(['expectedReviewVersion', 'expectedSourceVersion', 'idempotencyKey', 'notes']); expect(container.textContent).toContain('Manager investigation recorded'); expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Saved investigation receipt'); expect(container.querySelector('textarea')).toBeNull(); expect(rows[0].state).toBe('accepted'); expect(fetchMock.mock.calls.filter(([path, input]) => path.endsWith('/job-a') && input.method === 'GET').length).toBeGreaterThan(1);
});
it('retains an unknown committed command across row/filter/customer/role switches and recovers the exact original body', async () => {
  await render(); await selectRow('job-a'); await notes('Private original investigation notes for A.'); loseAfterCommit = true; await click('Acknowledge investigation'); const original = posts()[0][1].body; expect(container.textContent).toContain('Recover investigation record');
  await selectRow('refresh-b'); expect(container.querySelector('textarea')?.value).toBe(''); expect(container.textContent).not.toContain('Private original investigation notes for A.');
  await click('All activity'); session.selectedCustomerId = 'jordan'; await render(); await selectRow('merchant-c'); expect(container.querySelector('textarea')?.value).toBe('');
  session.selectedCustomerId = 'maya'; session.persona = 'operator_demo'; await render(); await selectRow('job-a'); expect(container.querySelector('textarea')).toBeNull(); expect(container.textContent).not.toContain('Recover investigation record');
  session.persona = 'manager_demo'; await render(); await selectRow('job-a'); expect(container.textContent).toContain('Recover investigation record'); await click('Recover investigation record'); expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(original); expect(receipts.size).toBe(1); expect(container.textContent).not.toContain('Recover investigation record'); expect(container.textContent).toContain('Manager reviewed · outcome still unknown');
});
it('retains drafts through polling, blocks invalid or server-denied acknowledgments, and keeps operators read-only', async () => {
  await render(); await selectRow('job-a'); await notes('short'); expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Acknowledge investigation')?.disabled).toBe(true); await notes('My unsaved investigation evidence.'); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('textarea')?.value).toBe('My unsaved investigation evidence.');
  rows[0].effectiveOutcome = 'failed'; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('textarea')).toBeNull(); expect(container.textContent).toContain('Execution failure confirmed'); expect(posts()).toHaveLength(0);
  session.persona = 'operator_demo'; await render(); await selectRow('refresh-b'); expect(container.querySelector('textarea')).toBeNull(); expect(container.textContent).toContain('Read-only. A Manager'); expect(posts()).toHaveLength(0);
});
it('refreshes a CAS conflict before an explicit new decision and preserves the notes', async () => {
  await render(); await selectRow('job-a'); await notes('Checked the source outcome before acknowledging.'); forceConflict = true; await click('Acknowledge investigation'); expect(posts()).toHaveLength(1); expect(container.querySelector('textarea')?.value).toBe('Checked the source outcome before acknowledging.'); expect(container.textContent).toContain('version 8'); await click('Acknowledge investigation'); expect(posts()).toHaveLength(2); const first = JSON.parse(posts()[0][1].body); const second = JSON.parse(posts()[1][1].body); expect(second.expectedSourceVersion).toBe(8); expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
});
it('queues the required post-write GET behind a stale in-flight poll and never applies the stale poll', async () => {
  await render(); await selectRow('job-a'); await notes('Investigated provider uncertainty and saved evidence.'); let finish!: (response: Response) => void; const stale = listResponse('/api/v1/automation-reviews?filter=unreviewed&customerId=maya'); blockList = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); lateProof = true; await click('Acknowledge investigation'); expect(container.textContent).toContain('Saved investigation receipt'); expect(container.textContent).not.toContain('Accepted by Telegram'); const before = fetchMock.mock.calls.length; blockList = null; await act(async () => finish(stale)); expect(fetchMock.mock.calls.length).toBeGreaterThan(before); expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Manager investigation recorded');
});
it('drops late customer, actor and selected-row reads while keeping unavailable distinct from empty activity', async () => {
  let finish!: (response: Response) => void; blockList = () => new Promise<Response>((resolve) => { finish = resolve; }); await render(); const old = finish; blockList = null; session.selectedCustomerId = 'jordan'; await render(); await act(async () => old(listResponse('/api/v1/automation-reviews?filter=unreviewed&customerId=maya'))); expect(container.textContent).not.toContain('Maya Chen'); expect(container.textContent).toContain('Jordan Lee');
  await selectRow('merchant-c'); blockDetail = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); session.persona = 'operator_demo'; blockDetail = null; await render(); await selectRow('merchant-c'); await act(async () => finish(ok({ ...item('merchant-c', 'merchant_notification', 'jordan'), customerName: 'LATE MANAGER' }))); expect(container.textContent).not.toContain('LATE MANAGER'); expect(container.querySelector('textarea')).toBeNull();
  fetchMock.mockRejectedValue(new TypeError('offline')); session.selectedCustomerId = 'maya'; await render(); expect(container.textContent).toContain('Investigation activity is unavailable'); expect(container.textContent).not.toContain('No matching automation activity');
});
it('does not overlap polling or read hidden tabs and rejects a detail for another customer', async () => {
  let finish!: (response: Response) => void; blockList = () => new Promise<Response>((resolve) => { finish = resolve; }); await render(); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1); blockList = null; await act(async () => finish(listResponse('/api/v1/automation-reviews?filter=unreviewed&customerId=maya'))); Object.defineProperty(document, 'hidden', { configurable: true, value: true }); const before = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(fetchMock).toHaveBeenCalledTimes(before);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); blockDetail = () => Promise.resolve(ok({ ...item('job-a'), customerId: 'jordan' })); await selectRow('job-a'); expect(container.textContent).toContain('does not match the selected customer'); expect(container.querySelector('textarea')).toBeNull();
});
it('does not silently treat a missing selected customer as all customers', async () => { session.selectedCustomerId = ''; await render(); expect(fetchMock).not.toHaveBeenCalled(); expect(container.textContent).toContain('Choose a customer'); await allCustomers(); expect(fetchMock).toHaveBeenCalledTimes(1); });
it('encodes closed-source identity paths and rejects mismatched scopes/receipts', async () => {
  fetchMock.mockResolvedValueOnce(ok({ customerId: 'other', filter: 'unreviewed', items: [] })); await expect(getAutomationReviews('maya')).rejects.toThrow('scope'); await getAutomationReview('purchase_workflow', 'job-a'); expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/automation-reviews/purchase_workflow/job-a');
  fetchMock.mockResolvedValueOnce(ok({ id: 'receipt', sourceKind: 'telegram_refresh', sourceId: 'job-a', sourceVersion: 7, customerId: 'maya', reviewVersion: 1, notes: 'Different notes' })); await expect(acknowledgeAutomationReview('purchase_workflow', 'job-a', { expectedSourceVersion: 7, expectedReviewVersion: 0, notes: 'Original checked notes', idempotencyKey: 'same-command' })).rejects.toThrow('does not match');
});

it('shows the pre-bound total while displaying only the oldest fifty records', async () => {
  fetchMock.mockImplementation(() => ok({ customerId: 'maya', filter: 'unreviewed', counts: { needsReview: 65, reviewedAttention: 3, activity: 90 }, total: 65, limit: 50, items: Array.from({ length: 50 }, (_, index) => item('bounded-' + index)) }));
  await render(); expect(container.textContent).toContain('Showing oldest 50 of 65 matching records'); expect(container.textContent).toContain('Needs review · 65'); expect(container.textContent).toContain('Reviewed uncertainty: 3'); expect(container.querySelectorAll('button[aria-label^="Inspect automation"]')).toHaveLength(50);
});
it('holds an in-flight command before switching actors and does not paint its late failure on another customer', async () => {
  let finish!: (response: Response) => void; let held = true;
  fetchMock.mockImplementation((path: string, input: RequestInit) => {
    if (input.method === 'POST' && held) { defaultFetch(path, input); return new Promise<Response>((resolve) => { finish = resolve; }); }
    return defaultFetch(path, input);
  });
  await render(); await selectRow('job-a'); await notes('Original A notes held before the response arrived.');
  await act(async () => { const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent === 'Acknowledge investigation')!; button.click(); button.click(); }); expect(posts()).toHaveLength(1); const original = posts()[0][1].body;
  session.selectedCustomerId = 'jordan'; session.persona = 'operator_demo'; await render(); await selectRow('merchant-c'); await act(async () => finish(fail('INTERNAL_ERROR'))); expect(container.textContent).not.toContain('Original A notes'); expect(container.textContent).not.toContain('investigation record is not confirmed'); expect(container.querySelector('textarea')).toBeNull();
  held = false; session.selectedCustomerId = 'maya'; session.persona = 'manager_demo'; await render(); await click('All activity'); await selectRow('job-a'); expect(container.textContent).toContain('Recover investigation record'); await click('Recover investigation record'); expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(original); expect(receipts.size).toBe(1);
});

it('requires a new investigation for delivery after reasoning was acknowledged and keeps both phase histories', async () => {
  rows[0].reviewPhase = 'reasoning'; rows[0].step = 'reasoning'; await render(); await selectRow('job-a'); await notes('Reviewed the uncertain reasoning evidence.'); await click('Acknowledge investigation'); expect(container.textContent).toContain('Manager investigation recorded · Reasoning'); const first = JSON.parse(posts()[0][1].body);
  rows[0].reviewPhase = 'delivery'; rows[0].step = 'delivery'; rows[0].sourceVersion++; rows[0].review = { ...item('fresh').review }; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.querySelector('textarea')?.value).toBe(''); expect(container.textContent).toContain('Needs investigation · outcome unknown'); expect(container.querySelector('[aria-label="Earlier phase investigations"]')?.textContent).toContain('Reviewed the uncertain reasoning evidence.');
  await notes('Reviewed the new uncertain delivery evidence.'); await click('Acknowledge investigation'); const second = JSON.parse(posts()[1][1].body); expect(second.expectedSourceVersion).toBe(8); expect(second.idempotencyKey).not.toBe(first.idempotencyKey); expect(rows[0].reviewHistory.map((receipt) => receipt.reviewPhase)).toEqual(['reasoning', 'delivery']); expect(container.textContent).toContain('Manager investigation recorded · Delivery'); expect(container.textContent).toContain('Reviewed the uncertain reasoning evidence.');
});
it('recovers a late unknown earlier-phase request without acknowledging or locking the new delivery phase', async () => {
  rows[0].reviewPhase = 'reasoning'; rows[0].step = 'reasoning'; let finish!: (response: Response) => void; let hold = true;
  fetchMock.mockImplementation((path: string, input: RequestInit) => { if (input.method === 'POST' && hold) { defaultFetch(path, input); return new Promise<Response>((resolve) => { finish = resolve; }); } return defaultFetch(path, input); });
  await render(); await selectRow('job-a'); await notes('Original uncertain reasoning review notes.'); await click('Acknowledge investigation'); const original = posts()[0][1].body;
  rows[0].reviewPhase = 'delivery'; rows[0].step = 'delivery'; rows[0].sourceVersion++; rows[0].review = { ...item('fresh').review }; await act(async () => finish(fail('INTERNAL_ERROR')));
  expect(container.textContent).toContain('Recover earlier reasoning investigation'); expect(container.querySelector('textarea')?.value).toBe(''); await notes('Draft for the separate delivery investigation.'); hold = false; await click('Recover earlier reasoning investigation');
  expect(posts()[1][1].body).toBe(original); expect(rows[0].review.status).toBe('unreviewed'); expect(rows[0].reviewPhase).toBe('delivery'); expect(container.querySelector('textarea')?.value).toBe('Draft for the separate delivery investigation.'); expect(container.textContent).not.toContain('Manager investigation recorded · Delivery'); expect(container.querySelector('[aria-label="Earlier phase investigations"]')?.textContent).toContain('Original uncertain reasoning review notes.'); expect(container.textContent).not.toContain('Recover earlier reasoning investigation');
  await click('Acknowledge investigation'); expect(rows[0].review.status).toBe('acknowledged'); expect(rows[0].reviewHistory).toHaveLength(2); expect(receipts.size).toBe(2);
});
it.each(['accepted', 'failed'] as const)('does not tell an Operator to request acknowledgment when the %s outcome is known', async (outcome) => {
  session.persona = 'operator_demo'; rows[0].effectiveOutcome = outcome; rows[0].review.blockedReason = 'OUTCOME_KNOWN'; await render(); await click('All activity'); await selectRow('job-a'); expect(container.textContent).not.toContain('A Manager can acknowledge this investigation.'); expect(container.querySelector('textarea')).toBeNull(); expect(container.textContent).toContain(outcome === 'accepted' ? 'Accepted by Telegram' : 'Execution failure confirmed');
});

it('omits an unavailable attempt counter for Telegram refresh metadata', async () => {
  rows[1].attempt = null; await render(); await selectRow('refresh-b'); const stage = Array.from(container.querySelectorAll('dt')).find((label) => label.textContent === 'Stage'); expect(stage?.nextElementSibling?.textContent).toBe('delivery');
});

it('immediately queues the remounted StrictMode read after a discarded deferred initial request', async () => {
  let finish!: (response: Response) => void; blockList = () => new Promise<Response>((resolve) => { finish = resolve; });
  await act(async () => root.render(createElement(StrictMode, null, createElement(AutomationInvestigations)))); expect(fetchMock).toHaveBeenCalledTimes(1);
  blockList = null; await act(async () => finish(listResponse('/api/v1/automation-reviews?filter=unreviewed&customerId=maya')));
  expect(fetchMock).toHaveBeenCalledTimes(2); expect(container.textContent).toContain('Needs review · 2'); expect(container.textContent).not.toContain('No verified investigation snapshot is available');
});

it('explains canonical contact binding and purchase-time policy skips precisely', async () => {
  rows[0].state = 'skipped'; rows[0].reasonCode = 'CONTACT_POLICY'; rows[1].sourceKind = 'purchase_workflow'; rows[1].workflowId = 'purchase_confirmation'; rows[1].state = 'skipped'; rows[1].reasonCode = 'CONTACT_UNBOUND';
  await render(); await click('All activity'); expect(container.textContent).toContain('The customer’s message preferences excluded this workflow when the purchase completed.'); expect(container.textContent).toContain('No verified Telegram chat was available for this workflow.');
  await selectRow('job-a'); expect(container.querySelector('[aria-label="Selected automation investigation"]')?.textContent).toContain('The customer’s message preferences excluded this workflow when the purchase completed.');
  await selectRow('refresh-b'); expect(container.querySelector('[aria-label="Selected automation investigation"]')?.textContent).toContain('No verified Telegram chat was available for this workflow.');
});

it('shows durable manual experience uncertainty in the same phase-scoped investigation flow', async () => {
  rows.push({ ...item('manual-d', 'manual_experience'), workflowId: 'customer_experience' }); await render();
  expect(container.textContent).toContain('Manual experience'); expect(container.textContent).toContain('Customer experience');
  await selectRow('manual-d'); await notes('Checked the saved manual experience provider evidence.'); await click('Acknowledge investigation');
  expect(container.textContent).toContain('Manager reviewed · outcome still unknown'); expect(rows.find((row) => row.sourceId === 'manual-d')?.state).toBe('needs_attention');
  expect(posts()).toHaveLength(1); expect(posts()[0][0]).toContain('/manual_experience/manual-d/acknowledge');
});
