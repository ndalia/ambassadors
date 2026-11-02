// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerRepliesPage from '../../src/app/(workspace)/customer-replies/page';
import { getCustomerReplies, reviewCustomerReply } from '../../src/lib/api-client';
import type { CustomerReply } from '../../src/contracts';

const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'operator_demo' as string | null, selectedCustomerId: 'maya', customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'alex', name: 'Alex Rivera' }], selectCustomer: vi.fn() }));
const outbound = vi.hoisted(() => ({ mounted: vi.fn() }));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => new URLSearchParams() }));
vi.mock('../../src/components/OperatorReplyComposer', () => ({ OperatorReplyComposer: () => { outbound.mounted(); return createElement('button', null, 'LOCAL OUTBOUND REPLY'); } }));
const reply: CustomerReply = { id: 'reply-1', customerId: 'maya', customerName: 'Maya Chen', text: 'I like this cream layer, but can you suggest a lighter fabric?', source: { kind: 'product_card', id: 'receipt-1', referenceId: 'task-1' }, status: 'open', version: 1, receivedAt: '2026-10-29T04:00:00Z', reviewNotes: null, reviewedBy: null, reviewedAt: null };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing button ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
async function enterNotes(text: string) { await act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text); area.dispatchEvent(new Event('input', { bubbles: true })); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.authMode = 'local-demo'; outbound.mounted.mockClear(); session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; session.selectCustomer.mockResolvedValue(true); navigation.push.mockReset();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); session.selectCustomer.mockReset(); });

it('encodes reply endpoints and sends only the explicit versioned review payload', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok({ replies: [] })); vi.stubGlobal('fetch', fetchMock);
  await getCustomerReplies('alex/other?');
  expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/customer-replies?customerId=alex%2Fother%3F');
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  await reviewCustomerReply('reply/1', { status: 'reviewed', notes: 'Customer asked about a lighter fabric.', expectedVersion: 2, idempotencyKey: 'same-review' });
  expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/customer-replies/reply%2F1/review');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ status: 'reviewed', notes: 'Customer asked about a lighter fabric.', expectedVersion: 2, idempotencyKey: 'same-review' });
});

it('renders untrusted reply text safely and hands off exact customer context without saving it', async () => {
  const unsafeReply = { ...reply, text: '<img src=x onerror=alert(1)> Please show a lighter fabric.' };
  const fetchMock = vi.fn().mockResolvedValue(ok({ replies: [unsafeReply] })); vi.stubGlobal('fetch', fetchMock);
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.textContent).toContain(unsafeReply.text); expect(container.querySelector('img')).toBeNull();
  expect(outbound.mounted).toHaveBeenCalled();
  expect(container.textContent).toContain('Product card'); expect(container.textContent).toContain('Receipt receipt-1');
  await click('Copy reply'); expect(clipboard.writeText).toHaveBeenCalledWith(unsafeReply.text);
  await click('Open customer context'); expect(session.selectCustomer).toHaveBeenCalledWith('maya'); expect(navigation.push).toHaveBeenCalledWith('/customers');
  expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('keeps manager view read-only and resolved replies terminal', async () => {
  session.persona = 'manager_demo';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ replies: [reply, { ...reply, id: 'resolved-1', status: 'resolved', reviewedBy: 'operator_demo', reviewedAt: '2026-10-29T04:30:00Z', reviewNotes: 'Customer preference was reviewed separately.' }] })));
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.querySelector('form')).toBeNull(); expect(container.textContent).toContain('Read-only. Switch to Operator');
  await click('Resolved · 1'); expect(container.textContent).toContain('This reply is resolved.'); expect(container.textContent).toContain('Customer preference was reviewed separately.'); expect(container.textContent).toContain('Last review · Operator'); expect(container.querySelector('form')).toBeNull();
});

it('discards a previous customer read after the selected customer changes', async () => {
  let finishMaya: (value: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn().mockImplementation((path: string) => path.includes('customerId=maya') ? new Promise<Response>((resolve) => { finishMaya = resolve; }) : Promise.resolve(ok({ replies: [{ ...reply, id: 'alex-reply', customerId: 'alex', customerName: 'Alex Rivera', text: 'I need a technical olive layer.' }] }))));
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  session.selectedCustomerId = 'alex'; await act(async () => root.render(createElement(CustomerRepliesPage)));
  await act(async () => finishMaya(ok({ replies: [reply] })));
  expect(container.textContent).toContain('I need a technical olive layer.'); expect(container.textContent).not.toContain(reply.text);
});

it('discards a deferred operator mutation after switching personas and does not leave the new inbox busy', async () => {
  let finishReview: (value: Response) => void = () => {};
  const fetchMock = vi.fn().mockImplementation((_path: string, init: RequestInit) => init.method === 'POST' ? new Promise<Response>((resolve) => { finishReview = resolve; }) : Promise.resolve(ok({ replies: [reply] }))); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); await enterNotes('Reviewed the request for a lighter fabric.'); await click('Mark reviewed');
  expect(container.textContent).toContain('Saving review…');
  session.persona = 'manager_demo'; await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.querySelector('form')).toBeNull(); expect(button('Refresh replies').disabled).toBe(false);
  await act(async () => finishReview(ok({ ...reply, status: 'reviewed', version: 2, reviewNotes: 'Reviewed the request for a lighter fabric.' })));
  expect(container.textContent).not.toContain('Your review is recorded'); expect(container.textContent).toContain('Open · 1');
  session.persona = 'operator_demo'; await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(button('Refresh replies').disabled).toBe(false); expect(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
});

it('holds a lost-response review payload and reuses its idempotency key until the outcome is recovered', async () => {
  let writes = 0;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method !== 'POST') return ok({ replies: [reply] });
    if (++writes === 1) throw new TypeError('Connection closed after server commit');
    return ok({ ...reply, status: 'resolved', version: 2, reviewNotes: 'Customer request handled with context review.', reviewedBy: 'operator_demo', reviewedAt: '2026-10-29T04:40:00Z' });
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); await enterNotes('Customer request handled with context review.'); await click('Resolve reply');
  expect(container.textContent).toContain('outcome is not confirmed'); expect(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
  expect(writes).toBe(1); await click('Refresh replies'); await click('Retry same review');
  const posts = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(posts).toHaveLength(2); expect(posts[0][1].body).toBe(posts[1][1].body);
  expect(container.textContent).toContain('Reply resolved. Your review is recorded.'); expect(container.textContent).toContain('This reply is resolved.'); expect(container.querySelector('form')).toBeNull();
});

it('requires explicit refresh after CAS conflict and uses the newly loaded version for a new review', async () => {
  let current = reply;
  const fetchMock = vi.fn().mockImplementation(async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') { current = { ...reply, version: 2, status: 'reviewed', reviewNotes: 'Another operator reviewed this message.' }; return fail('CONFLICT', 'This reply changed.'); }
    return ok({ replies: [current] });
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); await enterNotes('Reviewed the customer request in context.'); await click('Mark reviewed');
  expect(container.textContent).toContain('Refresh replies before making another review.'); expect(button('Mark reviewed').disabled).toBe(true);
  await click('Refresh replies'); await click('Reviewed · 1'); expect(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
  await click('Resolve reply'); const posts = fetchMock.mock.calls.filter((call) => call[1].method === 'POST'); expect(posts).toHaveLength(2);
  expect(JSON.parse(posts[0][1].body).expectedVersion).toBe(1); expect(JSON.parse(posts[1][1].body).expectedVersion).toBe(2); expect(JSON.parse(posts[0][1].body).idempotencyKey).not.toBe(JSON.parse(posts[1][1].body).idempotencyKey);
});

it('shows an unavailable state without background requests when reply intake is disabled', async () => {
  vi.useFakeTimers(); const fetchMock = vi.fn().mockResolvedValue(fail('NOT_CONFIGURED', 'Replies are disabled.')); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage))); const count = fetchMock.mock.calls.length;
  expect(container.textContent).toContain('Customer replies are not enabled'); expect(container.querySelector('form')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(count);
});

it('explains how Telegram replies identify the customer when the inbox is empty', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok({ replies: [] })));
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.textContent).toContain('In Telegram, use Reply on a message from your Ambassador.');
  expect(container.textContent).toContain('a new unthreaded message is not assigned');
});

it('labels replies to merchant purchase confirmations without conflating their source with checkout', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ replies: [{ ...reply, source: { kind: 'merchant_order_confirmation', id: 'merchant-confirmation', referenceId: 'merchant-fact' } }] })));
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.textContent).toContain('Merchant purchase confirmation'); expect(container.textContent).toContain('Receipt merchant-confirmation');
});

it.each([{ kind: 'shipment_delay_update', label: 'Shipment delay update', referenceId: 'recovery-case-1' }, { kind: 'merchant_shipment_delay_update', label: 'Merchant shipment update', referenceId: 'merchant-delay-1' }] as const)('labels $kind with its exact accepted receipt and source reference', async ({ kind, label, referenceId }) => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ replies: [{ ...reply, source: { kind, id: 'delay-delivery-1', referenceId } }] })); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.textContent).toContain('In reply to · ' + label); expect(container.textContent).toContain('Receipt delay-delivery-1'); expect(container.textContent).toContain('Reference ' + referenceId); expect(container.textContent).not.toContain('Shipment recovery offer');
  expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('keeps hosted incoming review and shared context entry while never mounting outbound response actions', async () => {
  session.authMode = 'supabase'; let current = reply;
  const fetchMock = vi.fn().mockImplementation(async (path: string, input: RequestInit) => {
    if (path === '/api/v1/customer-replies?customerId=maya') return ok({ replies: [current] });
    if (path === '/api/v1/customer-replies/reply-1/review') { current = { ...current, status: 'reviewed', version: 2, reviewedBy: 'operator_demo', reviewedAt: '2026-11-02T00:00:00Z', reviewNotes: JSON.parse(input.body as string).notes }; return ok(current); }
    throw new Error('Unexpected hosted inbox call ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomerRepliesPage)));
  expect(container.textContent).toContain(reply.text); expect(button('Use reply in customer context')).toBeDefined(); expect(outbound.mounted).not.toHaveBeenCalled();
  expect(container.querySelector('a[href="/customer-replies/queue"]')).toBeNull();
  await enterNotes('Reviewed the saved incoming customer message.'); await click('Mark reviewed');
  expect(container.textContent).toContain('Reply reviewed. Your review is recorded.'); expect(button('Resolve reply')).toBeDefined(); expect(outbound.mounted).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls.some(([path]) => path.includes('/response') || path.includes('/agent/'))).toBe(false);
});
