// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ZapierCustomerSource } from '../../src/components/ZapierCustomerSource';
import CustomersPage from '../../src/app/(workspace)/customers/page';
import { getZapierCustomerSource } from '../../src/lib/api-client';
import type { Customer, CustomerContextView, ZapierCustomerSource as Source } from '../../src/contracts';

const session = vi.hoisted(() => ({ authMode: 'local-demo', persona: 'manager_demo' as string | null, selectedCustomerId: 'maya', customers: [] as Customer[], selectCustomer: vi.fn(), refreshCustomers: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
const customer: Customer = { id: 'maya', name: 'Maya Chen', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true, segment: 'loyal' };
const source: Source = { enabled: true, configured: true, endpoint: '/api/integrations/zapier/customer-updates', revisionEndpoint: '/api/integrations/zapier/customers/maya/revision', customerId: 'maya', revision: 4, receipts: [
  { id: 'receipt-a', eventId: 'source-update-17', customerId: 'maya', status: 'applied', reason: null, expectedRevision: 3, revision: 4, appliedFields: ['preferredColors', 'budgetCents'], occurredAt: '2026-10-29T04:20:00Z', receivedAt: '2026-10-29T04:21:00Z', appliedAt: '2026-10-29T04:21:00Z' },
  { id: 'receipt-b', eventId: 'source-update-16', customerId: 'maya', status: 'ignored_stale', reason: 'SOURCE_EVENT_NOT_NEWER', expectedRevision: 3, revision: 4, appliedFields: [], occurredAt: '2026-10-29T04:10:00Z', receivedAt: '2026-10-29T04:22:00Z', appliedAt: null },
  { id: 'receipt-c', eventId: 'source-update-18', customerId: 'maya', status: 'conflict', reason: 'REVISION_MISMATCH', expectedRevision: 3, revision: 4, appliedFields: [], occurredAt: '2026-10-29T04:25:00Z', receivedAt: '2026-10-29T04:26:00Z', appliedAt: null },
] };
const context: CustomerContextView = { customer, notes: 'Saved profile context', revision: 3, feedbackRevision: 0, updatedAt: '2026-10-29T04:00:00Z', source: 'manual', messagePreference: 'proactive', purchaseHistory: [], recommendations: [] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
function button(label: string) { const found = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label); if (!found) throw new Error('Missing button ' + label + '\n' + container.textContent); return found; }
async function click(label: string) { await act(async () => button(label).click()); }
async function submitContext() { await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
function renderSource(profile = customer) { return createElement(ZapierCustomerSource, { key: session.persona + ':' + profile.id, customer: profile }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; session.selectedCustomerId = 'maya'; session.customers = [customer]; session.selectCustomer.mockReset(); session.refreshCustomers.mockReset(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('reads the selected customer source through the staff endpoint without an integration secret', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok(source)); vi.stubGlobal('fetch', fetchMock);
  await getZapierCustomerSource('alex/one?');
  expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/integrations/zapier?customerId=alex%2Fone%3F');
  expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
});

it('renders exact mapping, only permitted patch fields, safe receipts and explicit conflict reconciliation', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok({ ...source, token: 'MUST_NOT_RENDER_SECRET', authorization: 'MUST_NOT_COPY_AUTH' })); vi.stubGlobal('fetch', fetchMock);
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  await act(async () => root.render(renderSource()));
  expect(container.textContent).toContain('Adapter ready'); expect(container.textContent).toContain(source.endpoint); expect(container.textContent).toContain(source.revisionEndpoint);
  expect(container.textContent).toContain('Bearer token · configured on the server'); expect(container.textContent).not.toContain('MUST_NOT_RENDER_SECRET');
  expect(container.textContent).toContain('Ignored stale update'); expect(container.textContent).toContain('Applied fields'); expect(container.textContent).toContain('Preferred colors, Budget'); expect(container.textContent).toContain('Do not automatically retry it against a newer revision.');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/customers/maya');
  await click('Copy customer ID'); expect(clipboard.writeText).toHaveBeenLastCalledWith('maya');
  await click('Copy sample JSON'); const sample = JSON.parse(clipboard.writeText.mock.calls.at(-1)![0]);
  expect(sample).toMatchObject({ customerId: 'maya', expectedRevision: 4, occurredAt: '<source updated_at with timezone>' });
  expect(Object.keys(sample.patch).sort()).toEqual(['budgetCents', 'preferredColors', 'preferredStyles', 'size']); expect(sample.patch).not.toHaveProperty('consented'); expect(sample.patch).not.toHaveProperty('notes');
  expect(clipboard.writeText.mock.calls.at(-1)![0]).not.toContain('MUST_NOT_COPY_AUTH'); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('keeps setup details manager-only while operators can inspect actual receipt outcomes', async () => {
  session.persona = 'operator_demo'; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(source)));
  await act(async () => root.render(renderSource()));
  expect(container.textContent).toContain('Applied'); expect(container.textContent).toContain('source-update-17'); expect(container.querySelector('details')).toBeNull(); expect(container.textContent).not.toContain(source.endpoint); expect(container.textContent).not.toContain('Bearer token');
});

it('does not claim readiness when either enablement or token configuration is missing', async () => {
  let current = { ...source, enabled: false, configured: true }; vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => ok(current)));
  await act(async () => root.render(renderSource())); expect(container.textContent).toContain('Adapter disabled'); expect(container.textContent).not.toContain('Adapter ready');
  current = { ...source, enabled: true, configured: false }; await click('Refresh source'); expect(container.textContent).toContain('Token required'); expect(container.textContent).toContain('Bearer token · not configured'); expect(container.textContent).not.toContain('Adapter ready');
});

it('ignores late source reads after switching customer or manager persona', async () => {
  let finishMaya: (value: Response) => void = () => {};
  const alex = { ...customer, id: 'alex', name: 'Alex Rivera' }; const alexSource = { ...source, customerId: 'alex', receipts: [], revisionEndpoint: '/api/integrations/zapier/customers/alex/revision' };
  vi.stubGlobal('fetch', vi.fn().mockImplementation((path: string) => path.includes('customerId=maya') ? new Promise<Response>((resolve) => { finishMaya = resolve; }) : Promise.resolve(ok(alexSource))));
  await act(async () => root.render(renderSource())); session.persona = 'operator_demo'; await act(async () => root.render(renderSource(alex)));
  await act(async () => finishMaya(ok(source))); expect(container.textContent).toContain('No source events have been recorded for Alex.'); expect(container.textContent).not.toContain('source-update-17'); expect(container.querySelector('details')).toBeNull();
});

it('handles unavailable and failed reads without inventing a configured connection', async () => {
  vi.useFakeTimers(); let configured = false;
  const fetchMock = vi.fn().mockImplementation(async () => configured ? ok({ ...source, receipts: [] }) : fail('NOT_CONFIGURED', 'Disabled')); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(renderSource())); const initial = fetchMock.mock.calls.length; expect(container.textContent).toContain('not enabled in this workspace'); expect(container.textContent).not.toContain('Adapter ready');
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(initial);
  configured = true; await click('Refresh source'); expect(container.textContent).toContain('Adapter ready');
  fetchMock.mockImplementation(async () => { throw new TypeError('offline'); }); await click('Refresh source'); expect(container.querySelector('[role=alert]')?.textContent).toContain('Could not reach');
});

it('updates only its receipt panel when new events arrive and preserves an unsaved customer form', async () => {
  vi.useFakeTimers(); let liveSource = { ...source, revision: 3, receipts: [] as Source['receipts'] };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => path === '/api/v1/catalog' ? ok([]) : path.startsWith('/api/v1/customers/page?') ? ok({ items: [customer], total: 1, nextCursor: null, limit: 20 }) : path.includes('/context') ? ok(context) : path.startsWith('/api/v1/integrations/zapier?') ? ok(liveSource) : Promise.reject(new Error('Unexpected ' + path))); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomersPage)));
  await act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Unsaved operator observation'); area.dispatchEvent(new Event('input', { bubbles: true })); });
  liveSource = source; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Unsaved operator observation'); expect(container.textContent).toContain('Current context revision 4'); expect(container.textContent).toContain('source-update-17');
  expect(fetchMock.mock.calls.filter((call) => call[0].includes('/context'))).toHaveLength(1); expect(fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('hides the source panel while creating a new customer with no mapping', async () => {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => path === '/api/v1/catalog' ? ok([]) : path.startsWith('/api/v1/customers/page?') ? ok({ items: [customer], total: 1, nextCursor: null, limit: 20 }) : path.includes('/context') ? ok(context) : ok(source)); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomersPage))); expect(container.querySelector('[aria-label="Zapier customer source"]')).not.toBeNull();
  await click('Add customer'); expect(container.querySelector('[aria-label="Zapier customer source"]')).toBeNull();
});

it('preserves a conflicted draft until explicit reload, then saves using the newly loaded revision', async () => {
  let savedContext = context;
  let writes = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: [customer], total: 1, nextCursor: null, limit: 20 });
    if (init.method === 'PUT') {
      const payload = JSON.parse(init.body as string);
      if (++writes === 1) { savedContext = { ...context, revision: 4, notes: 'Newer saved source context' }; return fail('CONFLICT', 'CONFLICT'); }
      savedContext = { ...savedContext, revision: 5, notes: payload.notes };
      return ok(savedContext);
    }
    return path === '/api/v1/catalog' ? ok([]) : path.includes('/context') ? ok(savedContext) : ok(source);
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomersPage)));
  await act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Unsaved operator observation'); area.dispatchEvent(new Event('input', { bubbles: true })); });
  await submitContext();
  expect(container.textContent).toContain('Newer customer context has been saved. Your unsaved edits are still here.');
  expect(container.textContent).toContain('Reloading saved context replaces your unsaved edits.');
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Unsaved operator observation'); expect(button('Save context').disabled).toBe(true);
  expect(fetchMock.mock.calls.filter((call) => call[0].includes('/context') && call[1].method === 'GET')).toHaveLength(1);
  await click('Reload saved context');
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Newer saved source context'); expect(button('Save context').disabled).toBe(false);
  await submitContext();
  const puts = fetchMock.mock.calls.filter((call) => call[1].method === 'PUT'); expect(puts).toHaveLength(2);
  expect(JSON.parse(puts[0][1].body).expectedRevision).toBe(3); expect(JSON.parse(puts[1][1].body).expectedRevision).toBe(4);
  expect(JSON.parse(puts[0][1].body).idempotencyKey).not.toBe(JSON.parse(puts[1][1].body).idempotencyKey);
  expect(container.textContent).toContain('Context saved. Recommendations updated.');
});

it.each(['customer', 'persona'] as const)('ignores a deferred save result after the %s scope changes', async (change) => {
  let finishSave: (value: Response) => void = () => {};
  const alex = { ...customer, id: 'alex', name: 'Alex Rivera' };
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: [customer], total: 1, nextCursor: null, limit: 20 });
    if (init.method === 'PUT') return new Promise<Response>((resolve) => { finishSave = resolve; });
    if (path === '/api/v1/catalog') return ok([]);
    if (path.includes('/context')) return ok(path.includes('/alex/') ? { ...context, customer: alex, notes: 'Alex saved context' } : context);
    return ok({ ...source, customerId: change === 'customer' ? session.selectedCustomerId : 'maya', receipts: [] });
  }); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(CustomersPage))); await submitContext(); expect(container.textContent).toContain('Saving…');
  if (change === 'customer') { session.selectedCustomerId = 'alex'; session.customers = [customer, alex]; } else session.persona = 'operator_demo';
  await act(async () => root.render(createElement(CustomersPage)));
  const expected = change === 'customer' ? 'Alex saved context' : context.notes;
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(expected); expect(button('Save context').disabled).toBe(false);
  await act(async () => finishSave(ok({ ...context, revision: 4, notes: 'LATE PREVIOUS SCOPE RESULT' })));
  expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(expected); expect(container.textContent).not.toContain('LATE PREVIOUS SCOPE RESULT'); expect(container.textContent).not.toContain('Context saved. Recommendations updated.'); expect(session.refreshCustomers).not.toHaveBeenCalled(); expect(session.selectCustomer).not.toHaveBeenCalled();
});

it('labels recommendation cards with the loaded profile revision instead of claiming they are current', async () => {
  const withMatches: CustomerContextView = { ...context, recommendations: [{ product: { id: 'test-top', name: 'Loaded profile top', category: 'tops', color: 'cream', tags: ['minimal'], priceCents: 5500, isSale: false, imageHint: 'cream top' }, score: 10, reason: 'Matches the loaded cream preference.', factors: { style: 1, color: 1, budget: 1, sale: 0, stock: 1, feedback: 0 } }] };
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => path === '/api/v1/catalog' ? ok([]) : path.startsWith('/api/v1/customers/page?') ? ok({ items: [customer], total: 1, nextCursor: null, limit: 20 }) : path.includes('/context') ? ok(withMatches) : ok(source)));
  await act(async () => root.render(createElement(CustomersPage)));
  const matches = container.querySelector('.context-matches')!; expect(matches.textContent).toContain('Matches from loaded profile'); expect(matches.textContent).toContain('Context revision 3'); expect(container.textContent).toContain('Current context revision 4');
});
