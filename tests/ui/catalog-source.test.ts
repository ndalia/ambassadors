// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CatalogPage from '../../src/app/(workspace)/catalog/page';
import { MerchantCatalogWorkspace } from '../../src/components/MerchantCatalogWorkspace';
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
import type { ZapierCatalogUpdateReceipt } from '../../src/contracts';
import type { ZapierCatalogSourcePage } from '../../src/contracts/source-pages';
const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'manager_demo' as string | null, selectedCustomerId: 'maya', workspaceRole: 'manager' }));
vi.mock('../../src/components/MerchantStockWorkspace', () => ({ MerchantStockWorkspace: () => null }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/StockIngressDiagnosticsPanel', () => ({ StockIngressDiagnosticsPanel: () => null }));
vi.mock('next/navigation', () => ({ usePathname: () => '/catalog' }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
const receipt = (id: string, status: ZapierCatalogUpdateReceipt['status'], reason: ZapierCatalogUpdateReceipt['reason'] = null): ZapierCatalogUpdateReceipt => ({ id, eventId: 'event-' + id, productId: 'cardigan', status, reason, expectedRevision: 3, revision: 4, appliedFields: status === 'applied' ? ['priceCents'] : [], occurredAt: '2026-10-29T09:00:00Z', receivedAt: '2026-10-29T09:00:01Z', appliedAt: status === 'applied' ? '2026-10-29T09:00:01Z' : null });
const original: ZapierCatalogSourcePage = { enabled: true, configured: true, endpoint: '/api/integrations/zapier/catalog-updates', revisionEndpointTemplate: '/api/integrations/zapier/catalog/{productId}/revision', products: [{ product: { id: 'cardigan', name: 'Soft Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal', 'soft'], priceCents: 6800, isSale: false, imageHint: '' }, revision: 4, lastSourceAt: '2026-10-29T09:00:00Z' }, { product: { id: 'jacket/olive', name: 'Olive Jacket', category: 'Outerwear', color: 'olive', tags: ['technical'], priceCents: 9800, isSale: true, imageHint: '' }, revision: 9, lastSourceAt: null }], total: 2, limit: 20, nextCursor: null, receipts: [receipt('applied', 'applied'), { ...receipt('no-op', 'applied'), appliedFields: [] }, receipt('stale', 'ignored_stale', 'SOURCE_EVENT_NOT_NEWER'), receipt('revision', 'conflict', 'REVISION_MISMATCH'), receipt('drift', 'conflict', 'CATALOG_DRIFT'), receipt('future', 'conflict', 'EVENT_TIME_IN_FUTURE')] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let container: HTMLDivElement; let source: ZapierCatalogSourcePage; const fetchMock = vi.fn();
async function render() { await act(async () => root.render(createElement(CatalogPage))); }
async function click(label: string) { await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === label)!.click()); }
async function select(id: string) { await act(async () => { const field = container.querySelector<HTMLSelectElement>('[aria-label="Product for source mapping"]')!; field.value = id; field.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.authMode = 'local-demo'; session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.selectedCustomerId = 'maya'; source = structuredClone(original); fetchMock.mockReset(); fetchMock.mockImplementation(() => ok(source)); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('shows authoritative global values and finite receipt outcomes including accepted no-op source events', async () => {
  await render(); expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/catalog-source/page?limit=20'); expect(container.textContent).toContain('Keep every recommendation current'); expect(container.textContent).toContain('$68.00'); expect(container.textContent).toContain('On sale'); expect(container.textContent).toContain('minimal, soft'); expect(container.textContent).toContain('Revision 4'); expect(container.textContent).toContain('Showing 2 of 2 matching products'); expect(container.textContent).toContain('Source confirmed · values unchanged'); expect(container.textContent).toContain('Changed fieldsPrice'); expect(container.textContent).toContain('Ignored stale update'); expect(container.textContent).toContain('saved source baseline'); expect(container.textContent).toContain('source update time is in the future'); expect(container.textContent).toContain('Do not automatically retry'); expect(container.querySelectorAll('img')).toHaveLength(0); expect(container.querySelectorAll('input, textarea')).toHaveLength(1); expect(fetchMock.mock.calls.every(([, input]) => input.method === 'GET')).toBe(true);
});
it('makes the current product table a named keyboard-focusable scroll region', async () => {
  await render();
  const region = container.querySelector<HTMLDivElement>('[role="region"][aria-label="Current catalog products"]');
  expect(region?.tabIndex).toBe(0);
  region!.focus(); expect(document.activeElement).toBe(region);
  expect(region!.querySelector('table thead')?.textContent).toContain('Source revision / updated');
});
it('prepares only a manager placeholder template with exact mapping and source revision and never copies secrets', async () => {
  fetchMock.mockImplementation(() => ok(source)); const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard }); await render(); expect(container.querySelector('[aria-label="Catalog update sample JSON"]')).toBeNull(); await select('jacket/olive'); expect(container.textContent).toContain('/api/integrations/zapier/catalog/jacket%2Folive/revision'); expect(container.textContent).toContain('cloud Zap cannot reach a localhost address'); await click('Copy product ID'); expect(clipboard.writeText).toHaveBeenLastCalledWith('jacket/olive'); await click('Copy event template'); const text = clipboard.writeText.mock.calls.at(-1)![0]; const sample = JSON.parse(text); expect(sample).toMatchObject({ productId: 'jacket/olive', expectedRevision: 9, occurredAt: '<source updated_at with timezone>', eventId: '<stable source event ID>' }); expect(Object.keys(sample.patch).sort()).toEqual(['isSale', 'priceCents', 'tags']); expect(text).not.toContain('DO_NOT'); expect(container.textContent).not.toContain('DO_NOT_RENDER_SECRET');
});
it('keeps catalog global across selected-customer changes and refreshes the selected product template from fresh source values', async () => {
  await render(); await select('cardigan'); session.selectedCustomerId = 'jordan'; await render(); expect(fetchMock).toHaveBeenCalledTimes(1); expect(container.querySelector<HTMLSelectElement>('select')?.value).toBe('cardigan'); source.products[0].revision = 5; source.products[0].product.priceCents = 7200; source.products[0].product.tags = ['classic']; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('$72.00'); expect(JSON.parse(container.querySelector('pre')!.textContent!)).toMatchObject({ expectedRevision: 5, patch: { priceCents: 7200, tags: ['classic'] } }); expect(fetchMock.mock.calls.every(([path]) => path === '/api/v1/catalog-source/page?limit=20')).toBe(true);
});
it('makes operators read-only and does not claim enabled configuration when either gate or token is absent', async () => {
  session.persona = 'operator_demo'; await render(); expect(container.textContent).toContain('Soft Cardigan'); expect(container.querySelector('select')).toBeNull(); expect(container.textContent).not.toContain(source.endpoint); expect(container.textContent).not.toContain('Bearer token'); source.enabled = false; await click('Refresh catalog'); expect(container.textContent).toContain('Catalog updates disabled'); expect(container.textContent).toContain('Source confirmed'); source.enabled = true; source.configured = false; await click('Refresh catalog'); expect(container.textContent).toContain('Configuration required'); expect(container.textContent).not.toContain('Catalog updates enabled');
});
it('ignores late role reads and retains the last successful snapshot after a failed read', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok({ ...source, products: [] })); await render(); session.persona = 'operator_demo'; await render(); await act(async () => finish(ok(source))); expect(container.textContent).not.toContain('Soft Cardigan'); expect(container.textContent).not.toContain(source.endpoint); fetchMock.mockImplementation(() => ok(source)); await click('Refresh catalog'); fetchMock.mockRejectedValue(new TypeError('offline')); await click('Refresh catalog'); expect(container.textContent).toContain('last successful snapshot'); expect(container.textContent).toContain('Soft Cardigan');
});
it('replaces a discarded StrictMode first read without painting it into the active session', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok(source)); await act(async () => root.render(createElement(StrictMode, null, createElement(MerchantCatalogWorkspace)))); expect(fetchMock).toHaveBeenCalledTimes(2); await act(async () => finish(ok(source))); expect(container.textContent).toContain('Soft Cardigan');
});
it('does not overlap or poll hidden tabs, and distinguishes unavailable from an empty verified catalog', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })); await render(); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1); await act(async () => finish(ok(source))); Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; fetchMock.mockImplementation(() => new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Disabled' } }), { status: 503 })); await render(); expect(container.textContent).toContain('Catalog values and update history are unavailable'); expect(container.textContent).not.toContain('No products are available'); const count = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(count); fetchMock.mockImplementation(() => ok({ ...source, products: [], total: 0, receipts: [] })); await click('Refresh catalog'); expect(container.textContent).toContain('No products are available');
});
it('adds an active Catalog navigation link for both staff roles', async () => {
  await act(async () => root.render(createElement(WorkspaceNav))); expect(container.querySelector('a[href="/catalog"]')?.getAttribute('aria-current')).toBe('page'); session.workspaceRole = 'operator'; await act(async () => root.render(createElement(WorkspaceNav))); expect(container.querySelector('a[href="/catalog"]')?.textContent).toBe('Catalog');
});

it('keeps the hosted catalog readable without ingestion setup or source diagnostics', async () => {
  session.authMode = 'supabase'; source.enabled = false; source.configured = false; await render();
  expect(container.querySelector('[aria-label="Current catalog products"]')?.textContent).toContain('Soft Cardigan');
  expect(container.textContent).toContain('$68.00'); expect(container.textContent).not.toContain('Configuration required');
  expect(container.querySelector('[aria-label="Catalog source receipts"]')).toBeNull();
  expect(container.querySelector('[aria-label="Product for source mapping"]')).toBeNull();
  expect(container.textContent).not.toContain('Bearer token'); expect(container.textContent).not.toContain(source.endpoint);
  expect(fetchMock.mock.calls.every(([path, init]) => path === '/api/v1/catalog-source/page?limit=20' && init.method === 'GET')).toBe(true);
});

it('sends catalog search to the server and resets the cursor traversal', async () => {
  const filtered = { ...source, products: [source.products[1]], total: 1 };
  fetchMock.mockImplementation((path: string) => path.includes('q=olive') ? ok(filtered) : ok({ ...source, nextCursor: 'catalog-next' }));
  await render();
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find catalog product or mapping ID"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  olive  ');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await act(async () => {});
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/v1/catalog-source/page?q=olive&limit=20');
  expect(container.textContent).toContain('Olive Jacket');
  expect(container.textContent).not.toContain('Soft Cardigan');
  expect(container.textContent).toContain('Showing 1 of 1 matching products');
});

it('traverses catalog pages with a bounded cursor stack and returns to the first page', async () => {
  const first = { ...source, total: 3, nextCursor: 'catalog-next' };
  const second = { ...source, products: [source.products[1]], total: 3, nextCursor: null };
  fetchMock.mockImplementation((path: string) => path.includes('cursor=catalog-next') ? ok(second) : ok(first));
  await render();
  await click('Next');
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/v1/catalog-source/page?cursor=catalog-next&limit=20');
  expect(container.textContent).toContain('Page 2');
  expect(container.textContent).toContain('Olive Jacket');
  await click('Previous');
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/v1/catalog-source/page?limit=20');
  expect(container.textContent).toContain('Page 1');
  expect(container.textContent).toContain('Soft Cardigan');
});
