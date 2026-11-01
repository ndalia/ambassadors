// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CatalogPage from '../../src/app/(workspace)/catalog/page';
import { MerchantStockWorkspace } from '../../src/components/MerchantStockWorkspace';
import type { StockLocation, ZapierStockAdjustmentReceipt, ZapierStockSource } from '../../src/contracts';
const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'manager_demo' as string | null, selectedCustomerId: 'maya' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/StockIngressDiagnosticsPanel', () => ({ StockIngressDiagnosticsPanel: () => null }));
vi.mock('../../src/components/MerchantCatalogWorkspace', () => ({ MerchantCatalogWorkspace: () => null }));
const receipt = (id: string, patch: Partial<ZapierStockAdjustmentReceipt> = {}): ZapierStockAdjustmentReceipt => ({ id, eventId: 'movement-' + id, productId: 'jacket/olive', locationId: 'ONLINE', status: 'applied', reason: null, adjustment: 3, expectedRevision: 4, revision: 5, quantityBefore: 7, quantityAfter: 10, occurredAt: '2026-10-29T18:00:00Z', receivedAt: '2026-10-29T18:01:00Z', appliedAt: '2026-10-29T18:01:00Z', ...patch });
const original: ZapierStockSource = { enabled: true, configured: true, endpoint: '/api/integrations/zapier/stock-adjustments', revisionEndpointTemplate: '/api/integrations/zapier/stock/{productId}/{locationId}/revision', rows: [{ productId: 'jacket/olive', productName: 'Olive Jacket', locationId: 'ONLINE', quantity: 10, revision: 5, lastSourceAt: '2026-10-29T18:00:00Z' }, { productId: 'jacket/olive', productName: 'Olive Jacket', locationId: 'SF-STORE', quantity: 0, revision: 2, lastSourceAt: null }], total: 2, limit: 400, receipts: [receipt('restock'), receipt('removal', { locationId: 'SF-STORE', adjustment: -2, quantityBefore: 2, quantityAfter: 0, expectedRevision: 1, revision: 2 }), ...(['REVISION_MISMATCH', 'EVENT_TIME_IN_FUTURE', 'INSUFFICIENT_STOCK', 'QUANTITY_LIMIT'] as const).map((reason) => receipt(reason, { status: 'conflict', reason, quantityAfter: 7, appliedAt: null }))] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let container: HTMLDivElement; let source: ZapierStockSource; const fetchMock = vi.fn();
async function render() { await act(async () => root.render(createElement(CatalogPage))); }
async function click(label: string) { await act(async () => { const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label); if (!button) throw new Error('Missing ' + label); button.click(); }); }
async function select(locationId: StockLocation = 'ONLINE') { await act(async () => { const field = container.querySelector<HTMLSelectElement>('[aria-label="Product and location for stock mapping"]')!; field.value = JSON.stringify(['jacket/olive', locationId]); field.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.authMode = 'local-demo'; session.persona = 'manager_demo'; session.selectedCustomerId = 'maya'; source = structuredClone(original); fetchMock.mockReset(); fetchMock.mockImplementation(() => ok(source)); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shows canonical quantity by exact product/location and separate immutable movement outcomes', async () => {
  await render(); expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/stock-source'); expect(container.textContent).toContain('Stock by location');
  const table = container.querySelector('table')!; expect(table.querySelectorAll('tbody tr')).toHaveLength(2); expect(table.textContent).toContain('Online'); expect(table.textContent).toContain('San Francisco store'); expect(table.textContent).toContain('Out of stock'); expect(table.textContent).toContain('Revision 5'); expect(table.textContent).toContain('No stock movement recorded');
  expect(container.textContent).toContain('Showing 2 matching of 2 loaded product/location mappings · 2 total'); expect(container.textContent).toContain('Applied stock movement'); expect(container.textContent).toContain('Requested movement+3'); expect(container.textContent).toContain('Requested movement-2'); expect(container.textContent).toContain('Recorded before → after7 → 10'); expect(container.textContent).toContain('Conflict · stock unchanged');
  expect(container.textContent).toContain('Purchases also advance'); expect(container.textContent).toContain('movement time is too far'); expect(container.textContent).toContain('below zero'); expect(container.textContent).toContain('exceed the supported'); expect(container.textContent).toContain('Never blindly retry a stock adjustment'); expect(container.textContent).not.toContain('Ignored stale');
  expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true); expect(container.querySelector('input[type=number], textarea')).toBeNull();
});
it('provides a keyboard-focusable wide stock table', async () => {
  await render(); const region = container.querySelector<HTMLDivElement>('[role="region"][aria-label="Current stock by product and location"]')!;
  expect(region.tabIndex).toBe(0); region.focus(); expect(document.activeElement).toBe(region); expect(region.querySelector('thead')?.textContent).toContain('Inventory revision');
});
it('prepares the exact manager mapping and signed movement template without stock replacement or secrets', async () => {
  fetchMock.mockImplementation(() => ok({ ...source, token: 'DO_NOT_RENDER_TOKEN', secret: 'DO_NOT_COPY_SECRET' })); const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  await render(); expect(container.querySelector('pre')).toBeNull(); await select('SF-STORE');
  expect(container.textContent).toContain('/api/integrations/zapier/stock/jacket%2Folive/SF-STORE/revision'); expect(container.textContent).toContain('Do not send an absolute stock count');
  await click('Copy stock product ID'); expect(clipboard.writeText).toHaveBeenLastCalledWith('jacket/olive'); await click('Copy stock location ID'); expect(clipboard.writeText).toHaveBeenLastCalledWith('SF-STORE');
  await click('Copy stock event template'); const text = clipboard.writeText.mock.calls.at(-1)![0]; const sample = JSON.parse(text); expect(sample).toMatchObject({ productId: 'jacket/olive', locationId: 'SF-STORE', expectedRevision: 2, adjustment: '<signed nonzero integer: positive adds, negative removes>' }); expect(Object.keys(sample).sort()).toEqual(['adjustment', 'eventId', 'expectedRevision', 'locationId', 'occurredAt', 'productId']); expect(text).not.toContain('quantity'); expect(text).not.toContain('DO_NOT'); expect(container.textContent).not.toContain('DO_NOT');
});
it('refreshes canonical quantity and inventory revision without losing the selected mapping or scoping to a customer', async () => {
  await render(); await select(); session.selectedCustomerId = 'jordan'; await render(); expect(fetchMock).toHaveBeenCalledTimes(1);
  source.rows[0].quantity = 9; source.rows[0].revision = 6; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('available 9 · inventory revision 6'); expect(JSON.parse(container.querySelector('pre')!.textContent!)).toMatchObject({ locationId: 'ONLINE', expectedRevision: 6 }); expect(fetchMock.mock.calls.every(([path]) => path === '/api/v1/stock-source')).toBe(true);
});
it('keeps operators read-only and makes disabled stock ingest independent of readable quantities', async () => {
  session.persona = 'operator_demo'; source.enabled = false; await render(); expect(container.textContent).toContain('Stock movements disabled'); expect(container.textContent).toContain('Olive Jacket'); expect(container.textContent).toContain('Applied stock movement'); expect(container.querySelector('[aria-label="Product and location for stock mapping"]')).toBeNull(); expect(container.textContent).not.toContain(source.endpoint); expect(container.textContent).not.toContain('Bearer token');
  source.enabled = true; source.configured = false; await click('Refresh stock'); expect(container.textContent).toContain('Stock configuration required'); expect(container.textContent).not.toContain('Stock movements enabled');
  session.persona = 'maya'; await render(); expect(container.querySelector('[aria-label="Merchant stock source"]')).toBeNull();
});
it('drops late role reads and preserves the last successful snapshot after connectivity failure', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok({ ...source, rows: [], receipts: [], total: 0 })); await render(); session.persona = 'operator_demo'; await render(); await act(async () => finish(ok(source))); expect(container.textContent).not.toContain('Olive Jacket'); expect(container.textContent).not.toContain(source.endpoint);
  fetchMock.mockImplementation(() => ok(source)); await click('Refresh stock'); fetchMock.mockRejectedValue(new TypeError('offline')); await click('Refresh stock'); expect(container.textContent).toContain('last successful stock snapshot'); expect(container.textContent).toContain('Olive Jacket');
});
it('replaces a discarded StrictMode first read immediately without overlap', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok(source)); await act(async () => root.render(createElement(StrictMode, null, createElement(MerchantStockWorkspace)))); expect(fetchMock).toHaveBeenCalledTimes(1); await act(async () => finish(ok(source))); expect(fetchMock).toHaveBeenCalledTimes(2); expect(container.textContent).toContain('Olive Jacket');
});
it('does not overlap or poll hidden tabs and distinguishes unavailable history from verified empty mappings', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })); await render(); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1); await act(async () => finish(ok(source)));
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; fetchMock.mockImplementation(() => new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Unavailable' } }), { status: 503 })); await render(); expect(container.textContent).toContain('Stock quantities and movement history are unavailable'); expect(container.textContent).not.toContain('No product/location');
  const calls = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(calls); fetchMock.mockImplementation(() => ok({ ...source, rows: [], receipts: [], total: 0 })); await click('Refresh stock'); expect(container.textContent).toContain('No product/location stock mappings are available');
});
it('rejects unreadable stock envelopes instead of showing an empty or enabled snapshot', async () => {
  fetchMock.mockImplementation(() => ok({ ...source, rows: undefined })); await render(); expect(container.textContent).toContain('stock source returned an unreadable snapshot'); expect(container.textContent).not.toContain('Stock movements enabled'); expect(container.textContent).not.toContain('No product/location');
});

async function searchStock(value: string) { await act(async () => { const input = container.querySelector<HTMLInputElement>('[aria-label="Find stock product or mapping ID"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); }); }
async function filterLocation(value: string) { await act(async () => { const input = container.querySelector<HTMLSelectElement>('[aria-label="Stock location filter"]')!; input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })); }); }
async function onlyOutOfStock() { await act(async () => container.querySelector<HTMLInputElement>('[aria-label="Stock table filters"] input[type="checkbox"]')!.click()); }
const stockRows = () => Array.from(container.querySelectorAll('table tbody tr'));
it('combines case-insensitive product name or ID search with location and zero-stock filters without new requests', async () => {
  source.rows.push({ productId: 'linen/cream', productName: 'Linen Shirt', locationId: 'ONLINE', quantity: 0, revision: 0, lastSourceAt: null }); source.total = 3; await render();
  await searchStock('  OLIVE JACKET  '); expect(stockRows()).toHaveLength(2); await filterLocation('ONLINE'); expect(stockRows()).toHaveLength(1); expect(stockRows()[0].textContent).toContain('10Available');
  await onlyOutOfStock(); expect(stockRows()).toHaveLength(0); expect(container.textContent).toContain('No loaded product/location mappings match these filters'); expect(container.textContent).not.toContain('No product/location stock mappings are available');
  await searchStock('LINEN/'); expect(stockRows()).toHaveLength(1); expect(stockRows()[0].textContent).toContain('Linen Shirt'); expect(container.textContent).toContain('Showing 1 matching of 3 loaded product/location mappings · 3 total');
  expect(fetchMock).toHaveBeenCalledTimes(1); expect(container.querySelector('[aria-label="Stock movement receipts"]')?.textContent).toContain('movement-restock');
});
it('retains exact mapping and filters while polling changes which locations are out of stock', async () => {
  await render(); await select('ONLINE'); await onlyOutOfStock(); await filterLocation('SF-STORE'); expect(stockRows()).toHaveLength(1);
  expect(JSON.parse(container.querySelector('pre')!.textContent!)).toMatchObject({ productId: 'jacket/olive', locationId: 'ONLINE', expectedRevision: 5 });
  source.rows[0].quantity = 0; source.rows[0].revision = 6; source.rows[1].quantity = 2; source.rows[1].revision = 3; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(stockRows()).toHaveLength(0); expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true); expect(container.querySelector<HTMLSelectElement>('[aria-label="Stock location filter"]')?.value).toBe('SF-STORE');
  expect(JSON.parse(container.querySelector('pre')!.textContent!)).toMatchObject({ productId: 'jacket/olive', locationId: 'ONLINE', expectedRevision: 6 }); await filterLocation('all'); expect(stockRows()).toHaveLength(1); expect(stockRows()[0].textContent).toContain('ONLINE');
  expect(container.querySelector('[aria-label="Stock movement receipts"]')?.querySelectorAll('article')).toHaveLength(original.receipts.length);
});
it('reports matching loaded rows separately from the total and keeps filtering available to operators', async () => {
  session.persona = 'operator_demo'; source.total = 450; await render(); await onlyOutOfStock(); expect(container.textContent).toContain('Showing 1 matching of 2 loaded product/location mappings · 450 total'); expect(container.textContent).toContain('limited to 400 mappings');
  expect(container.querySelector('[aria-label="Product and location for stock mapping"]')).toBeNull(); expect(stockRows()).toHaveLength(1); expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});
it('offers a native link from the Catalog introduction to the stock view', async () => {
  await render(); const link = container.querySelector<HTMLAnchorElement>('a[href="#stock-by-location"]'); expect(link?.textContent).toContain('View stock by location'); expect(container.querySelector('#stock-by-location')?.getAttribute('aria-label')).toBe('Merchant stock source');
});

it('keeps hosted stock quantities and filters without movement setup or receipts', async () => {
  session.authMode = 'supabase'; source.enabled = false; source.configured = false; await render();
  expect(container.querySelector('[aria-label="Current stock by product and location"]')?.textContent).toContain('Olive Jacket');
  expect(container.querySelector('[aria-label="Stock table filters"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Stock movement receipts"]')).toBeNull();
  expect(container.querySelector('[aria-label="Product and location for stock mapping"]')).toBeNull();
  expect(container.textContent).not.toContain('Bearer token'); expect(container.textContent).not.toContain(source.endpoint);
  expect(container.textContent).not.toContain('Stock configuration required');
  expect(fetchMock.mock.calls.every(([path, init]) => path === '/api/v1/stock-source' && init.method === 'GET')).toBe(true);
});
