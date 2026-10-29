// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperatorReplyComposer } from '../../src/components/OperatorReplyComposer';
import { acknowledgeCustomerReplyResponse } from '../../src/lib/api-client';
import type { CustomerReplyResponseWorkspace } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'manager_demo' as string | null }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const uncertain: CustomerReplyResponseWorkspace = {
  replyId: 'incoming-1', replyVersion: 3, customerId: 'maya', canRespond: false, blockedReason: 'RESPONSE_EXISTS',
  response: { id: 'response-1', replyId: 'incoming-1', customerId: 'maya', text: 'I checked the delayed order and can help.', status: 'needs_attention', createdBy: 'operator_demo', createdAt: '2026-10-29T06:00:00Z', updatedAt: '2026-10-29T06:01:00Z', acceptedAt: null, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN' },
  review: { version: 0, status: 'unreviewed', notes: null, reviewedBy: null, reviewedAt: null, canAcknowledge: true, blockedReason: null },
};
const acknowledged: CustomerReplyResponseWorkspace = { ...uncertain, review: { version: 1, status: 'acknowledged', notes: 'Checked the provider evidence and documented the unresolved send outcome.', reviewedBy: 'manager_demo', reviewedAt: '2026-10-29T06:02:00Z', canAcknowledge: false, blockedReason: 'ALREADY_ACKNOWLEDGED' } };
const accepted: CustomerReplyResponseWorkspace = { ...acknowledged, response: { ...uncertain.response!, status: 'accepted', acceptedAt: '2026-10-29T06:03:00Z', updatedAt: '2026-10-29T06:03:00Z', reasonCode: null }, review: { ...acknowledged.review, canAcknowledge: false, blockedReason: 'OUTCOME_KNOWN' } };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
function renderComposer(replyId = 'incoming-1', customerId = 'maya') { return createElement(OperatorReplyComposer, { key: session.persona + ':' + customerId + ':' + replyId, replyId, customerId }); }
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
async function notes(text: string) { await act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text); area.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function submitReview() { await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('uses the exact manager acknowledgment endpoint and a review-only payload', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok(acknowledged)); vi.stubGlobal('fetch', fetchMock);
  await acknowledgeCustomerReplyResponse('incoming/one', { expectedReviewVersion: 0, notes: acknowledged.review.notes!, idempotencyKey: 'fixed-review-command' });
  expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/customer-replies/incoming%2Fone/response/review'); expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ expectedReviewVersion: 0, notes: acknowledged.review.notes, idempotencyKey: 'fixed-review-command' });
});

it('records explicit manager investigation without treating the send as accepted, resolved or resent', async () => {
  let current = uncertain;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { current = acknowledged; return ok(acknowledged); } return ok(current); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); expect(button('Acknowledge investigation').disabled).toBe(true);
  await notes('too short'); expect(button('Acknowledge investigation').disabled).toBe(true);
  await notes('  ' + acknowledged.review.notes! + '  '); await submitReview();
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(1); expect(writes[0][0]).toBe('/api/v1/customer-replies/incoming-1/response/review'); expect(JSON.parse(writes[0][1].body)).toMatchObject({ expectedReviewVersion: 0, notes: acknowledged.review.notes });
  expect(fetchMock.mock.calls.filter((call) => call[1].method === 'GET')).toHaveLength(2);
  expect(container.textContent).toContain('Manager reviewed; send outcome still unknown'); expect(container.textContent).toContain(acknowledged.review.notes!); expect(container.textContent).toContain('By Manager'); expect(container.textContent).not.toContain('Accepted by Telegram'); expect(container.querySelector('form')).toBeNull();
  expect(Array.from(container.querySelectorAll('button')).some((node) => /Resolve|Mark sent|Retry|Send support response/.test(node.textContent ?? ''))).toBe(false);
});

it('gates acknowledgment on both manager role and server permission while operators can read immutable review notes', async () => {
  session.persona = 'operator_demo'; let current = uncertain; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(current)));
  await act(async () => root.render(renderComposer())); expect(container.querySelector('form')).toBeNull(); expect(container.textContent).toContain('Manager review is required');
  current = acknowledged; await click('Refresh response status'); expect(container.textContent).toContain(acknowledged.review.notes!); expect(container.querySelector('form')).toBeNull();
  session.persona = 'manager_demo'; current = { ...uncertain, review: { ...uncertain.review, canAcknowledge: false, blockedReason: 'NOT_UNCERTAIN' } }; await act(async () => root.render(renderComposer())); expect(container.querySelector('form')).toBeNull();
});

it.each(['accepted', 'failed'] as const)('never offers acknowledgment for a known %s projection', async (status) => {
  const known = { ...uncertain, response: { ...uncertain.response!, status, reasonCode: null }, review: { ...uncertain.review, canAcknowledge: false, blockedReason: 'OUTCOME_KNOWN' } };
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(known))); await act(async () => root.render(renderComposer())); expect(container.querySelector('form')).toBeNull(); expect(container.textContent).not.toContain('Acknowledge investigation');
});

it('holds unknown review payload and key until exact command recovery confirms the saved acknowledgment', async () => {
  let attempts = 0; let current = uncertain;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { if (++attempts === 1) throw new TypeError('lost acknowledgment response'); current = acknowledged; return ok(acknowledged); } return ok(current); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await notes(acknowledged.review.notes!); await submitReview();
  expect(container.textContent).toContain('investigation record is not confirmed'); expect(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true); expect(attempts).toBe(1);
  await click('Refresh response status'); await click('Recover investigation record');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(2); expect(writes[0][1].body).toBe(writes[1][1].body); expect(container.textContent).toContain('Manager reviewed; send outcome still unknown'); expect(container.querySelector('form')).toBeNull();
});

it('retains a committed investigation command after structured INTERNAL_ERROR and recovers the same record', async () => {
  let writes = 0; let acknowledgments = 0; let current = uncertain;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { if (++writes === 1) { acknowledgments++; return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Connection lost after recording the investigation.' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }); } current = acknowledged; return ok(acknowledged); }
    return ok(current);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await notes(acknowledged.review.notes!); await submitReview(); expect(container.textContent).toContain('Recover investigation record');
  await click('Recover investigation record'); const posts = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(posts).toHaveLength(2); expect(posts[0][1].body).toBe(posts[1][1].body); expect(acknowledgments).toBe(1); expect(container.textContent).toContain('Manager reviewed; send outcome still unknown');
});

it('refreshes after acknowledgment so independently arriving accepted proof replaces the uncertain label', async () => {
  let current = uncertain;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { current = accepted; return ok(acknowledged); } return ok(current); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await notes(acknowledged.review.notes!); await submitReview();
  expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).toContain('Manager investigation recorded'); expect(container.textContent).not.toContain('Manager reviewed; send outcome still unknown'); expect(container.querySelector('form')).toBeNull(); expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
});

it('refreshes a conflicted investigation to show terminal proof instead of forcing another acknowledgment', async () => {
  let current = uncertain;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { current = { ...accepted, review: { ...uncertain.review, canAcknowledge: false, blockedReason: 'OUTCOME_KNOWN' } }; return fail('CONFLICT', 'Outcome already known'); } return ok(current); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await notes(acknowledged.review.notes!); await submitReview();
  expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent).not.toContain('Manager reviewed'); expect(container.querySelector('form')).toBeNull(); expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
});

it.each(['persona', 'reply'] as const)('ignores a deferred old-scope acknowledgment after the %s changes', async (change) => {
  let finish: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation((path: string, init: RequestInit) => init.method === 'POST' ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(ok(path.includes('incoming-2') ? { ...uncertain, replyId: 'incoming-2', customerId: 'alex', response: { ...uncertain.response!, replyId: 'incoming-2', customerId: 'alex', text: 'Alex response with an unknown send outcome.' } } : uncertain))); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await notes(acknowledged.review.notes!); await submitReview();
  if (change === 'persona') session.persona = 'operator_demo';
  await act(async () => root.render(change === 'reply' ? renderComposer('incoming-2', 'alex') : renderComposer()));
  await act(async () => finish(ok(acknowledged)));
  expect(container.textContent).not.toContain('Manager reviewed; send outcome still unknown'); expect(container.textContent).not.toContain(acknowledged.review.notes!); expect(button('Refresh response status').disabled).toBe(false);
  if (change === 'persona') expect(container.querySelector('form')).toBeNull(); else expect(container.textContent).toContain('Alex response with an unknown send outcome.');
});
