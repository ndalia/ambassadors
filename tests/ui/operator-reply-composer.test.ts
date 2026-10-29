// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerRepliesPage from '../../src/app/(workspace)/customer-replies/page';
import { OperatorReplyComposer } from '../../src/components/OperatorReplyComposer';
import { getCustomerReplyResponse, sendCustomerReplyResponse } from '../../src/lib/api-client';
import type { CustomerReply, CustomerReplyResponse, CustomerReplyResponseWorkspace } from '../../src/contracts';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }], selectCustomer: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
const reply: CustomerReply = { id: 'incoming-1', customerId: 'maya', customerName: 'Maya Chen', text: 'Can you help with the delayed item?', source: { kind: 'operator_reply', id: 'old-response', referenceId: 'old-incoming' }, status: 'resolved', version: 3, receivedAt: '2026-10-29T05:00:00Z', reviewNotes: 'Delay reviewed.', reviewedBy: 'operator_demo', reviewedAt: '2026-10-29T05:01:00Z' };
const workspace: CustomerReplyResponseWorkspace = { replyId: 'incoming-1', replyVersion: 3, customerId: 'maya', canRespond: true, blockedReason: null, response: null, review: { version: 0, status: 'unreviewed', notes: null, reviewedBy: null, reviewedAt: null, canAcknowledge: false, blockedReason: 'NOT_UNCERTAIN' } };
const response: CustomerReplyResponse = { id: 'response-1', replyId: 'incoming-1', customerId: 'maya', text: 'I checked your order and can help with the next step.', status: 'queued', createdBy: 'operator_demo', createdAt: '2026-10-29T05:02:00Z', updatedAt: '2026-10-29T05:02:00Z', acceptedAt: null, reasonCode: null };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing button ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
function composer() { return container.querySelector('[aria-label="Operator support response"]')!; }
async function enterText(text: string) { await act(async () => { const area = composer().querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text); area.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function submit() { await act(async () => composer().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
function renderComposer(replyId = 'incoming-1', customerId = 'maya') { return createElement(OperatorReplyComposer, { key: session.persona + ':' + customerId + ':' + replyId, replyId, customerId }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('uses exact response endpoints and preserves manual text without caller-selected customer or destination', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok(workspace)); vi.stubGlobal('fetch', fetchMock);
  await getCustomerReplyResponse('incoming/1'); await sendCustomerReplyResponse('incoming/1', { text: '  Hello\nI can help.  ', expectedReplyVersion: 3, idempotencyKey: 'fixed-command' });
  expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/customer-replies/incoming%2F1/response'); expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin', method: 'GET', cache: 'no-store' });
  expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/customer-replies/incoming%2F1/response'); expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ text: '  Hello\nI can help.  ', expectedReplyVersion: 3, idempotencyKey: 'fixed-command' });
});

it('allows a manual response to a resolved incoming turn without resolving, editing context or sending twice', async () => {
  let saved: CustomerReplyResponse | null = null;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/v1/customer-replies?customerId=maya') return ok({ replies: [reply] });
    if (init.method === 'POST') { saved = { ...response, text: JSON.parse(init.body as string).text }; return ok(saved); }
    return ok({ ...workspace, canRespond: !saved, response: saved });
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); await click('Resolved · 1');
  expect(container.textContent).toContain('In reply to · Operator response'); expect(container.textContent).toContain('This reply is resolved.');
  await enterText('   \n '); expect(button('Send support response').disabled).toBe(true);
  const manualText = '  I checked your order.\nHere is how I can help.  '; await enterText(manualText); await submit();
  expect(composer().textContent).toContain('Queued'); expect(composer().querySelector('textarea')).toBeNull(); expect(composer().textContent).not.toContain('Accepted by Telegram');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(1); expect(writes[0][0]).toBe('/api/v1/customer-replies/incoming-1/response'); expect(JSON.parse(writes[0][1].body)).toMatchObject({ text: manualText, expectedReplyVersion: 3 });
  expect(container.textContent).toContain('Resolved · 1'); expect(fetchMock.mock.calls.some((call) => call[0].includes('/context') || call[0].endsWith('/review'))).toBe(false);
});

it('keeps the uncertain enqueue command frozen and recovers with the exact original key and text', async () => {
  let attempts = 0; const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { if (++attempts === 1) throw new TypeError('Connection closed after enqueue'); return ok(response); }
    return ok(workspace);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await enterText(response.text); await submit();
  expect(composer().textContent).toContain('queue result is not confirmed'); expect(composer().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true); expect(attempts).toBe(1);
  await click('Refresh response status'); await click('Recover same request');
  const writes = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(writes).toHaveLength(2); expect(writes[0][1].body).toBe(writes[1][1].body); expect(composer().textContent).toContain('Queued'); expect(composer().textContent).not.toContain('Recover same request');
});

it('recovers a committed enqueue after structured INTERNAL_ERROR with the same command instead of creating another response', async () => {
  let writes = 0; let created = 0;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { if (++writes === 1) { created++; return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Connection lost after enqueue.' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }); } return ok(response); }
    return ok(workspace);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await enterText(response.text); await submit(); expect(composer().textContent).toContain('Recover same request'); expect(composer().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
  await click('Recover same request'); const posts = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(posts).toHaveLength(2); expect(posts[0][1].body).toBe(posts[1][1].body); expect(created).toBe(1); expect(composer().textContent).toContain('Queued');
});

it('finds an enqueued response by polling after a lost HTTP result without another POST', async () => {
  vi.useFakeTimers(); let found = false;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { found = true; throw new TypeError('lost response'); } return ok(found ? { ...workspace, canRespond: false, response } : workspace); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await enterText(response.text); await submit();
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(composer().textContent).toContain('Queued'); expect(composer().querySelector('form')).toBeNull(); expect(composer().textContent).not.toContain('Recover same request'); expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
});

it.each(['failed', 'skipped', 'needs_attention'] as const)('shows the %s outcome with no resend, edit or retry action', async (status) => {
  vi.useFakeTimers(); const saved = { ...response, status, reasonCode: status === 'needs_attention' ? 'LEASE_EXPIRED_AFTER_RESERVATION' : status === 'skipped' ? 'CONTACT_CHANGED' : 'PROVIDER_REJECTED' };
  const fetchMock = vi.fn().mockImplementation(async () => ok({ ...workspace, canRespond: false, response: saved })); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); expect(composer().textContent).toContain(response.text); expect(composer().querySelector('form')).toBeNull(); expect(composer().textContent).not.toMatch(/Recover same request|Send support response/);
  if (status === 'needs_attention') expect(composer().textContent).toContain('will not be sent again automatically');
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); }); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('retains accepted history for a manager while sending is disabled and formats invalid dates safely', async () => {
  session.persona = 'manager_demo';
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok({ ...workspace, canRespond: false, blockedReason: 'TRANSPORT_DISABLED', response: { ...response, status: 'accepted', text: '<script>Do not execute this</script>', createdAt: 'invalid', acceptedAt: '2026-10-29T05:03:00Z' } })));
  await act(async () => root.render(renderComposer())); expect(composer().textContent).toContain('Accepted by Telegram'); expect(composer().textContent).toContain('By Operator'); expect(composer().textContent).not.toContain('By operator_demo'); expect(composer().textContent).toContain('Time not reported'); expect(composer().textContent).not.toContain('Invalid Date'); expect(composer().textContent).toContain('<script>Do not execute this</script>'); expect(composer().querySelector('script')).toBeNull(); expect(composer().querySelector('form')).toBeNull();
});

it('does not show a composer for disabled transport, withdrawn permission or manager-only viewing', async () => {
  let reason = 'TRANSPORT_DISABLED'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok({ ...workspace, canRespond: false, blockedReason: reason })));
  await act(async () => root.render(renderComposer())); expect(composer().textContent).toContain('Support responses are currently disabled.'); expect(composer().querySelector('form')).toBeNull();
  reason = 'CONSENT_WITHDRAWN'; await click('Refresh response status'); expect(composer().textContent).toContain('customer has withdrawn permission');
  session.persona = 'manager_demo'; await act(async () => root.render(renderComposer())); expect(composer().textContent).toContain('Read-only. An Operator'); expect(composer().querySelector('form')).toBeNull();
});

it('ignores a stale selected-reply read and a late enqueue result after persona changes', async () => {
  let finishRead: (value: Response) => void = () => {}; let finishSend: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation((path: string, init: RequestInit) => {
    if (init.method === 'POST') return new Promise<Response>((resolve) => { finishSend = resolve; });
    if (path.includes('incoming-1')) return new Promise<Response>((resolve) => { finishRead = resolve; });
    return Promise.resolve(ok({ ...workspace, replyId: 'incoming-2' }));
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await act(async () => root.render(renderComposer('incoming-2')));
  await act(async () => finishRead(ok({ ...workspace, response: { ...response, text: 'OLD REPLY HISTORY' } })));
  expect(composer().textContent).not.toContain('OLD REPLY HISTORY'); await enterText('Current support response'); await submit();
  session.persona = 'manager_demo'; await act(async () => root.render(renderComposer('incoming-2')));
  await act(async () => finishSend(ok({ ...response, replyId: 'incoming-2', text: 'LATE OLD PERSONA RESULT' })));
  expect(composer().textContent).not.toContain('LATE OLD PERSONA RESULT'); expect(composer().textContent).toContain('Read-only. An Operator'); expect(button('Refresh response status').disabled).toBe(false);
});

it('keeps a CAS-conflicted draft until a fresh status read and never automatically retries its send', async () => {
  let current = workspace; const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => { if (init.method === 'POST') { current = { ...workspace, replyVersion: 4 }; return fail('CONFLICT', 'CONFLICT'); } return ok(current); }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderComposer())); await enterText('Please keep this manual support draft.'); await submit();
  expect(composer().textContent).toContain('Refresh response status before continuing.'); expect(composer().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Please keep this manual support draft.'); expect(button('Send support response').disabled).toBe(true);
  await click('Refresh response status'); expect(button('Send support response').disabled).toBe(false); expect(fetchMock.mock.calls.filter((call) => call[1].method === 'POST')).toHaveLength(1);
  await submit(); const posts = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(JSON.parse(posts[1][1].body).expectedReplyVersion).toBe(4);
});
