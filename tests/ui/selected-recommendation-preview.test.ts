// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AgentLab from '../../src/app/(workspace)/agent-lab/page';
import type { Customer, CustomerContextView, CustomerRecommendationPreview } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'operator_demo', selectedCustomerId: 'maya', busy: false, customers: [] as Customer[], selectCustomer: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/TelegramFeedbackRefreshStatus', () => ({ TelegramFeedbackRefreshStatus: () => null }));
vi.mock('../../src/components/TelegramDeliveryPanel', () => ({ TelegramDeliveryPanel: () => null }));
vi.mock('../../src/components/A2UITaskSurface', () => ({ A2UITaskSurface: () => null }));
vi.mock('../../src/components/CustomerReasoningPanel', () => ({ CustomerReasoningPanel: () => null }));
const people: Customer[] = ['maya', 'jordan'].map((id) => ({ id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: ['technical'], preferredColors: ['olive'], size: 'M', budgetCents: 15000, consented: true }));
const products = ['overshirt-olive-01', 'shirt-navy-01', 'jacket-navy-01', 'polo-navy-01'].map((id, index) => ({ id, name: 'Candidate ' + 'ABCD'[index], category: 'Outerwear', color: index ? 'navy' : 'olive', tags: [index ? 'classic' : 'technical'], priceCents: 8000, isSale: false, imageHint: '' }));
const ranked = (start: number): CustomerContextView['recommendations'] => products.slice(start, start + 3).map((product) => ({ product, score: 80, reason: 'Saved ranking evidence for ' + product.name, factors: { style: 10, color: 10, budget: 10, sale: 0, stock: 10, feedback: 0 } }));
const context = (id: string): CustomerContextView => ({ customer: people.find((person) => person.id === id)!, notes: '', revision: 4, feedbackRevision: 2, updatedAt: '', source: 'manual', messagePreference: 'proactive', purchaseHistory: [], recommendations: ranked(0) });
const checkedAt = '2026-10-29T12:00:00Z';
const preview = (id = 'maya'): CustomerRecommendationPreview => ({ customerId: id, checkedAt, profileRevision: 4, brainRevision: 6, feedbackRevision: 2, preferences: { styles: { values: ['classic'], source: 'customer_confirmed' }, colors: { values: ['navy'], source: 'customer_confirmed' } }, recommendations: ranked(1) });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let container: HTMLDivElement; let historical: boolean; const fetchMock = vi.fn(); let previewRead: (id: string) => Response | Promise<Response>; let brainRead: null | (() => Response | Promise<Response>);
const previewCalls = () => fetchMock.mock.calls.filter(([path]) => path.endsWith('/recommendation-preview'));
const card = (id = 'maya') => container.querySelectorAll<HTMLElement>('.experience-person')[id === 'maya' ? 0 : 1];
const candidates = (id = 'maya') => Array.from(card(id).querySelectorAll('.experience-personal-edit li strong')).map((item) => item.textContent);
const canonicalCalls = () => fetchMock.mock.calls.filter(([path]) => path.includes('/agent/'));
const brainFixture = () => ({ agent: { id: 'agent-maya', customerId: 'maya', status: 'active', createdAt: checkedAt }, profile: people[0], revision: 6, memories: [] });
async function render() { await act(async () => root.render(createElement(AgentLab))); }
async function inspect(open = true) { await act(async () => { const details = container.querySelector<HTMLDetailsElement>('.workflow-inspector')!; details.open = open; details.dispatchEvent(new Event('toggle', { bubbles: true })); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); localStorage.clear(); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; session.customers = people; historical = false; brainRead = null; previewRead = (id) => ok(preview(id)); fetchMock.mockReset().mockImplementation((path: string) => {
    if (path.endsWith('/recommendation-preview')) return previewRead(path.split('/')[4]);
    if (path.endsWith('/context')) return ok(context(path.split('/')[4]));
    if (path.startsWith('/api/v1/customer-experiences?')) { const id = new URLSearchParams(path.split('?')[1]).get('customerId'); const commands = historical && id === 'maya' ? [{ id: 'experience-maya', customerId: 'maya', customerName: 'Maya Chen', state: 'accepted', step: 'done', effectiveOutcome: 'accepted', version: 5, attempt: 1, taskId: 'saved-task', taskVersion: 2, reasoningReceiptId: 'saved-reasoning', deliveryReceiptId: 'saved-delivery', reasonCode: null, createdAt: checkedAt, updatedAt: checkedAt, expiresAt: checkedAt }] : []; return ok({ customerId: id, commands, total: commands.length, limit: 50 }); }
    if (path.endsWith('/brain')) return brainRead ? brainRead() : historical ? ok(brainFixture()) : new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'No saved brain' } }), { status: 404 });
    if (historical && path.endsWith('/tasks/saved-task')) return ok({ id: 'saved-task', agentId: 'agent-maya', customerId: 'maya', kind: 'prepare_recommendations', state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready', brainRevision: 3 }, createdAt: checkedAt, updatedAt: checkedAt });
    if (historical && path.endsWith('/surface')) return ok({ taskId: 'saved-task', expectedVersion: 2, messages: [] });
    if (historical && path.endsWith('/reasoning')) return ok({ id: 'saved-reasoning', taskId: 'saved-task', customerId: 'maya', taskVersion: 2, status: 'ready', result: { summary: 'Original summary', topProductId: products[0].id, message: 'Original message', candidateRationales: [{ productId: products[0].id, priceCents: 8000, rationale: 'Original historical rationale' }], metadata: { model: 'fixture', responseId: 'fixture', inputTokens: 1, outputTokens: 1 } }, createdAt: checkedAt, updatedAt: checkedAt });
    if (historical && path.endsWith('/outreach')) return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'No saved outreach' } }), { status: 404 });
    if (path.endsWith('/catalog')) return ok(products);
    if (path === '/api/a2a/agent-card') return new Response(JSON.stringify({ name: 'Ambassadors', version: '1', skills: [] }));
    throw new Error('Unexpected read ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('uses effective classic/navy B/C/D for the selected Operator while profile technical/olive remains A/B/C elsewhere', async () => {
  await render(); expect(candidates()).toEqual(['Candidate B', 'Candidate C', 'Candidate D']); expect(candidates('jordan')).toEqual(['Candidate A', 'Candidate B', 'Candidate C']);
  expect(previewCalls()).toHaveLength(1); expect(previewCalls()[0][0]).toBe('/api/v1/customers/maya/recommendation-preview');
  expect(card().querySelector('.experience-portrait img')?.getAttribute('src')).toBe(card().querySelector('.experience-personal-edit li img')?.getAttribute('src'));
  expect(card().textContent).toContain('classic'); expect(card().textContent).toContain('navy'); expect(card().textContent).toContain('Confirmed by customer'); expect(card().textContent).toContain('Saved profile');
  expect(card('jordan').textContent).toContain('Profile-based'); expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});
it('never requests a memory-bearing preview for Manager or background customer cards', async () => {
  session.persona = 'manager_demo'; await render(); expect(previewCalls()).toHaveLength(0); expect(candidates()).toEqual(['Candidate A', 'Candidate B', 'Candidate C']); expect(card().textContent).toContain('Profile-based');
});
it('renders an intentional empty confirmed preference separately from a profile-sourced field', async () => {
  previewRead = () => ok({ ...preview(), preferences: { styles: { values: [], source: 'customer_confirmed' }, colors: { values: ['olive'], source: 'profile' } } }); await render();
  const preferences = card().querySelector('[aria-label="Effective recommendation preferences"]')!;
  expect(preferences.textContent).toContain('StylesNone'); expect(preferences.textContent).toContain('Confirmed by customer'); expect(preferences.textContent).toContain('Colorsolive'); expect(preferences.textContent).toContain('Saved profile');
});
it('has no profile-candidate fallback or product portrait while the initial preview is held or unavailable', async () => {
  let finish!: (value: Response) => void; previewRead = () => new Promise((resolve) => { finish = resolve; }); await render();
  expect(candidates()).toEqual([]); expect(card().querySelector('.experience-portrait img')).toBeNull(); expect(card().querySelector('time')).toBeNull();
  await act(async () => finish(new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Unavailable preview' } }), { status: 503 })));
  expect(candidates()).toEqual([]); expect(card().textContent).toContain('Preview unavailable'); expect(card().querySelector('time')).toBeNull();
  expect(canonicalCalls()).toHaveLength(0);
  expect(Array.from(card().querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === "Start Maya's experience")?.disabled).toBe(false);
});
it('retains a dated same-customer preview during held or failed refresh without inventing a new success time', async () => {
  await render(); let finish!: (value: Response) => void; previewRead = () => new Promise((resolve) => { finish = resolve; });
  await act(async () => vi.advanceTimersByTimeAsync(5000)); expect(candidates()).toEqual(['Candidate B', 'Candidate C', 'Candidate D']); expect(card().textContent).toContain('snapshot'); expect(card().querySelector('time')?.dateTime).toBe(checkedAt);
  await act(async () => finish(ok({ ...preview(), checkedAt: 'invalid' }))); expect(candidates()).toEqual(['Candidate B', 'Candidate C', 'Candidate D']); expect(card().querySelector('time')?.dateTime).toBe(checkedAt); expect(card().textContent).toContain('snapshot');
});
it('keeps saved-request recovery available even when the advisory preview fails', async () => {
  localStorage.setItem('ambassadors.customerExperience.pending.operator_demo.maya', 'original-pending-key'); previewRead = () => Promise.reject(new TypeError('Preview offline')); await render();
  const recovery = Array.from(card().querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Recover saved experience request');
  expect(recovery?.disabled).toBe(false); expect(localStorage.getItem('ambassadors.customerExperience.pending.operator_demo.maya')).toBe('original-pending-key');
});
it('does not rerank an original accepted experience when a new observed preview changes', async () => {
  historical = true; await render(); expect(canonicalCalls()).toHaveLength(0); expect(container.querySelector('.experience-result')).toBeNull();
  await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'View original experience')!.click());
  const original = container.querySelector('.experience-result')!; expect(original.textContent).toContain('Candidate A'); expect(original.textContent).toContain('Original historical rationale');
  previewRead = () => ok({ ...preview(), checkedAt: '2026-10-29T12:05:00Z', recommendations: [...ranked(1)].reverse() }); await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(candidates()).toEqual(['Candidate D', 'Candidate C', 'Candidate B']); expect(container.querySelector('.experience-result')?.textContent).toBe(original.textContent);
  expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});
it('keeps initial preview, selection and polling free of canonical inspector reads until explicit inspection', async () => {
  await render(); await act(async () => vi.advanceTimersByTimeAsync(15000)); expect(canonicalCalls()).toHaveLength(0);
  session.selectedCustomerId = 'jordan'; await render(); await act(async () => vi.advanceTimersByTimeAsync(5000)); expect(canonicalCalls()).toHaveLength(0);
  const run = () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Run agent'); expect(run()?.disabled).toBe(true);
  await inspect(); expect(canonicalCalls().map(([path]) => path)).toEqual(['/api/v1/customers/jordan/agent/brain']); expect(run()?.disabled).toBe(false);
});
it.each(['close', 'customer', 'role'])('stops a late inspector load before chained task reads after %s', async (change) => {
  historical = true; let finish!: (response: Response) => void; brainRead = () => new Promise((resolve) => { finish = resolve; }); await render(); await inspect(); expect(canonicalCalls()).toHaveLength(1);
  if (change === 'close') await inspect(false);
  else { if (change === 'customer') session.selectedCustomerId = 'jordan'; else session.persona = 'manager_demo'; await render(); }
  await act(async () => finish(ok(brainFixture()))); await act(async () => vi.advanceTimersByTimeAsync(15000)); expect(canonicalCalls()).toHaveLength(1);
  session.selectedCustomerId = 'maya'; session.persona = 'operator_demo'; await render(); expect(container.querySelector<HTMLDetailsElement>('.workflow-inspector')?.open).toBe(false); expect(canonicalCalls()).toHaveLength(1);
});
it('halts task and reasoning polling when inspection closes while retaining the verified original card', async () => {
  historical = true; await render(); await inspect(); expect(container.querySelector('.experience-result')?.textContent).toContain('Original historical rationale');
  await inspect(false); const count = canonicalCalls().length; await act(async () => vi.advanceTimersByTimeAsync(15000)); expect(canonicalCalls()).toHaveLength(count);
  expect(container.querySelector('.experience-result')?.textContent).toContain('Original historical rationale');
});
it('does not continue from a held task read into surface, reasoning or outreach reads after inspection closes', async () => {
  historical = true; const originalFetch = fetchMock.getMockImplementation()!; let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, init: RequestInit) => path.endsWith('/tasks/saved-task') ? new Promise((resolve) => { finish = resolve; }) : originalFetch(path, init));
  await render(); await inspect(); expect(canonicalCalls()).toHaveLength(2); await inspect(false);
  await act(async () => finish(ok({ id: 'saved-task', agentId: 'agent-maya', customerId: 'maya', kind: 'prepare_recommendations', state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready', brainRevision: 3 }, createdAt: checkedAt, updatedAt: checkedAt })));
  await act(async () => vi.advanceTimersByTimeAsync(10000)); expect(canonicalCalls()).toHaveLength(2); expect(container.querySelector('.experience-result')).toBeNull();
});
