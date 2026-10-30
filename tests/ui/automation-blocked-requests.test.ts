// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AutomationInvestigations } from '../../src/components/AutomationInvestigations';
import { getAutomationReview, getAutomationReviews } from '../../src/lib/api-client';
import type { AutomationReviewItem, AutomationReviewReceipt, TelegramFeedbackRefreshRelease } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'manager_demo', selectedCustomerId: 'maya', busy: false }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const row = (sourceId = 'request-a', customerId = 'maya'): AutomationReviewItem => ({ sourceKind: 'telegram_refresh', sourceId, sourceVersion: 7, customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee', workflowId: 'recommendation_refresh', reviewPhase: 'delivery', reviewHistory: [], state: 'needs_attention', effectiveOutcome: null, step: 'delivery', attempt: null, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:01:00Z', review: { version: 0, status: 'unreviewed', receiptId: null, notes: null, reviewedBy: null, reviewedAt: null, canAcknowledge: true, blockedReason: null }, freshRequest: { expiresAt: '2026-10-29T08:15:00Z', disposition: null, canRelease: true, releaseBlockedReason: null } });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
const fail = (code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: 'Read or action failed' } }), { status: code === 'INTERNAL_ERROR' ? 500 : 409 });
const blocked = (value: AutomationReviewItem) => value.freshRequest && !value.freshRequest.disposition && value.state === 'needs_attention' && value.effectiveOutcome !== 'accepted';
function projection(value: AutomationReviewItem) {
  const review = { ...value.review, canAcknowledge: session.persona === 'manager_demo' && value.review.status === 'unreviewed' && value.state === 'needs_attention' && value.effectiveOutcome === null };
  return { ...value, review, freshRequest: value.freshRequest ? { ...value.freshRequest, canRelease: session.persona === 'manager_demo' && Boolean(blocked(value)), releaseBlockedReason: value.effectiveOutcome === 'accepted' ? 'OUTCOME_ACCEPTED' : value.freshRequest.disposition ? 'ALREADY_RELEASED' : value.state !== 'needs_attention' ? 'NOT_UNCERTAIN' : session.persona !== 'manager_demo' ? 'MANAGER_REQUIRED' : null } : null };
}
let rows: AutomationReviewItem[]; let root: Root; let container: HTMLDivElement;
const fetchMock = vi.fn(); const saved = new Map<string, TelegramFeedbackRefreshRelease>();
let lose: boolean; let lateProof: boolean; let missingCount: boolean;
let holdList: (() => Promise<Response>) | null; let holdDetail: ((value: AutomationReviewItem) => Promise<Response>) | null;
function list(path: string): Response {
  const query = new URLSearchParams(path.split('?')[1]); const customerId = query.get('customerId'); const filter = query.get('filter'); const scoped = rows.filter(value => !customerId || value.customerId === customerId);
  const needsReview = (value: AutomationReviewItem) => value.state === 'needs_attention' && value.effectiveOutcome === null && value.review.status === 'unreviewed';
  const matching = scoped.filter(value => filter === 'blocked_requests' ? blocked(value) : filter === 'unreviewed' ? needsReview(value) : filter === 'reviewed' ? value.reviewHistory.length > 0 : true);
  return ok({ customerId, filter, counts: { needsReview: scoped.filter(needsReview).length, reviewedAttention: scoped.filter(value => value.review.status === 'acknowledged' && value.state === 'needs_attention' && value.effectiveOutcome === null).length, activity: scoped.length, ...(missingCount ? {} : { blockedRequests: scoped.filter(blocked).length }) }, total: matching.length, limit: 50, items: matching.slice(0, 50).map(projection) });
}
function releaseResponse(value: AutomationReviewItem, expectedVersion: number): TelegramFeedbackRefreshRelease {
  const disposition = { id: 'release-' + value.sourceId, commandId: value.sourceId, customerId: value.customerId, actorId: 'manager_demo' as const, originalVersion: expectedVersion, originalStep: value.step, originalReasonCode: value.reasonCode, createdAt: '2026-10-29T08:03:00Z' };
  return { disposition, command: { id: value.sourceId, customerId: value.customerId, sourceTaskId: 'source-task', sourceProductId: 'olive-jacket', sourceReceiptId: 'source-card', feedbackRevision: 3, brainRevision: 5, state: value.state, step: value.step, version: expectedVersion + 1, reasonCode: value.reasonCode, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: value.createdAt, updatedAt: disposition.createdAt, origin: 'fresh_request', disposition } };
}
function defaultFetch(path: string, init: RequestInit): Response | Promise<Response> {
  if (path.startsWith('/api/v1/automation-reviews?')) return holdList ? holdList() : list(path);
  if (path.startsWith('/api/v1/customers/')) {
    const value = rows.find(value => value.sourceId === path.split('/')[6])!; const input = JSON.parse(init.body as string); const previous = saved.get(input.idempotencyKey); if (previous) return ok(previous);
    if (input.expectedVersion !== value.sourceVersion) return fail('CONFLICT');
    const result = releaseResponse(value, input.expectedVersion); saved.set(input.idempotencyKey, result); value.freshRequest!.disposition = result.disposition; value.sourceVersion++;
    if (lateProof) { value.state = 'accepted'; value.effectiveOutcome = 'accepted'; value.sourceVersion++; }
    if (lose) { lose = false; return fail('INTERNAL_ERROR'); } return ok(result);
  }
  const value = rows.find(value => value.sourceId === path.split('/')[5])!;
  if (init.method === 'GET') return holdDetail ? holdDetail(value) : ok(projection(value));
  const input = JSON.parse(init.body as string); const receipt: AutomationReviewReceipt = { id: 'review-' + value.sourceId, sourceKind: value.sourceKind, sourceId: value.sourceId, sourceVersion: input.expectedSourceVersion, customerId: value.customerId, reviewPhase: value.reviewPhase, reviewVersion: 1, notes: input.notes, reviewedBy: 'manager_demo', reviewedAt: '2026-10-29T08:03:00Z' };
  value.reviewHistory.push(receipt); value.review = { ...value.review, version: 1, status: 'acknowledged', receiptId: receipt.id, notes: receipt.notes, reviewedBy: 'manager_demo', reviewedAt: receipt.reviewedAt, canAcknowledge: false, blockedReason: 'ALREADY_ACKNOWLEDGED' }; return ok(receipt);
}
const posts = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
const render = () => act(async () => root.render(createElement(AutomationInvestigations)));
async function click(label: string) { await act(async () => { const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === label || button.textContent?.startsWith(label + ' ·') || button.getAttribute('aria-label') === label); if (!found) throw new Error('Missing ' + label + '\n' + container.textContent); found.click(); }); }
const inspect = (id = 'request-a') => { const value = rows.find(value => value.sourceId === id)!; return click(`Inspect automation ${value.sourceKind} ${id} for ${value.customerName}`); };
async function allCustomers() { await act(async () => { const select = container.querySelector('select')!; select.value = 'all'; select.dispatchEvent(new Event('change', { bubbles: true })); }); }
async function notes(text: string) { await act(async () => { const field = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); }); }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; session.selectedCustomerId = 'maya'; session.busy = false; rows = [row(), row('request-b', 'jordan')]; saved.clear(); lose = false; lateProof = false; missingCount = false; holdList = null; holdDetail = null; fetchMock.mockReset(); fetchMock.mockImplementation(defaultFetch); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shows the full blocked count and oldest-fifty total, including acknowledged unknown and known-failed requests', async () => {
  rows = Array.from({ length: 53 }, (_, index) => row('request-' + index)); rows[0].review.status = 'acknowledged'; rows[0].review.version = 1; rows[1].effectiveOutcome = 'failed';
  await render(); expect(container.textContent).toContain('Blocked requests · 53'); await click('Blocked requests');
  expect(container.textContent).toContain('Showing oldest 50 of 53 matching records'); expect(container.querySelectorAll('button[aria-label^="Inspect automation"]')).toHaveLength(50);
  expect(container.textContent).toContain('Manager reviewed · outcome still unknown'); expect(container.textContent).toContain('Execution failure confirmed');
  expect(fetchMock.mock.calls.at(-1)![0]).toContain('filter=blocked_requests');
});

it('keeps an absent blocked count unavailable instead of inventing zero', async () => {
  missingCount = true; await render(); expect(container.textContent).toContain('Blocked requests · Unavailable'); expect(container.textContent).not.toContain('Blocked requests · 0');
});

it('releases the inspected all-customer request for Jordan while Maya stays selected and preserves acknowledgment notes', async () => {
  await render(); await allCustomers(); await inspect('request-b'); await notes('Separate investigation notes for Jordan.'); await click('Allow a new request');
  expect(posts()).toHaveLength(0); expect(container.textContent).toContain('sends nothing'); await click('Confirm allow a new request');
  expect(posts()).toHaveLength(1); expect(posts()[0][0]).toBe('/api/v1/customers/jordan/telegram-feedback-refreshes/request-b/release');
  expect(JSON.parse(posts()[0][1].body)).toEqual({ expectedVersion: 7, idempotencyKey: 'telegram-request-release-request-b-7' });
  expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).toContain('original button remains used');
  expect(container.querySelector('textarea')?.value).toBe('Separate investigation notes for Jordan.'); expect(rows[1].review.status).toBe('unreviewed');
  await click('Acknowledge investigation'); expect(posts()).toHaveLength(2); expect(posts()[1][0]).toContain('/telegram_refresh/request-b/acknowledge');
  expect(rows[1].review.notes).toBe('Separate investigation notes for Jordan.'); expect(rows[1].freshRequest?.disposition?.id).toBe('release-request-b');
});

it.each(['known failed', 'acknowledged unknown'] as const)('allows a Manager to release a %s request independently of acknowledgment authority', async kind => {
  if (kind === 'known failed') rows[0].effectiveOutcome = 'failed'; else { rows[0].review.status = 'acknowledged'; rows[0].review.version = 1; }
  await render(); await click('Blocked requests'); await inspect(); expect(container.querySelector('textarea')).toBeNull();
  await click('Allow a new request'); await click('Confirm allow a new request'); expect(saved.size).toBe(1); expect(posts()).toHaveLength(1);
  expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).toContain(kind === 'known failed' ? 'Execution failure confirmed' : 'Manager reviewed · outcome still unknown');
});

it('recovers a lost release response after filter/customer/role changes with the exact original target and key', async () => {
  await render(); await inspect(); await notes('Notes remain separate from a pending release.'); lose = true; await click('Allow a new request'); await click('Confirm allow a new request');
  const original = posts()[0][1].body; expect(container.textContent).toContain('Recover request release');
  await click('All activity'); session.selectedCustomerId = 'jordan'; await render(); await inspect('request-b'); expect(container.textContent).not.toContain('Recover request release');
  session.selectedCustomerId = 'maya'; session.persona = 'operator_demo'; await render(); await inspect(); expect(container.textContent).not.toContain('Recover request release'); expect(container.textContent).not.toContain('Allow a new request');
  session.persona = 'manager_demo'; await render(); await inspect(); await click('Recover request release');
  expect(posts()).toHaveLength(2); expect(posts()[1][0]).toBe(posts()[0][0]); expect(posts()[1][1].body).toBe(original); expect(saved.size).toBe(1);
  expect(container.textContent).toContain('Manager release recorded'); expect(container.querySelector('textarea')?.value).toBe('Notes remain separate from a pending release.');
});

it('preserves a confirmed recovery when the original held release fails after the investigation session remounts', async () => {
  let rejectOriginal!: (reason: unknown) => void; let holdOriginal = true;
  fetchMock.mockImplementation((path: string, init: RequestInit) => {
    if (init.method === 'POST' && path.endsWith('/release') && holdOriginal) {
      holdOriginal = false; defaultFetch(path, init);
      return new Promise<Response>((_resolve, reject) => { rejectOriginal = reject; });
    }
    return defaultFetch(path, init);
  });
  await render(); await inspect(); await click('Allow a new request'); await click('Confirm allow a new request');
  const original = posts()[0][1].body; await click('All activity'); await inspect(); await click('Recover request release');
  expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(original); expect(saved.size).toBe(1);
  expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).not.toContain('Recover request release');
  await act(async () => rejectOriginal(new TypeError('Original response lost after recovery')));
  expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).not.toContain('Recover request release');
  expect(container.textContent).not.toContain('The release is not confirmed'); expect(posts()).toHaveLength(2);
});

it('keeps newer canonical acceptance above the historical release command and fences an older in-flight poll', async () => {
  await render(); await inspect(); let finish!: (response: Response) => void; const stale = list('/api/v1/automation-reviews?filter=unreviewed&customerId=maya');
  holdList = () => new Promise<Response>(resolve => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  lateProof = true; await click('Allow a new request'); await click('Confirm allow a new request');
  expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).not.toContain('Accepted by Telegram');
  holdList = null; await act(async () => finish(stale));
  expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).toContain('current execution outcome is read separately');
  expect(saved.values().next().value!.command.state).toBe('needs_attention'); expect(rows[0].state).toBe('accepted');
});

it('blocks new release intent on a failed detail refresh but permits exact saved-result recovery', async () => {
  await render(); await inspect(); holdDetail = () => Promise.resolve(fail('INTERNAL_ERROR')); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  const allow = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Allow a new request')!;
  expect(allow.disabled).toBe(true); expect(container.textContent).toContain('Current review authority is unavailable'); expect(posts()).toHaveLength(0);
  holdDetail = null; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); lose = true; await click('Allow a new request'); await click('Confirm allow a new request');
  holdDetail = () => Promise.resolve(fail('INTERNAL_ERROR')); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); await click('Recover request release');
  expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(posts()[0][1].body); expect(container.textContent).toContain('Manager release recorded');
});

it('shares the mutation guard with acknowledgment and keeps a late release failure off another selected customer', async () => {
  let finish!: (response: Response) => void; let held = true;
  fetchMock.mockImplementation((path: string, init: RequestInit) => { if (init.method === 'POST' && path.endsWith('/release') && held) { defaultFetch(path, init); return new Promise<Response>(resolve => { finish = resolve; }); } return defaultFetch(path, init); });
  await render(); await inspect(); await notes('Investigation draft before the release began.'); await click('Allow a new request'); await click('Confirm allow a new request');
  await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); expect(posts()).toHaveLength(1);
  session.selectedCustomerId = 'jordan'; session.persona = 'operator_demo'; await render(); await inspect('request-b'); await act(async () => finish(fail('INTERNAL_ERROR')));
  expect(container.textContent).not.toContain('release is not confirmed'); expect(container.textContent).not.toContain('Investigation draft before');
  held = false; session.selectedCustomerId = 'maya'; session.persona = 'manager_demo'; await render(); await inspect(); await click('Recover request release');
  expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(posts()[0][1].body); expect(container.querySelector('textarea')?.value).toBe('Investigation draft before the release began.');
});

it('keeps Operators read-only and does not suggest releasing accepted or already released requests again', async () => {
  session.persona = 'operator_demo'; await render(); await inspect(); expect(container.textContent).toContain('Read-only. A Manager can allow a new request'); expect(container.querySelector('[aria-label="Review allowing a new request"]')).toBeNull();
  rows[0].freshRequest!.disposition = releaseResponse(rows[0], 7).disposition; rows[0].effectiveOutcome = 'accepted'; rows[0].state = 'accepted';
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Manager release recorded'); expect(container.textContent).not.toContain('A Manager can allow a new request'); expect(posts()).toHaveLength(0);
});

it.each(['source kind', 'workflow', 'customer', 'command', 'actor', 'receipt id', 'version'] as const)('rejects mismatched nested %s metadata in both list and detail clients', async field => {
  const invalid = row(); invalid.freshRequest!.disposition = releaseResponse(invalid, 7).disposition;
  if (field === 'source kind') invalid.sourceKind = 'purchase_workflow'; if (field === 'workflow') invalid.workflowId = 'purchase_confirmation';
  if (field === 'customer') invalid.freshRequest!.disposition!.customerId = 'jordan'; if (field === 'command') invalid.freshRequest!.disposition!.commandId = 'another-request';
  if (field === 'actor') invalid.freshRequest!.disposition!.actorId = 'operator_demo' as never; if (field === 'receipt id') invalid.freshRequest!.disposition!.id = '';
  if (field === 'version') invalid.freshRequest!.disposition!.originalVersion = -1;
  fetchMock.mockImplementation((path: string) => ok(path.includes('?') ? { customerId: 'maya', filter: 'blocked_requests', counts: { needsReview: 0, reviewedAttention: 0, activity: 1, blockedRequests: 0 }, total: 1, limit: 50, items: [invalid] } : invalid));
  await expect(getAutomationReviews('maya', 'blocked_requests')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(getAutomationReview(invalid.sourceKind, invalid.sourceId)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
