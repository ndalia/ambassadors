// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { PortalOrderHistory } from '../../src/components/PortalOrderHistory';
import { getPortalOrderHistory } from '../../src/lib/client/portal-api';
import { advanceBrowserSessionRevision } from '../../src/lib/api-client';
import type { PortalOrderHistoryPage as History } from '../../src/contracts/portal-order-history';
const pending: History = { customerId: 'maya', asOf: '2026-10-29T22:00:00Z', limit: 20, total: 1, nextCursor: null, orders: [{ orderId: 'order-1', runId: 'run-1', productId: 'denim', productName: 'Wide Leg Denim', quantity: 1, totalCents: 8900, state: 'needs_human', requestedAt: '2026-10-29T21:00:00Z', receipt: null }] };
const completed: History = { ...pending, orders: [{ ...pending.orders[0], state: 'completed', receipt: { id: 'receipt-1', runId: 'run-1', productId: 'denim', totalCents: 8900, status: 'completed', simulated: true, kind: 'simulated_store_fulfillment', completedAt: '2026-10-29T21:30:00Z' } }] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let container: HTMLDivElement;
const render = (customerId = 'maya') => act(async () => root.render(createElement(StrictMode, null, createElement(PortalOrderHistory, { customerId }))));
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); sessionStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); sessionStorage.clear(); });
it('retains server-backed pending orders across remount with an empty journal using GET-only reads', async () => {
  const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => ok(pending)); vi.stubGlobal('fetch', fetchMock); await render(); expect(container.textContent).toContain('With our team'); expect(container.textContent).toContain('order-1'); expect(container.textContent).toContain('$89.00'); expect(container.textContent).toContain('Quantity 1'); expect(container.textContent).toContain('Requested'); expect(container.textContent).toContain('do not track shipment or delivery'); expect(sessionStorage.length).toBe(0);
  await act(async () => root.unmount()); root = createRoot(container); await render(); expect(container.textContent).toContain('With our team'); expect(container.querySelectorAll('article')).toHaveLength(1); expect(fetchMock.mock.calls.every(([path, init]) => path === '/api/portal/order-history/page?customerId=maya&limit=20' && init.method === 'GET')).toBe(true); expect(container.querySelector('button')).toBeNull();
});
it('refreshes the same order into a verified completed receipt without duplicating it or invoking a workflow', async () => {
  let current = pending; const fetchMock = vi.fn(async () => ok(current)); vi.stubGlobal('fetch', fetchMock); await render(); current = completed; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelectorAll('article')).toHaveLength(1); expect(container.textContent).toContain('Completed'); expect(container.textContent).toContain('Store fulfillment receipt'); expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('Store fulfillment receipt'); expect(container.textContent).not.toContain('With our team');
});
it('distinguishes verified empty and unavailable results and labels a retained historical snapshot', async () => {
  let response = () => ok({ ...pending, total: 0, orders: [] }); vi.stubGlobal('fetch', vi.fn(async () => response())); await render(); expect(container.textContent).toContain('No Ambassadors order requests are recorded yet.'); response = () => ok(pending); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); response = () => new Response('unavailable', { status: 503 }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('Showing a historical snapshot'); expect(container.textContent).toContain('order-1'); expect(container.textContent).not.toContain('No Ambassadors order requests'); await render('jordan'); expect(container.textContent).toContain('No verified order history'); expect(container.textContent).not.toContain('order-1');
});
it('discards late StrictMode, previous-customer and unmounted reads and never overlaps polling', async () => {
  const responses: Array<(response: Response) => void> = []; const fetchMock = vi.fn(() => new Promise<Response>((resolve) => responses.push(resolve))); vi.stubGlobal('fetch', fetchMock); await render(); expect(fetchMock).toHaveBeenCalledTimes(2); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(2); await render('jordan'); await act(async () => { responses[0](ok(pending)); responses[1](ok(pending)); }); expect(container.textContent).not.toContain('order-1'); await act(async () => { responses[2](ok(pending)); responses[3](ok({ ...pending, customerId: 'jordan', total: 0, orders: [] })); }); expect(container.textContent).toContain('No Ambassadors order requests'); await act(async () => root.render(null)); const count = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(count);
});
it('skips hidden polling and resumes visible reads without a session mutation', async () => {
  const fetchMock = vi.fn(async () => ok(pending)); vi.stubGlobal('fetch', fetchMock); await render(); const count = fetchMock.mock.calls.length; Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(count); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(fetchMock).toHaveBeenCalledTimes(count + 1);
});
it('renders current missing product labels and bounded counts without response extras or merchant identifiers', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...pending, orders: [{ ...pending.orders[0], productName: null, orderKey: 'PRIVATE KEY', authorizationToken: 'PRIVATE TOKEN', externalOrderId: 'PRIVATE MERCHANT' }] }))); await render(); expect(container.textContent).toContain('Previously requested item'); expect(container.textContent).toContain('Showing 1 newest of 1'); expect(container.textContent).not.toContain('PRIVATE');
});
it.each(['customer', 'limit', 'total', 'missingOrder', 'duplicate', 'state', 'quantity', 'totalCents', 'requestedAt', 'productName', 'missingReceipt', 'receiptScope', 'receiptTotal', 'receiptStatus', 'receiptDate', 'prematureReceipt'] as const)('fails closed for malformed history %s', async (field) => {
  const data = structuredClone(completed);
  if (field === 'customer') data.customerId = 'jordan'; if (field === 'limit') (data as unknown as { limit: number }).limit = 21; if (field === 'total') data.total = -1; if (field === 'missingOrder') data.orders = []; if (field === 'duplicate') { data.orders.push(structuredClone(data.orders[0])); data.total = 2; }
  if (field === 'state') (data.orders[0] as unknown as { state: string }).state = 'delivered'; if (field === 'quantity') data.orders[0].quantity = 0; if (field === 'totalCents') data.orders[0].totalCents = 1.5; if (field === 'requestedAt') data.orders[0].requestedAt = 'unknown'; if (field === 'productName') (data.orders[0] as unknown as { productName?: string }).productName = undefined;
  if (field === 'missingReceipt') data.orders[0].receipt = null; if (field === 'receiptScope') data.orders[0].receipt!.productId = 'other'; if (field === 'receiptTotal') data.orders[0].receipt!.totalCents = 8800; if (field === 'receiptStatus') data.orders[0].receipt!.status = 'human_required'; if (field === 'receiptDate') data.orders[0].receipt!.completedAt = 'unknown'; if (field === 'prematureReceipt') data.orders[0].state = 'needs_human';
  vi.stubGlobal('fetch', vi.fn(async () => ok(data))); await expect(getPortalOrderHistory('maya')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' }); await render(); expect(container.textContent).toContain('No verified order history'); expect(container.querySelector('article')).toBeNull();
});

it.each(['Long product label '.repeat(15), '', '   '])('accepts contract-valid product name labels without hiding valid orders', async (productName) => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...pending, orders: [{ ...pending.orders[0], productName }] }))); await render(); expect(container.textContent).toContain('order-1'); expect(container.textContent).toContain('With our team'); expect(container.textContent).not.toContain('unavailable'); expect(container.querySelector('h3')?.textContent).toBe(productName.trim() || 'Previously requested item');
});

it('traverses older requests with a cursor and returns to newest without mixing pages', async () => {
  const newest: History = { ...pending, total: 21, nextCursor: 'b2xkZXI', orders: Array.from({ length: 20 }, (_, i) => ({ ...pending.orders[0], orderId: `newest-${i}`, runId: `newest-run-${i}` })) };
  const older: History = { ...pending, total: 21, nextCursor: null, orders: [{ ...pending.orders[0], orderId: 'oldest-request' }] };
  let olderUnavailable = false;
  const fetchMock = vi.fn(async (path: string) => path.includes('cursor=b2xkZXI') && olderUnavailable ? new Response('offline', { status: 503 }) : ok(path.includes('cursor=b2xkZXI') ? older : newest));
  vi.stubGlobal('fetch', fetchMock);
  await render();
  expect(container.querySelectorAll('article')).toHaveLength(20);
  const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent === label)!;
  await act(async () => button('Older requests').click());
  expect(container.querySelectorAll('article')).toHaveLength(1);
  expect(container.textContent).toContain('oldest-request');
  expect(container.textContent).not.toContain('newest-0');
  expect(button('Older requests').disabled).toBe(true);
  await act(async () => button('Newer requests').click());
  expect(container.querySelectorAll('article')).toHaveLength(20);
  expect(container.textContent).not.toContain('oldest-request');
  olderUnavailable = true;
  await act(async () => button('Older requests').click());
  expect(container.textContent).toContain('No verified order history');
  expect(button('Newer requests').disabled).toBe(false);
  await act(async () => button('Newer requests').click());
  expect(container.querySelectorAll('article')).toHaveLength(20);
  expect(fetchMock.mock.calls.every(([path]) => path.startsWith('/api/portal/order-history/page?customerId=maya&limit=20'))).toBe(true);
});

it.each([undefined, '', 'invalid cursor!'])('rejects an unverifiable history page cursor %s', async (nextCursor) => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...pending, nextCursor })));
  await render();
  expect(container.textContent).toContain('No verified order history');
  expect(container.querySelector('article')).toBeNull();
});

it('does not publish a successful order read after the browser session changes', async () => {
  const responses: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => responses.push(resolve))));
  await render();
  advanceBrowserSessionRevision();
  await act(async () => responses.forEach(resolve => resolve(ok(pending))));
  expect(container.querySelector('article')).toBeNull();
  expect(container.textContent).toContain('No verified order history');
});
