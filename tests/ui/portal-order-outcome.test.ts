// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import { closePortalOrderRequest, getPortalOrderRequestOutcome, purchasePortalProduct, purchasePortalRecoveryOffer, type PortalPendingPurchase } from '../../src/lib/client/portal-api';
import { PORTAL_ORDER_JOURNAL_KEY, readPortalOrderJournal, recordPortalOrderRequest } from '../../src/lib/client/portal-order-journal';
import type { ActionReceipt, CustomerRecoveryOffer, PortalOrderRequestOutcome, Product } from '../../src/contracts';
const navigation = vi.hoisted(() => ({ id: 'maya', push: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: navigation.id }), useRouter: () => navigation }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
const product: Product = { id: 'cardigan', name: 'Soft Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal'], priceCents: 6800, isSale: false, imageHint: '' };
const receipt: ActionReceipt = { id: 'receipt-1', runId: 'run-1', productId: product.id, totalCents: 6800, status: 'completed', simulated: true, kind: 'simulated_order', completedAt: '2026-10-29T18:00:00Z' };
const order = { order: { orderId: 'order-1', run: { id: 'run-1', customerId: 'maya', state: 'completed', events: [], task: 'purchase' }, receipt } };
const entry = { customerId: 'maya', productId: product.id, orderKey: 'saved-order-key' };
const consent = { customerId: 'maya', productId: product.id, maxPriceCents: 6800, authorizationToken: 'private-one-time-authority', simulated: true as const, expiresAt: '2026-10-29T20:00:00Z' };
const offer: CustomerRecoveryOffer = { id: 'offer-1', caseId: 'case-1', customerId: 'maya', product, catalogPriceCents: 7556, priceCents: 6800, discountPercent: 10, qty: 1, status: 'approved', version: 2, expiresAt: '2099-01-01T00:00:00Z', originalOrderId: 'original', originalProductName: 'Earlier piece', canPurchase: true, createdAt: '', updatedAt: '' };
let root: Root; let container: HTMLDivElement; let catalog: Product[]; let found: boolean; let loseResponse: boolean; let currentOffer: CustomerRecoveryOffer;
const fetchMock = vi.fn();
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const denied = (code = 'UNAUTHORIZED') => new Response(JSON.stringify({ ok: false, error: { code, message: 'Current request was denied.' } }), { status: 403 });
function outcome(request = entry): PortalOrderRequestOutcome { return { ...request, checkedAt: '2026-10-29T18:30:00Z', closure: null, recordedState: found ? 'completed' : null, current: found ? { orderId: 'order-1', runId: 'run-1', state: 'completed', totalCents: 6800, receipt } : null }; }
async function defaultFetch(path: string, input: RequestInit): Promise<Response> {
  const query = new URL(path, 'http://localhost').searchParams; const id = query.get('customerId') ?? navigation.id;
  if (path === '/api/portal/session') return ok({ customerId: JSON.parse(input.body as string).customerId });
  if (path === '/api/portal/customers') return ok([{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }]);
  if (path === '/api/portal/catalog') return ok(catalog);
  if (path.startsWith('/api/portal/customer?')) return ok({ customer: { id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true, segment: 'loyal' }, notes: 'PRIVATE PROFILE NOTES', revision: 1, feedbackRevision: 0, messagePreference: 'proactive', purchaseHistory: [], recommendations: catalog.map((product) => ({ product, reason: 'A saved match', score: 5 })) });
  if (path.startsWith('/api/portal/recommendation-feedback?')) return ok({ customerId: id, revision: 0, feedback: [] });
  if (path.startsWith('/api/portal/catalog-availability?')) return ok({ customerId: id, checkedAt: '2026-10-29T18:00:00Z', products: catalog.map((product) => ({ productId: product.id, onlineAvailable: true, storeAvailable: true })) });
  if (path.startsWith('/api/portal/recovery-offers?')) return ok({ customerId: id, offers: id === 'maya' ? [currentOffer] : [] });
  if (path.endsWith('/consents')) return ok({ ...consent, customerId: JSON.parse(input.body as string).customerId });
  if (path === '/api/portal/orders') { if (loseResponse) { loseResponse = false; throw new TypeError('Order response lost'); } return ok(order); }
  if (path.startsWith('/api/portal/order-requests?')) return ok(outcome({ customerId: id, productId: query.get('productId')!, orderKey: query.get('orderKey')! }));
  throw new Error('Unexpected ' + path);
}
async function render() { await act(async () => root.render(createElement(CustomerStorefront))); }
function button(text: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent?.trim() === text); if (!found) throw new Error('Missing ' + text + '\n' + container.textContent); return found; }
async function click(text: string) { await act(async () => button(text).click()); }
async function purchase() { await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click()); await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
async function closeDialog() { await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close confirmation"]')!.click()); }
async function reload() { await act(async () => root.unmount()); root = createRoot(container); await render(); }
let restoreStorage = () => {};
function failStorage(method: 'read' | 'write') {
  const original = window.sessionStorage, descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!;
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: method === 'read' ? () => { throw new Error('Storage unavailable'); } : original.getItem.bind(original), setItem: method === 'write' ? () => { throw new Error('Storage unavailable'); } : original.setItem.bind(original) } });
  restoreStorage = () => Object.defineProperty(window, 'sessionStorage', descriptor);
}
const orderPosts = () => fetchMock.mock.calls.filter(([path]) => path === '/api/portal/orders');
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); restoreStorage = () => {}; sessionStorage.clear(); navigation.id = 'maya'; catalog = [structuredClone(product)]; found = true; loseResponse = false; currentOffer = structuredClone(offer);
  fetchMock.mockReset().mockImplementation(defaultFetch); vi.stubGlobal('fetch', fetchMock); vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; }); vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {}); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); restoreStorage(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });

it('retains metadata before a lost order response and reads the saved outcome after a full remount without another order or consent', async () => {
  loseResponse = true; await render(); await purchase();
  const raw = sessionStorage.getItem(PORTAL_ORDER_JOURNAL_KEY)!; const saved = JSON.parse(raw); expect(saved).toHaveLength(1); expect(Object.keys(saved[0]).sort()).toEqual(['customerId', 'orderKey', 'productId']); expect(raw).not.toContain('private-one-time'); expect(raw).not.toContain('PRIVATE PROFILE'); expect(raw).not.toContain('6800');
  await reload(); await click('Check saved outcome'); expect(orderPosts()).toHaveLength(1); expect(fetchMock.mock.calls.filter(([path]) => path.endsWith('/consents'))).toHaveLength(1); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('receipt-1'); expect(readPortalOrderJournal()).toEqual([]);
});
it('keeps an absent or in-flight result blocked and later recognizes a committed outcome with reads only', async () => {
  recordPortalOrderRequest(entry); found = false; let finish!: (response: Response) => void; let defer = true;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.startsWith('/api/portal/order-requests?') && defer ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, input));
  await render(); await click('Check saved outcome'); expect(button('Checking saved outcome…').disabled).toBe(true); expect(button('Confirm new order').disabled).toBe(true);
  defer = false; await act(async () => finish(ok(outcome()))); expect(readPortalOrderJournal()).toEqual([entry]); expect(container.textContent).toContain('does not mean the order failed'); expect(button('Confirm new order').disabled).toBe(true);
  found = true; await click('Check saved outcome'); expect(readPortalOrderJournal()).toEqual([]); expect(orderPosts()).toHaveLength(0); expect(container.querySelector('[aria-label="Recovered order outcome"]')).not.toBeNull();
});
it('checks outcomes after product removal and price changes without persisting names or prices', async () => {
  recordPortalOrderRequest(entry); catalog[0].priceCents = 7200; await render(); expect(container.querySelector('[aria-label="Saved order requests"]')?.textContent).toContain('Soft Cardigan');
  catalog = []; await reload(); expect(container.textContent).toContain('Previously requested item'); await click('Check saved outcome'); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('$68.00'); expect(orderPosts()).toHaveLength(0);
});
it('blocks goodwill checkout for a pending regular product even after the offer version changes', async () => {
  loseResponse = true; await render(); await purchase(); await closeDialog(); currentOffer.version++;
  navigation.id = 'jordan'; await render(); navigation.id = 'maya'; await render(); expect(button('Confirm new order').disabled).toBe(true); expect(container.textContent).toContain('Check the saved outcome of the earlier order'); expect(orderPosts()).toHaveLength(1);
});
it('keeps other customer entries and discards a delayed old-customer result', async () => {
  recordPortalOrderRequest(entry); recordPortalOrderRequest({ customerId: 'jordan', productId: 'other', orderKey: 'jordan-order-key' }); let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.startsWith('/api/portal/order-requests?') ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, input));
  await render(); await click('Check saved outcome'); navigation.id = 'jordan'; await render(); await act(async () => finish(ok(outcome())));
  expect(readPortalOrderJournal()).toHaveLength(2); expect(container.querySelector('[aria-label="Recovered order outcome"]')).toBeNull(); expect(container.querySelector('[aria-label="Saved order requests"]')?.textContent).not.toContain('cardigan');
});
it('retains a request when another portal cookie customer rejects a read, without reopening the session', async () => {
  recordPortalOrderRequest(entry); await render(); const before = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/session').length;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.startsWith('/api/portal/order-requests?') ? denied() : defaultFetch(path, input));
  await click('Check saved outcome'); expect(readPortalOrderJournal()).toEqual([entry]); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/session')).toHaveLength(before); expect(orderPosts()).toHaveLength(0);
});
it.each(['unavailable', 'corrupt'] as const)('fails closed for %s storage without submitting a new order', async (kind) => {
  if (kind === 'corrupt') sessionStorage.setItem(PORTAL_ORDER_JOURNAL_KEY, 'not JSON'); else failStorage('read');
  await render(); expect(container.textContent).toContain('Checkout is paused'); expect(button('Checkout unavailable').disabled).toBe(true); expect(button('Confirm new order').disabled).toBe(true); expect(orderPosts()).toHaveLength(0);
});
it('does not enable a duplicate purchase when removal fails after a known successful result', async () => {
  recordPortalOrderRequest(entry); await render(); failStorage('write');
  await click('Check saved outcome'); expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('Checkout is paused'); expect(button('Confirm new order').disabled).toBe(true); restoreStorage(); expect(readPortalOrderJournal()).toEqual([entry]);
});
it('separates historical needs-human state from the current completed receipt', async () => {
  recordPortalOrderRequest(entry); fetchMock.mockImplementation((path: string, input: RequestInit) => path.startsWith('/api/portal/order-requests?') ? ok({ ...outcome(), recordedState: 'needs_human' }) : defaultFetch(path, input));
  await render(); await click('Check saved outcome'); expect(container.textContent).toContain('Original recorded state: With our team'); expect(container.textContent).toContain('current saved state is Completed');
});
it('synchronously rejects another pending key through the optional callback before either purchase path can POST', async () => {
  recordPortalOrderRequest(entry); const journal = { beforeSubmit: recordPortalOrderRequest, resolved: vi.fn() };
  for (const kind of ['regular', 'goodwill']) { const pending: PortalPendingPurchase = { orderKey: kind + '-new-order', consentKey: kind + '-consent', consent };
    await expect(kind === 'regular' ? purchasePortalProduct('maya', product, true, pending, journal) : purchasePortalRecoveryOffer('maya', offer, true, pending, journal)).rejects.toMatchObject({ code: 'CONFLICT' }); }
  expect(orderPosts()).toHaveLength(0); expect(journal.resolved).not.toHaveBeenCalled(); expect(readPortalOrderJournal()).toEqual([entry]);
});
it('cleans only the originally submitted key on canonical CONSENT_REQUIRED before the helper rotates its attempt keys', async () => {
  fetchMock.mockImplementation((path: string, input: RequestInit) => path === '/api/portal/orders' ? denied('CONSENT_REQUIRED') : defaultFetch(path, input));
  const resolved = vi.fn(); const journal = { beforeSubmit: vi.fn(), resolved }; const pending: PortalPendingPurchase = { consentKey: 'original-consent', orderKey: entry.orderKey, consent };
  await expect(purchasePortalProduct('maya', product, true, pending, journal)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' }); expect(resolved).toHaveBeenCalledWith(entry); expect(pending.orderKey).not.toBe(entry.orderKey);
});
it.each(['product', 'run', 'amount'] as const)('does not resolve journal metadata for a mismatched regular purchase %s proof', async (field) => {
  const changed = { ...receipt, ...(field === 'product' ? { productId: 'other' } : field === 'run' ? { runId: 'other' } : { totalCents: 7200 }) };
  fetchMock.mockImplementation((path: string, input: RequestInit) => path === '/api/portal/orders' ? ok({ ...order, order: { ...order.order, receipt: changed } }) : defaultFetch(path, input));
  const resolved = vi.fn(); await expect(purchasePortalProduct('maya', product, true, { consentKey: 'original-consent', orderKey: entry.orderKey, consent }, { beforeSubmit: vi.fn(), resolved })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' }); expect(resolved).not.toHaveBeenCalled();
});
it.each(['regular', 'goodwill'] as const)('keeps %s metadata when completed IDs are missing or a needs-human result carries a contradictory receipt', async (kind) => {
  const invalidResults = [
    { ...order, order: { ...order.order, run: { ...order.order.run, id: undefined }, receipt: { ...receipt, runId: undefined } } },
    { ...order, order: { ...order.order, run: { ...order.order.run, state: 'needs_human' }, humanCase: { id: 'case-1', customerId: 'maya', productId: product.id, runId: 'run-1' }, receipt: { ...receipt } } },
  ];
  for (const invalid of invalidResults) {
    sessionStorage.clear(); fetchMock.mockImplementation((path: string, input: RequestInit) => path === '/api/portal/orders' ? ok(invalid) : defaultFetch(path, input));
    const resolved = vi.fn(), journal = { beforeSubmit: recordPortalOrderRequest, resolved };
    const pending: PortalPendingPurchase = { consentKey: 'original-consent', orderKey: entry.orderKey, consent };
    await expect(kind === 'regular' ? purchasePortalProduct('maya', product, true, pending, journal) : purchasePortalRecoveryOffer('maya', offer, true, pending, journal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(resolved).not.toHaveBeenCalled(); expect(readPortalOrderJournal()).toEqual([entry]);
  }
});

it.each(['customer', 'product', 'key', 'state', 'receiptId', 'receiptDate', 'receiptKind'] as const)('rejects saved outcome %s mismatches before clearing metadata', async (field) => {
  const result = structuredClone(outcome()); if (field === 'customer') result.customerId = 'jordan'; if (field === 'product') result.productId = 'other'; if (field === 'key') result.orderKey = 'other-key'; if (field === 'state') { result.current!.state = 'needs_human'; result.current!.receipt = null; } if (field === 'receiptId') result.current!.receipt!.id = ''; if (field === 'receiptDate') result.current!.receipt!.completedAt = 'not a date'; if (field === 'receiptKind') (result.current!.receipt as unknown as { kind: string }).kind = 'invented';
  fetchMock.mockResolvedValue(ok(result)); await expect(getPortalOrderRequestOutcome(entry)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

const closure = { id: '12345678-1234-4123-8123-123456789abc', closedAt: '2026-10-29T19:00:00Z' };
function closedOutcome(request = entry): PortalOrderRequestOutcome { return { ...request, checkedAt: '2026-10-29T19:01:00Z', closure, recordedState: null, current: null }; }
function closeInput(input: RequestInit) { const body = JSON.parse(input.body as string); return { customerId: body.customerId, productId: body.productId, orderKey: body.idempotencyKey }; }
const closePosts = () => fetchMock.mock.calls.filter(([path]) => path === '/api/portal/order-requests/close');
it('closes a lost regular checkout with its original key and requires a fresh checkbox, consent and order key', async () => {
  loseResponse = true; await render(); await purchase(); const saved = readPortalOrderJournal()[0]; const firstOrder = JSON.parse(orderPosts()[0][1].body); const firstConsent = fetchMock.mock.calls.find(([path]) => path === '/api/portal/consents')![1].body;
  await closeDialog(); await act(async () => container.querySelector<HTMLInputElement>('[aria-labelledby="recovery-offers-title"] input')!.click());
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(closedOutcome(closeInput(input))) : defaultFetch(path, input));
  await click('Close unrecorded request'); expect(JSON.parse(closePosts()[0][1].body)).toEqual({ customerId: saved.customerId, productId: saved.productId, idempotencyKey: saved.orderKey }); expect(readPortalOrderJournal()).toEqual([]); expect(orderPosts()).toHaveLength(1); expect(container.querySelector('[aria-label="Closed request receipt"]')?.textContent).toContain(closure.id); expect(container.querySelector('[aria-label="Recovered order outcome"]')).toBeNull(); expect(button('Confirm new order').disabled).toBe(true);
  await click('Buy this piece'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(false); expect(button('Confirm order').disabled).toBe(true); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click()); await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(orderPosts()).toHaveLength(2); expect(JSON.parse(orderPosts()[1][1].body).idempotencyKey).not.toBe(firstOrder.idempotencyKey); const consents = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/consents'); expect(consents).toHaveLength(2); expect(JSON.parse(consents[1][1].body).idempotencyKey).not.toBe(JSON.parse(firstConsent).idempotencyKey);
});
it('retires the matching goodwill attempt and old consent after closure before a fresh confirmation', async () => {
  loseResponse = true; await render(); await act(async () => container.querySelector<HTMLInputElement>('[aria-labelledby="recovery-offers-title"] input')!.click()); await click('Confirm new order'); const saved = readPortalOrderJournal()[0]; const oldConsent = fetchMock.mock.calls.find(([path]) => path.includes('/recovery-offers/') && path.endsWith('/consents'))!;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(closedOutcome(closeInput(input))) : defaultFetch(path, input)); await click('Close unrecorded request');
  expect(readPortalOrderJournal()).toEqual([]); expect(container.querySelector<HTMLInputElement>('[aria-labelledby="recovery-offers-title"] input')?.checked).toBe(false); expect(button('Confirm new order').disabled).toBe(true); expect(orderPosts()).toHaveLength(1);
  await act(async () => container.querySelector<HTMLInputElement>('[aria-labelledby="recovery-offers-title"] input')!.click()); await click('Confirm new order'); const consents = fetchMock.mock.calls.filter(([path]) => path.includes('/recovery-offers/') && path.endsWith('/consents')); expect(consents).toHaveLength(2); expect(JSON.parse(consents[1][1].body).idempotencyKey).not.toBe(JSON.parse(oldConsent[1].body).idempotencyKey); expect(JSON.parse(orderPosts()[1][1].body).idempotencyKey).not.toBe(saved.orderKey);
});
it('recovers a lost close response after reload using GET proof without issuing another purchase', async () => {
  recordPortalOrderRequest(entry); await render(); let closed = false;
  fetchMock.mockImplementation((path: string, input: RequestInit) => { if (path.endsWith('/order-requests/close')) { closed = true; throw new TypeError('Close response lost'); } if (closed && path.startsWith('/api/portal/order-requests?')) return ok(closedOutcome()); return defaultFetch(path, input); });
  await click('Close unrecorded request'); expect(readPortalOrderJournal()).toEqual([entry]); expect(button('Confirm new order').disabled).toBe(true); await reload(); await click('Check saved outcome'); expect(readPortalOrderJournal()).toEqual([]); expect(container.textContent).toContain(closure.id); expect(closePosts()).toHaveLength(1); expect(orderPosts()).toHaveLength(0);
});
it.each(['unknown', 'malformed', 'denied'])('keeps %s close blocked and retries only the original saved key', async (kind) => {
  recordPortalOrderRequest(entry); found = false; await render(); let attempts = 0;
  fetchMock.mockImplementation((path: string, input: RequestInit) => { if (path.endsWith('/order-requests/close')) { attempts++; return attempts === 1 ? kind === 'unknown' ? ok(outcome()) : kind === 'malformed' ? ok({ ...closedOutcome(), closure: { id: closure.id } }) : denied() : ok(closedOutcome()); } return defaultFetch(path, input); });
  await click('Close unrecorded request'); expect(readPortalOrderJournal()).toEqual([entry]); expect(button('Confirm new order').disabled).toBe(true); await click('Close unrecorded request'); expect(readPortalOrderJournal()).toEqual([]); expect(closePosts().map(([, input]) => JSON.parse(input.body).idempotencyKey)).toEqual([entry.orderKey, entry.orderKey]); expect(orderPosts()).toHaveLength(0);
});
it('returns a known order from close without a cancellation or closure claim', async () => {
  recordPortalOrderRequest(entry); await render(); fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(outcome()) : defaultFetch(path, input)); await click('Close unrecorded request'); expect(readPortalOrderJournal()).toEqual([]); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('receipt-1'); expect(container.querySelector('[aria-label="Closed request receipt"]')).toBeNull(); expect(orderPosts()).toHaveLength(0);
});
it('preserves the exact journal and blocks checkout when verified closure cannot be removed from storage', async () => {
  recordPortalOrderRequest(entry); await render(); failStorage('write'); fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(closedOutcome()) : defaultFetch(path, input)); await click('Close unrecorded request'); expect(container.textContent).toContain(closure.id); expect(container.textContent).toContain('Checkout is paused'); expect(button('Confirm new order').disabled).toBe(true); restoreStorage(); expect(readPortalOrderJournal()).toEqual([entry]);
});
it('ignores deferred closure after a customer switch and keeps unrelated saved entries', async () => {
  recordPortalOrderRequest(entry); recordPortalOrderRequest({ customerId: 'jordan', productId: 'other', orderKey: 'jordan-order-key' }); let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, input)); await act(async () => root.render(createElement(StrictMode, null, createElement(CustomerStorefront)))); await click('Close unrecorded request'); navigation.id = 'jordan'; await render(); await act(async () => finish(ok(closedOutcome()))); expect(readPortalOrderJournal()).toHaveLength(2); expect(container.querySelector('[aria-label="Closed request receipt"]')).toBeNull(); expect(closePosts()).toHaveLength(1);
});

it.each(['missingClosure', 'badId', 'badTime', 'ownOrder', 'customer', 'product', 'key'] as const)('rejects inconsistent close proof %s in both outcome helpers', async (field) => {
  const result = structuredClone(closedOutcome()) as unknown as Record<string, unknown>;
  if (field === 'missingClosure') delete result.closure;
  if (field === 'badId') result.closure = { ...closure, id: 'not-a-uuid' };
  if (field === 'badTime') result.closure = { ...closure, closedAt: 'invalid' };
  if (field === 'ownOrder') { result.recordedState = 'completed'; result.current = outcome().current; }
  if (field === 'customer') result.customerId = 'jordan'; if (field === 'product') result.productId = 'other'; if (field === 'key') result.orderKey = 'changed-key';
  fetchMock.mockImplementation(async () => ok(result)); await expect(getPortalOrderRequestOutcome(entry)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' }); await expect(closePortalOrderRequest(entry)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
it('supports closure from the saved product dialog without placing another order', async () => {
  loseResponse = true; await render(); await purchase(); const saved = readPortalOrderJournal()[0]; fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(closedOutcome(closeInput(input))) : defaultFetch(path, input)); expect(container.querySelector('dialog')?.textContent).toContain('Close unrecorded request'); await click('Close unrecorded request'); expect(container.querySelector('dialog')).toBeNull(); expect(readPortalOrderJournal()).toEqual([]); expect(orderPosts()).toHaveLength(1); expect(JSON.parse(closePosts()[0][1].body).idempotencyKey).toBe(saved.orderKey);
});
it('permits explicit closure for a product removed from the catalog without submitting a new checkout', async () => {
  recordPortalOrderRequest(entry); catalog = []; await render(); fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/order-requests/close') ? ok(closedOutcome()) : defaultFetch(path, input)); await click('Close unrecorded request'); expect(container.querySelector('[aria-label="Closed request receipt"]')?.textContent).toContain('Previously requested item'); expect(readPortalOrderJournal()).toEqual([]); expect(orderPosts()).toHaveLength(0);
});

it.each(['close', 'read'] as const)('preserves another product confirmation when a deferred %s completes', async (operation) => {
  recordPortalOrderRequest(entry); catalog.push({ ...product, id: 'hat', name: 'Wool Hat' }); let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, input: RequestInit) => (operation === 'close' ? path.endsWith('/order-requests/close') : path.startsWith('/api/portal/order-requests?')) ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, input));
  await render(); await click(operation === 'close' ? 'Close unrecorded request' : 'Check saved outcome'); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click()); expect(container.querySelector('dialog')?.textContent).toContain('Wool Hat');
  await act(async () => finish(ok(closedOutcome()))); expect(readPortalOrderJournal()).toEqual([]); expect(container.querySelector('dialog')?.textContent).toContain('Wool Hat'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true); expect(button('Confirm order').disabled).toBe(false); expect(orderPosts()).toHaveLength(0);
});
it('preserves another product completed receipt when a deferred closure completes', async () => {
  recordPortalOrderRequest(entry); catalog.push({ ...product, id: 'hat', name: 'Wool Hat' }); let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, input: RequestInit) => {
    if (path.endsWith('/order-requests/close')) return new Promise<Response>((resolve) => { finish = resolve; });
    if (path === '/api/portal/consents') return ok({ ...consent, productId: 'hat' });
    if (path === '/api/portal/orders') return ok({ order: { ...order.order, orderId: 'hat-order', receipt: { ...receipt, id: 'hat-receipt', productId: 'hat' } } });
    return defaultFetch(path, input);
  });
  await render(); await click('Close unrecorded request'); await purchase(); expect(container.querySelector('.shop-order-result')?.textContent).toContain('hat-receipt'); await act(async () => finish(ok(closedOutcome()))); expect(container.querySelector('.shop-order-result')?.textContent).toContain('hat-receipt'); expect(container.querySelector('.shop-order-result')?.textContent).toContain('hat-order'); expect(orderPosts()).toHaveLength(1); expect(readPortalOrderJournal()).toEqual([]);
});
