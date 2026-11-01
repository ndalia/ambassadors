// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import { StaffCustomerDetail } from '../../src/components/StaffCustomerDetail';
import { getPortalRecommendationFeedback, setPortalRecommendationFeedback } from '../../src/lib/client/portal-api';
import { getCustomerRecommendationFeedback } from '../../src/lib/api-client';
import type { Customer, CustomerContextView, Product, RecommendationFeedbackWorkspace } from '../../src/contracts';

const navigation = vi.hoisted(() => ({ customerId: 'maya', push: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: navigation.customerId }), useRouter: () => navigation }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
const products: Product[] = [
  { id: 'cardigan-cream-01', name: 'Soft Knit Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal'], priceCents: 6800, isSale: false, imageHint: 'Cream cardigan' },
  { id: 'trench-cream-01', name: 'Everyday Trench', category: 'Outerwear', color: 'cream', tags: ['minimal'], priceCents: 12800, isSale: false, imageHint: 'Cream trench' },
  { id: 'overshirt-olive-01', name: 'Utility Overshirt', category: 'Outerwear', color: 'olive', tags: ['technical'], priceCents: 9800, isSale: false, imageHint: 'Olive overshirt' },
];
const people: Record<string, Customer> = {
  maya: { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true },
  jordan: { id: 'jordan', name: 'Jordan Lee', segment: 'loyal', preferredStyles: ['technical'], preferredColors: ['olive'], size: 'L', budgetCents: 20000, consented: true },
};
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
const fail = (code: string, message: string) => new Response(JSON.stringify({ ok: false, error: { code, message } }), { status: 409, headers: { 'Content-Type': 'application/json' } });
type Command = Parameters<typeof setPortalRecommendationFeedback>[0];
function makeServer() {
  const feedback: Record<string, RecommendationFeedbackWorkspace> = { maya: { customerId: 'maya', revision: 0, feedback: [] }, jordan: { customerId: 'jordan', revision: 0, feedback: [] } };
  const purchases: Record<string, string[]> = { maya: [], jordan: [] };
  const eligibleProducts: Record<string, Product[]> = { maya: products, jordan: [products[2], products[1], products[0]] };
  const receipts = new Map<string, { signature: string; snapshot: RecommendationFeedbackWorkspace }>();
  let contextLag = false; let contextFailure = false; let failAfterCommit = false; let structuredAfterCommit = false;
  let deferredPost: ((snapshot: RecommendationFeedbackWorkspace) => Promise<Response>) | null = null;
  let forceConflict = false;
  let orderProduct = products[0].id;
  // Fixture orderings stand in for server results; server tests cover the ranking algorithm.
  function context(customerId: string): CustomerContextView {
    const choices = contextLag ? { ...feedback[customerId], revision: 0, feedback: [] } : feedback[customerId];
    const baseline = eligibleProducts[customerId];
    const liked = choices.feedback.find((entry) => entry.value === 'more_like_this');
    const ordered = liked ? [...baseline.filter((product) => product.id === liked.productId), ...baseline.filter((product) => product.id !== liked.productId)] : baseline;
    return { customer: people[customerId], notes: 'Customer-supplied context stays unchanged.', revision: 4, feedbackRevision: choices.revision, updatedAt: '2026-10-29T07:00:00Z', source: 'manual', messagePreference: 'proactive', purchaseHistory: purchases[customerId].map((id) => ({ orderId: 'order-' + id, productId: id, productName: products.find((product) => product.id === id)!.name, totalCents: products.find((product) => product.id === id)!.priceCents, purchasedAt: '2026-10-29T08:00:00Z' })), recommendations: ordered.filter((product) => !choices.feedback.some((entry) => entry.productId === product.id && entry.value === 'not_for_me') && !purchases[customerId].includes(product.id)).map((product, index) => ({ product, score: 90 - index, reason: liked?.productId === product.id ? 'Server-ranked from your saved More like this choice.' : 'Server-ranked from saved customer context.', factors: { style: 20, color: 15, budget: 10, sale: 0, stock: 5, feedback: liked?.productId === product.id ? 12 : 0 } })) };
  }
  function commit(command: Command) {
    const current = feedback[command.customerId];
    const signature = JSON.stringify(command);
    const replay = receipts.get(command.idempotencyKey);
    if (replay) return replay.signature === signature ? ok(replay.snapshot) : fail('CONFLICT', 'Changed command replay');
    if (command.expectedFeedbackRevision !== current.revision) return fail('CONFLICT', 'Feedback revision changed');
    const remaining = current.feedback.filter((item) => item.productId !== command.productId);
    const next = command.value === 'clear' ? remaining : [...remaining, { productId: command.productId, productName: products.find((product) => product.id === command.productId)!.name, value: command.value, updatedAt: '2026-10-29T08:00:00Z' }];
    feedback[command.customerId] = { customerId: command.customerId, revision: current.revision + 1, feedback: next };
    const snapshot = structuredClone(feedback[command.customerId]); receipts.set(command.idempotencyKey, { signature, snapshot });
    return ok(snapshot);
  }
  const fetchMock = vi.fn().mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/portal/session') return ok({ customerId: JSON.parse(init.body as string).customerId, role: 'customer', expiresAt: '2026-10-30T00:00:00Z', simulated: true });
    if (path === '/api/portal/catalog') return ok(products);
    if (path.startsWith('/api/portal/catalog-availability?')) return ok({ customerId: new URLSearchParams(path.split('?')[1]).get('customerId'), checkedAt: '2026-10-29T18:00:00Z', products: products.map((product) => ({ productId: product.id, onlineAvailable: true, storeAvailable: true })) });
    if (path === '/api/portal/customers') return ok(Object.values(people).map(({ id, name }) => ({ id, name })));
    if (path.startsWith('/api/portal/customer?')) { if (contextFailure) throw new TypeError('Rank read failed'); return ok(context(new URLSearchParams(path.split('?')[1]).get('customerId')!)); }
    if (path.startsWith('/api/portal/recommendation-feedback?')) return ok(feedback[new URLSearchParams(path.split('?')[1]).get('customerId')!]);
    if (path === '/api/portal/recommendation-feedback' && init.method === 'POST') {
      const command = JSON.parse(init.body as string) as Command;
      if (forceConflict) { forceConflict = false; return fail('CONFLICT', 'Feedback revision changed'); }
      const result = commit(command);
      if (failAfterCommit) { failAfterCommit = false; throw new TypeError('Lost feedback response after commit'); }
      if (structuredAfterCommit) { structuredAfterCommit = false; return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Connection lost after commit.' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }); }
      if (deferredPost) { const handler = deferredPost; deferredPost = null; return handler(structuredClone(feedback[command.customerId])); }
      return result;
    }
    if (path === '/api/portal/consents') { const input = JSON.parse(init.body as string); orderProduct = input.productId; return ok({ authorizationToken: 'purchase-consent-token', customerId: input.customerId, productId: input.productId, maxPriceCents: input.maxPriceCents, expiresAt: '2026-10-29T08:15:00Z', simulated: true }); }
    if (path === '/api/portal/orders') { const input = JSON.parse(init.body as string); purchases[input.customerId].push(orderProduct); return ok({ order: { orderId: 'order-completed', run: { id: 'run-completed', customerId: input.customerId, state: 'completed', task: 'purchase', events: [] }, receipt: { id: 'receipt-completed', runId: 'run-completed', kind: 'simulated_order', completedAt: '2026-10-29T08:00:00Z', simulated: true, totalCents: products.find((product) => product.id === input.productId)!.priceCents, status: 'completed', productId: input.productId } } }); }
    if (path.startsWith('/api/v1/customers/')) { const customerId = path.split('/')[4]; return path.endsWith('/context') ? ok(context(customerId)) : ok(feedback[customerId]); }
    throw new Error('Unexpected request ' + path);
  });
  return { feedback, context, fetchMock, purchases, eligibleProducts, set contextLag(value: boolean) { contextLag = value; }, set contextFailure(value: boolean) { contextFailure = value; }, set failAfterCommit(value: boolean) { failAfterCommit = value; }, set structuredAfterCommit(value: boolean) { structuredAfterCommit = value; }, set deferredPost(value: ((snapshot: RecommendationFeedbackWorkspace) => Promise<Response>) | null) { deferredPost = value; }, set forceConflict(value: boolean) { forceConflict = value; } };
}
let root: Root; let container: HTMLDivElement;
let server: ReturnType<typeof makeServer>;
let oldShowModal: PropertyDescriptor | undefined;
let oldScroll: PropertyDescriptor | undefined;
const feedbackPosts = () => server.fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/recommendation-feedback' && call[1].method === 'POST');
function productNames() { return Array.from(container.querySelectorAll('.shop-product h3')).map((heading) => heading.textContent); }
async function button(label: string) { await act(async () => { const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.getAttribute('aria-label') === label || node.textContent === label); if (!found) throw new Error('Missing ' + label + '\n' + container.textContent); found.click(); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T08:00:00Z')); navigation.customerId = 'maya'; navigation.push.mockReset();
  oldShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal'); Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'); Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  server = makeServer(); vi.stubGlobal('fetch', server.fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); if (oldShowModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldShowModal); else delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal; if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', oldScroll); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView; });

it('reads scoped feedback endpoints and sends only explicit vote, revision and idempotency fields', async () => {
  await getPortalRecommendationFeedback('maya'); await getCustomerRecommendationFeedback('maya');
  await setPortalRecommendationFeedback({ customerId: 'maya', productId: products[1].id, value: 'more_like_this', expectedFeedbackRevision: 0, idempotencyKey: 'fixed-feedback-command' });
  expect(server.fetchMock.mock.calls[0][0]).toBe('/api/portal/recommendation-feedback?customerId=maya'); expect(server.fetchMock.mock.calls[1][0]).toBe('/api/v1/customers/maya/recommendation-feedback');
  const payload = JSON.parse(feedbackPosts()[0][1].body); expect(Object.keys(payload).sort()).toEqual(['customerId', 'expectedFeedbackRevision', 'idempotencyKey', 'productId', 'value']); expect(payload).toMatchObject({ expectedFeedbackRevision: 0, value: 'more_like_this' });
});

it('shows two customers different saved votes and canonical ranked results without changing their base preferences', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); expect(productNames()[0]).toBe('Soft Knit Cardigan');
  await button('More like Everyday Trench'); expect(productNames()[0]).toBe('Everyday Trench'); expect(server.feedback.maya.feedback).toEqual([expect.objectContaining({ productId: products[1].id, value: 'more_like_this' })]);
  navigation.customerId = 'jordan'; await act(async () => root.render(createElement(CustomerStorefront))); await button('More like Utility Overshirt');
  expect(productNames()[0]).toBe('Utility Overshirt'); expect(server.feedback.jordan.feedback).toEqual([expect.objectContaining({ productId: products[2].id, value: 'more_like_this' })]); expect(people.maya.preferredColors).toEqual(['cream']); expect(people.jordan.preferredStyles).toEqual(['technical']);
  expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('Utility Overshirt'); expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).not.toContain('Everyday Trench');
});

it('hides only the exact Not for me item and keeps a visible Clear action that restores the canonical edit', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); await button('Not for me: Soft Knit Cardigan');
  expect(productNames()).not.toContain('Soft Knit Cardigan'); expect(productNames()).toContain('Everyday Trench'); expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('Soft Knit Cardigan');
  await button('Clear feedback for Soft Knit Cardigan'); expect(productNames()[0]).toBe('Soft Knit Cardigan'); expect(server.feedback.maya.feedback).toEqual([]); expect(people.maya.preferredColors).toEqual(['cream']); expect(feedbackPosts()).toHaveLength(2);
});

it('does not optimistically reorder while a feedback command is still awaiting its response', async () => {
  let finish: (value: Response) => void = () => {}; server.deferredPost = () => new Promise<Response>((resolve) => { finish = resolve; });
  await act(async () => root.render(createElement(CustomerStorefront))); await button('More like Everyday Trench');
  expect(productNames()[0]).toBe('Soft Knit Cardigan'); expect(container.textContent).toContain('Saving your choice');
  await act(async () => finish(ok(server.feedback.maya))); expect(productNames()[0]).toBe('Everyday Trench');
});

it('requires a matching ranked-context revision and retries only reads after a saved vote', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); server.contextLag = true; await button('More like Everyday Trench');
  expect(productNames()[0]).toBe('Soft Knit Cardigan'); expect(container.textContent).toContain('waiting for a matching refresh'); expect(container.textContent).toContain('changed while loading'); expect(feedbackPosts()).toHaveLength(1);
  server.contextLag = false; await button('Refresh your edit'); expect(productNames()[0]).toBe('Everyday Trench'); expect(feedbackPosts()).toHaveLength(1); expect(container.textContent).toContain('saved choices are reflected');
});

it('holds the exact uncertain command through fresh reads and does not roll back to an older replay snapshot', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); server.failAfterCommit = true; await button('More like Everyday Trench'); expect(container.textContent).toContain('Recover feedback request'); expect(feedbackPosts()).toHaveLength(1);
  server.feedback.maya = { customerId: 'maya', revision: 2, feedback: [...server.feedback.maya.feedback, { productId: products[2].id, productName: products[2].name, value: 'not_for_me', updatedAt: '2026-10-29T08:00:01Z' }] };
  await button('Recover feedback request'); expect(feedbackPosts()).toHaveLength(2); expect(feedbackPosts()[0][1].body).toBe(feedbackPosts()[1][1].body); expect(productNames()).not.toContain('Utility Overshirt'); expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('2 saved choices'); expect(container.textContent).not.toContain('Recover feedback request');
});

it('retains the original feedback command after a committed mutation returns structured INTERNAL_ERROR', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); server.structuredAfterCommit = true; await button('More like Everyday Trench');
  expect(server.feedback.maya.revision).toBe(1); expect(container.textContent).toContain('Recover feedback request');
  await button('Recover feedback request'); expect(feedbackPosts()).toHaveLength(2); expect(feedbackPosts()[0][1].body).toBe(feedbackPosts()[1][1].body); expect(server.feedback.maya.revision).toBe(1); expect(productNames()[0]).toBe('Everyday Trench'); expect(container.textContent).not.toContain('Recover feedback request');
});

it('refreshes a CAS conflict but waits for another explicit customer choice before issuing a new command', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); server.feedback.maya = { customerId: 'maya', revision: 1, feedback: [] }; server.forceConflict = true; await button('Not for me: Soft Knit Cardigan');
  expect(feedbackPosts()).toHaveLength(1); expect(container.textContent).toContain('choose again explicitly'); await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(feedbackPosts()).toHaveLength(1);
  await button('Not for me: Soft Knit Cardigan'); expect(feedbackPosts()).toHaveLength(2); expect(JSON.parse(feedbackPosts()[1][1].body).expectedFeedbackRevision).toBe(1); expect(JSON.parse(feedbackPosts()[1][1].body).idempotencyKey).not.toBe(JSON.parse(feedbackPosts()[0][1].body).idempotencyKey);
});

it('ignores an old customer mutation response after route switching and does not start old-customer refreshes', async () => {
  let finish: (value: Response) => void = () => {}; server.deferredPost = () => new Promise<Response>((resolve) => { finish = resolve; });
  await act(async () => root.render(createElement(CustomerStorefront))); await button('More like Everyday Trench'); navigation.customerId = 'jordan'; await act(async () => root.render(createElement(CustomerStorefront)));
  const oldReads = server.fetchMock.mock.calls.filter((call) => call[0].includes('customerId=maya')).length;
  await act(async () => finish(ok(server.feedback.maya))); expect(productNames()[0]).toBe('Utility Overshirt'); expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('No choices saved yet'); expect(container.textContent).not.toContain('Recover feedback request'); expect(server.fetchMock.mock.calls.filter((call) => call[0].includes('customerId=maya'))).toHaveLength(oldReads);
});

it('ignores a deferred previous-customer feedback read after a route change', async () => {
  let finish: (value: Response) => void = () => {}; let held = false;
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation((path: string, init: RequestInit) => {
    if (path === '/api/portal/recommendation-feedback?customerId=maya' && !held) { held = true; return new Promise<Response>((resolve) => { finish = resolve; }); }
    return base(path, init);
  });
  await act(async () => root.render(createElement(CustomerStorefront))); navigation.customerId = 'jordan'; await act(async () => root.render(createElement(CustomerStorefront)));
  await act(async () => finish(ok({ customerId: 'maya', revision: 8, feedback: [{ productId: products[0].id, productName: 'STALE MAYA CHOICE', value: 'more_like_this', updatedAt: '2026-10-29T08:00:00Z' }] })));
  expect(productNames()[0]).toBe('Utility Overshirt'); expect(container.textContent).not.toContain('STALE MAYA CHOICE'); expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('No choices saved yet.');
});

it('preserves explicit checkout and disables feedback while the order confirmation is open or in flight', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); await button('More like Everyday Trench');
  await act(async () => container.querySelector<HTMLButtonElement>('.shop-product .shop-buy')!.click());
  expect(container.querySelector<HTMLDialogElement>('dialog')!.open).toBe(true); expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent === 'Refresh your edit')!.disabled).toBe(true); expect(Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label^="More like "]')).every((node) => node.disabled)).toBe(true);
  await act(async () => container.querySelector<HTMLInputElement>('dialog input[type=checkbox]')!.click()); await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(container.textContent).toContain('receipt-completed'); expect(productNames()).not.toContain('Everyday Trench'); expect(server.fetchMock.mock.calls.filter((call) => call[0] === '/api/portal/orders')).toHaveLength(1); expect(feedbackPosts()).toHaveLength(1);
});

it('shows staff a read-only saved-vote summary and the bounded numeric feedback factor', async () => {
  server.feedback.maya = { customerId: 'maya', revision: 1, feedback: [{ productId: products[1].id, productName: products[1].name, value: 'more_like_this', updatedAt: '2026-10-29T08:00:00Z' }] };
  await act(async () => root.render(createElement(StaffCustomerDetail, { customerId: 'maya' })));
  expect(container.textContent).toContain('Customer feedback'); expect(container.textContent).toContain('Feedback revision 1'); expect(container.textContent).toContain('Explicit feedback (0–12)12'); expect(container.querySelector('[aria-label="Customer recommendation feedback"]')?.textContent).toContain('Everyday Trench'); expect(container.querySelector('[aria-label="Customer recommendation feedback"] button')).toBeNull(); expect(server.fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('retains the last matched staff snapshot during mismatch and adopts new ranks only after matching reads', async () => {
  server.feedback.maya = { customerId: 'maya', revision: 1, feedback: [{ productId: products[1].id, productName: products[1].name, value: 'more_like_this', updatedAt: '2026-10-29T08:00:00Z' }] };
  await act(async () => root.render(createElement(StaffCustomerDetail, { customerId: 'maya' })));
  server.feedback.maya = { customerId: 'maya', revision: 2, feedback: [{ productId: products[2].id, productName: products[2].name, value: 'not_for_me', updatedAt: '2026-10-29T08:00:01Z' }] }; server.contextLag = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(container.textContent).toContain('Waiting for a matching snapshot'); expect(container.querySelector('[aria-label="Customer recommendation feedback"]')?.textContent).toContain('Feedback revision 1'); expect(container.querySelector('[aria-label="Customer recommendation feedback"]')?.textContent).not.toContain('Utility Overshirt');
  server.contextLag = false; await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(container.querySelector('[aria-label="Customer recommendation feedback"]')?.textContent).toContain('Feedback revision 2'); expect(container.querySelector('[aria-label="Customer recommendation feedback"]')?.textContent).toContain('Utility Overshirt'); expect(container.querySelector('.staff-personal-edit')?.textContent).not.toContain('Utility Overshirt'); expect(server.fetchMock.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
});

it('rejects foreign feedback reads and foreign saved-write responses without adopting their votes', async () => {
  server.fetchMock.mockImplementation(async () => ok({ customerId: 'jordan', revision: 8, feedback: [] }));
  await expect(getPortalRecommendationFeedback('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); await expect(getCustomerRecommendationFeedback('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  server.fetchMock.mockImplementation(async (path: string) => path === '/api/portal/session' ? ok({ customerId: 'maya' }) : ok({ customerId: 'jordan', revision: 8, feedback: [] }));
  await expect(setPortalRecommendationFeedback({ customerId: 'maya', productId: products[0].id, value: 'clear', expectedFeedbackRevision: 0, idempotencyKey: 'guarded-vote' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});


it('explains an empty personal edit after the only eligible piece is hidden, and Clear restores its persisted ranking', async () => {
  server.eligibleProducts.maya = [products[0]];
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(productNames()).toEqual(['Soft Knit Cardigan']);
  await button('Not for me: Soft Knit Cardigan');
  expect(productNames()).toEqual([]);
  expect(container.querySelector('.shop-empty-edit')?.textContent).toContain('No pieces currently fit your edit.');
  expect(container.querySelector('.shop-empty-edit')?.textContent).toContain('use Clear to undo a choice');
  expect(container.querySelector('[aria-label="Saved recommendation feedback"]')?.textContent).toContain('Soft Knit Cardigan');
  await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent?.trim() === 'Explore all pieces')!.click());
  expect(productNames()).toHaveLength(3); expect(container.querySelector('.shop-empty-edit')).toBeNull();
  expect(server.feedback.maya.revision).toBe(1);
  await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent?.trim() === 'Back to your edit')!.click());
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
  navigation.customerId = 'jordan'; await act(async () => root.render(createElement(CustomerStorefront)));
  expect(productNames()[0]).toBe('Utility Overshirt'); expect(server.feedback.jordan).toMatchObject({ revision: 0, feedback: [] });
  expect(container.querySelector('.shop-empty-edit')).toBeNull();
  navigation.customerId = 'maya'; await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
  await button('Clear feedback for Soft Knit Cardigan');
  expect(productNames()).toEqual(['Soft Knit Cardigan']); expect(container.querySelector('.shop-empty-edit')).toBeNull();
  expect(server.feedback.maya).toMatchObject({ revision: 2, feedback: [] });
  expect(feedbackPosts().map(([, init]) => JSON.parse(init.body).expectedFeedbackRevision)).toEqual([0, 1]);
  expect(server.fetchMock.mock.calls.filter(([path]) => ['/api/portal/consents', '/api/portal/orders'].includes(path))).toHaveLength(0);
});

it('does not describe loading or failed customer reads as an empty edit', async () => {
  let finish!: (response: Response) => void;
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation((path: string, init: RequestInit) => path === '/api/portal/session' ? new Promise<Response>(resolve => { finish = resolve; }) : base(path, init));
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.textContent).toContain('Preparing your edit'); expect(container.querySelector('.shop-empty-edit')).toBeNull();
  server.contextFailure = true;
  await act(async () => finish(ok({ customerId: 'maya' })));
  expect(container.textContent).toContain('Rank read failed'); expect(container.querySelector('.shop-empty-edit')).toBeNull();
});

it('requires supported feedback and matching revisions before calling an empty ranking current', async () => {
  server.eligibleProducts.maya = [];
  server.feedback.maya.revision = 1; server.contextLag = true;
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.textContent).toContain('changed while loading'); expect(container.querySelector('.shop-empty-edit')).toBeNull();
  server.contextLag = false; await button('Refresh your edit');
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation((path: string, init: RequestInit) => path.startsWith('/api/portal/recommendation-feedback?') ? fail('NOT_CONFIGURED', 'Feedback is unavailable.') : base(path, init));
  await button('Refresh your edit');
  expect(container.querySelector('.shop-empty-edit')).toBeNull();
});

it('withdraws empty guidance on a failed ranking refresh until a successful matching read', async () => {
  server.eligibleProducts.maya = [];
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
  server.contextFailure = true; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('Rank read failed'); expect(container.querySelector('.shop-empty-edit')).toBeNull();
  server.contextFailure = false; await button('Refresh your edit');
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
});

it('does not use an old customer empty snapshot or a foreign customer response as empty proof', async () => {
  server.eligibleProducts.maya = [];
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.querySelector('.shop-empty-edit')).not.toBeNull();
  let finish!: (response: Response) => void;
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation((path: string, init: RequestInit) => path === '/api/portal/customer?customerId=jordan' ? new Promise<Response>(resolve => { finish = resolve; }) : base(path, init));
  navigation.customerId = 'jordan'; await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.querySelector('.shop-empty-edit')).toBeNull();
  await act(async () => finish(ok(server.context('maya'))));
  expect(container.textContent).toContain('store session changed'); expect(container.querySelector('.shop-empty-edit')).toBeNull();
});


it('does not infer an empty ranked result when the customer response omits recommendations', async () => {
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation((path: string, init: RequestInit) => path.startsWith('/api/portal/customer?') ? ok({ ...server.context('maya'), recommendations: undefined }) : base(path, init));
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(container.querySelector('.shop-empty-edit')).toBeNull();
});
