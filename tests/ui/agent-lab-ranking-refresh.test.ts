// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AgentLab from '../../src/app/(workspace)/agent-lab/page';
import type { Customer, CustomerContextView } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'operator_demo', selectedCustomerId: 'maya', busy: false, customers: [] as Customer[], selectCustomer: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
vi.mock('../../src/components/TelegramFeedbackRefreshStatus', () => ({ TelegramFeedbackRefreshStatus: () => null }));
vi.mock('../../src/components/TelegramDeliveryPanel', () => ({ TelegramDeliveryPanel: () => null }));
const people: Customer[] = [{ id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true }, { id: 'jordan', name: 'Jordan Lee', segment: 'loyal', preferredStyles: ['technical'], preferredColors: ['olive'], size: 'L', budgetCents: 20000, consented: true }];
const view = (id: string, productName = 'Initial pick', feedbackRevision = 0): CustomerContextView => ({ customer: people.find((person) => person.id === id)!, notes: '', revision: 2, feedbackRevision, updatedAt: '', source: 'manual', messagePreference: 'proactive', purchaseHistory: [], recommendations: [{ product: { id: 'product-' + productName, name: productName, category: 'Outerwear', color: 'olive', tags: [], priceCents: 8800, isSale: false, imageHint: '' }, score: 80, reason: 'A canonical current match.', factors: { style: 10, color: 10, budget: 10, stock: 10, sale: 0, feedback: 5 } }] });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let container: HTMLDivElement; let experienceState: 'empty' | 'needs_attention' | 'unavailable'; const fetchMock = vi.fn(); let contextHandler: (id: string) => Response | Promise<Response>;
const contextCalls = () => fetchMock.mock.calls.filter(([path]) => path.endsWith('/context'));
async function render() { await act(async () => root.render(createElement(AgentLab))); }
async function refresh() { await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.trim() === 'Refresh state')!.click()); }
function card(id = 'maya') { return container.querySelectorAll<HTMLElement>('.experience-person')[id === 'maya' ? 0 : 1]; }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'manager_demo'; session.selectedCustomerId = 'maya'; session.customers = people; experienceState = 'empty'; localStorage.clear(); sessionStorage.clear(); contextHandler = (id) => ok(view(id)); fetchMock.mockReset();
  fetchMock.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/customer-experiences?')) { const id = new URLSearchParams(path.split('?')[1]).get('customerId'); if (experienceState === 'unavailable') return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Unavailable' } }), { status: 503 }); return ok({ customerId: id, commands: experienceState === 'empty' ? [] : [{ id: 'experience-' + id, customerId: id, customerName: id, state: 'needs_attention', effectiveOutcome: null, version: 4, attempt: 1, step: 'delivery', reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T17:00:00Z', updatedAt: '2026-10-29T17:00:00Z', expiresAt: '2026-10-29T17:15:00Z' }], total: experienceState === 'empty' ? 0 : 1, limit: 50 }); }
    if (path.endsWith('/context')) return contextHandler(path.split('/')[4]);
    if (path.endsWith('/brain')) return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'No brain yet' } }), { status: 404 });
    if (path.endsWith('/catalog')) return ok([]);
    if (path === '/api/a2a/agent-card') return new Response(JSON.stringify({ name: 'Ambassadors', version: '1', skills: [] }));
    throw new Error('Unexpected ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('refreshes selected ranking without a reload and keeps header preferences aligned with its exact context', async () => {
  await render(); expect(contextCalls()).toHaveLength(2); expect(card().textContent).toContain('Initial pick');
  contextHandler = (id) => ok({ ...view(id, 'Updated olive pick', 4), customer: { ...people[0], preferredStyles: ['technical'], preferredColors: ['olive'], budgetCents: 9000, size: 'S' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(contextCalls()).toHaveLength(3); expect(card().textContent).toContain('Updated olive pick'); expect(card().querySelector('.experience-edit-label')?.textContent).toBe('Profile-based edit'); expect(card().textContent).toContain('Last checked'); expect(card().textContent).toContain('Profile revision 2 · feedback revision 4'); expect(card().textContent).toContain('$90 budget'); expect(card().textContent).toContain('Size S · olive'); expect(card().textContent).toContain('technical'); expect(card('jordan').textContent).toContain('Initial pick'); expect(people[0].budgetCents).toBe(15000);
  contextHandler = (id) => ok(view(id, 'Manually refreshed pick', 5)); await refresh(); expect(card().textContent).toContain('Manually refreshed pick'); expect(contextCalls()).toHaveLength(4);
});
it('does not overlap selected reads or poll in a hidden tab, and marks failed refreshes as snapshots', async () => {
  await render(); let finish!: (response: Response) => void; contextHandler = () => new Promise<Response>((resolve) => { finish = resolve; });
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(contextCalls()).toHaveLength(3);
  await act(async () => finish(ok(view('maya', 'Latest pick', 2)))); Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(contextCalls()).toHaveLength(3);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); contextHandler = () => Promise.reject(new TypeError('offline')); await act(async () => document.dispatchEvent(new Event('visibilitychange'))); expect(card().textContent).toContain('Latest pick'); expect(card().textContent).toContain('Profile-based edit snapshot'); expect(container.textContent).toContain('Profile-based ranking could not refresh');
});
it('discards deferred customer and role results and rejects a response for the wrong customer', async () => {
  await render(); let finishMaya!: (response: Response) => void; contextHandler = (id) => id === 'maya' ? new Promise<Response>((resolve) => { finishMaya = resolve; }) : ok(view('jordan', 'Jordan current', 2));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); session.selectedCustomerId = 'jordan'; await render(); await act(async () => finishMaya(ok(view('maya', 'Late Maya', 8)))); expect(container.textContent).not.toContain('Late Maya'); expect(card('jordan').textContent).toContain('Jordan current');
  let finishOperator!: (response: Response) => void; contextHandler = (id) => id === 'jordan' ? new Promise<Response>((resolve) => { finishOperator = resolve; }) : ok(view(id)); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  session.persona = 'maya'; await render(); await act(async () => finishOperator(ok(view('jordan', 'Late operator', 9)))); session.persona = 'manager_demo'; contextHandler = (id) => ok(view(id, 'Manager current', 3)); await render(); expect(container.textContent).not.toContain('Late operator'); expect(card('jordan').textContent).toContain('Manager current');
  contextHandler = () => ok(view('maya', 'Wrong customer')); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(card('jordan').textContent).toContain('Manager current'); expect(card('jordan').textContent).not.toContain('Wrong customer'); expect(container.textContent).toContain('does not match this customer');
});

it('keeps the managed inspector read-only while saved status is unavailable or uncertain', async () => {
  experienceState = 'unavailable'; await render(); const workflowButton = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label);
  expect(workflowButton('Run agent')?.disabled).toBe(true); expect(workflowButton('Step through with A2UI')?.disabled).toBe(true);
  experienceState = 'needs_attention'; await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(container.textContent).toContain('managed by the worker'); expect(workflowButton('Run agent')?.disabled).toBe(true); expect(workflowButton('Step through with A2UI')?.disabled).toBe(true);
  expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});

it('blocks legacy inspector effects while an unconfirmed durable submission survives reload', async () => {
  localStorage.setItem('ambassadors.customerExperience.pending.manager_demo.maya', 'pending-maya-request'); await render();
  expect(card().textContent).toContain('Recover saved experience request');
  for (const label of ['Run agent', 'Step through with A2UI']) expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label)?.disabled).toBe(true);
});

it('dates cached edits and preserves the last successful check during held refresh, failure and retry', async () => {
  await render(); const first = '2026-10-29T12:00:00.000Z';
  const label = () => card().querySelector('.experience-edit-label')?.textContent;
  const checked = (id = 'maya') => card(id).querySelector('time')?.getAttribute('datetime');
  expect(label()).toBe('Profile-based edit'); expect(checked()).toBe(first); expect(card('jordan').textContent).toContain('Profile-based edit snapshot'); expect(checked('jordan')).toBe(first);
  let finish!: (response: Response) => void; contextHandler = () => new Promise(resolve => { finish = resolve; });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(label()).toBe('Checking profile-based edit…'); expect(card().textContent).toContain('Initial pick'); expect(checked()).toBe(first);
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(contextCalls()).toHaveLength(3); expect(label()).toBe('Checking profile-based edit…'); expect(checked()).toBe(first);
  await act(async () => finish(new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Read failed' } }), { status: 500 })));
  expect(label()).toBe('Profile-based edit snapshot'); expect(checked()).toBe(first); expect(card().textContent).toContain('Initial pick');
  contextHandler = () => new Promise(resolve => { finish = resolve; });
  await act(async () => { Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.trim() === 'Refresh state')!.click(); });
  expect(label()).toBe('Checking profile-based edit…'); expect(checked()).toBe(first); expect(container.textContent).not.toContain('Profile-based ranking could not refresh');
  vi.setSystemTime(new Date('2026-10-29T12:01:00Z')); await act(async () => finish(ok(view('maya', 'Verified new pick', 7))));
  expect(label()).toBe('Profile-based edit'); expect(checked()).toBe('2026-10-29T12:01:00.000Z'); expect(card().textContent).toContain('Verified new pick'); expect(checked('jordan')).toBe(first);
  expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});

it('shows initial checking and unavailable states without inventing a last checked time', async () => {
  let finish!: (response: Response) => void;
  contextHandler = id => id === 'maya' ? new Promise(resolve => { finish = resolve; }) : ok(view(id));
  await render(); expect(card().textContent).toContain('Checking profile-based edit…'); expect(card().querySelector('time')).toBeNull();
  await act(async () => finish(new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Unavailable ranking' } }), { status: 503 })));
  expect(card().textContent).toContain('Profile-based edit unavailable'); expect(card().querySelector('time')).toBeNull();
});
