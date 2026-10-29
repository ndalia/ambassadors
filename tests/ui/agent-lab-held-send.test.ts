// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AgentLab from '../../src/app/(workspace)/agent-lab/page';
import type { Customer } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'operator_demo', selectedCustomerId: 'maya', busy: false, customers: [] as Customer[], selectCustomer: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/components/TelegramFeedbackRefreshStatus', () => ({ TelegramFeedbackRefreshStatus: () => null }));
vi.mock('../../src/components/A2UITaskSurface', () => ({ A2UITaskSurface: () => null }));
vi.mock('../../src/components/CustomerReasoningPanel', () => ({ CustomerReasoningPanel: () => null }));
const at = '2026-10-29T12:00:00Z';
const people: Customer[] = ['maya', 'jordan'].map((id) => ({ id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: ['classic'], preferredColors: ['navy'], size: 'M', budgetCents: 15000, consented: true }));
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let container: HTMLDivElement; let finishSend: (response: Response) => void; const fetchMock = vi.fn();
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((target) => target.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label + ': ' + container.textContent); target.click(); }); }
async function render() { await act(async () => root.render(createElement(AgentLab))); }
async function inspect(open = true) { await act(async () => { const details = container.querySelector<HTMLDetailsElement>('.workflow-inspector')!; details.open = open; details.dispatchEvent(new Event('toggle', { bubbles: true })); }); }
const writes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
const receipt = () => ({ id: 'original-maya-receipt', customerId: 'maya', taskId: 'task-maya', taskVersion: 2, status: 'accepted', recipientMasked: 'fixture chat', provider: 'telegram', createdAt: at, updatedAt: at });
async function startHeldSend() { await render(); expect(fetchMock.mock.calls.some(([path]) => path.includes('/agent/'))).toBe(false); await inspect(); await click('Check connection'); await click('Send to Telegram for Maya'); expect(writes()).toHaveLength(1); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear(); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.persona = 'operator_demo'; session.selectedCustomerId = 'maya'; session.customers = people; localStorage.setItem('ambassadors.agentTask.maya', 'task-maya'); localStorage.setItem('ambassadors.agentTask.jordan', 'task-jordan');
  fetchMock.mockReset().mockImplementation((path: string, init: RequestInit) => {
    const id = path.split('/')[4]; const profile = people.find((person) => person.id === id)!;
    if (path.endsWith('/recommendation-preview')) return ok({ customerId: id, checkedAt: at, profileRevision: 1, brainRevision: null, feedbackRevision: 0, preferences: { styles: { values: ['classic'], source: 'profile' }, colors: { values: ['navy'], source: 'profile' } }, recommendations: [] });
    if (path.endsWith('/context')) return ok({ customer: profile, revision: 1, feedbackRevision: 0, recommendations: [] });
    if (path.startsWith('/api/v1/customer-experiences?')) return ok({ customerId: new URLSearchParams(path.split('?')[1]).get('customerId'), commands: [], total: 0, limit: 50 });
    if (path.endsWith('/brain')) return ok({ agent: { id: 'agent-' + id, customerId: id }, profile, memories: [], revision: 1 });
    if (/\/tasks\/task-[^/]+$/.test(path)) return ok({ id: 'task-' + id, agentId: 'agent-' + id, customerId: id, kind: 'prepare_recommendations', state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready', brainRevision: 1 }, createdAt: at, updatedAt: at });
    if (path.endsWith('/surface')) return ok({ taskId: 'task-' + id, expectedVersion: 2, messages: [] });
    if (path.endsWith('/reasoning')) return ok({ id: 'reasoning-' + id, customerId: id, taskId: 'task-' + id, taskVersion: 2, status: 'ready', result: { summary: 'Fixture summary', topProductId: 'fixture', message: 'Fixture message', candidateRationales: [], metadata: { model: 'fixture', responseId: 'fixture', inputTokens: 0, outputTokens: 0 } }, createdAt: at, updatedAt: at });
    if (path.endsWith('/outreach')) return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'No saved draft' } }), { status: 404 });
    if (path.endsWith('/outreach/telegram/preview')) return ok({ taskId: 'task-' + id, customerId: id, expectedVersion: 2, message: 'Original message for ' + id, buttons: [], a2uiMessages: [] });
    if (path === '/api/v1/notifications/telegram/status') return ok({ enabled: true, configured: true, recipientMasked: 'fixture chat', missing: [], provider: 'telegram' });
    if (path.endsWith('/outreach/telegram/send') && init.method === 'POST') return new Promise<Response>((resolve) => { finishSend = resolve; });
    if (path.endsWith('/catalog')) return ok([]);
    if (path === '/api/a2a/agent-card') return new Response(JSON.stringify({ name: 'Ambassadors', version: '1', skills: [] }));
    throw new Error('Unexpected effect ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('keeps Start experience blocked after closing the real delivery panel until its held send actually completes', async () => {
  await startHeldSend(); expect(button("Start Maya's experience")?.disabled).toBe(true); await inspect(false);
  expect(button("Start Maya's experience")?.disabled).toBe(true); await click("Start Maya's experience"); expect(writes()).toHaveLength(1);
  await act(async () => finishSend(ok(receipt()))); expect(button("Start Maya's experience")?.disabled).toBe(false); expect(container.textContent).not.toContain('original-maya-receipt');
});
it.each(['customer', 'role'])('keeps new delivery controls blocked across a %s switch and releases only after the original send settles', async (change) => {
  await startHeldSend(); if (change === 'customer') session.selectedCustomerId = 'jordan'; else session.persona = 'manager_demo'; await render();
  const name = change === 'customer' ? 'Jordan' : 'Maya'; expect(button("Start " + name + "'s experience")?.disabled).toBe(true);
  await inspect(); expect(button('Check connection')?.disabled).toBe(true); await click('Check connection'); expect(writes()).toHaveLength(1);
  await act(async () => finishSend(ok(receipt()))); expect(button("Start " + name + "'s experience")?.disabled).toBe(false); expect(button('Check connection')?.disabled).toBe(false);
  expect(container.textContent).not.toContain('original-maya-receipt'); expect(writes()).toHaveLength(1);
});
