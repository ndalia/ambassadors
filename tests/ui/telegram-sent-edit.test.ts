// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelegramFeedbackRefreshStatus } from '../../src/components/TelegramFeedbackRefreshStatus';
import type { CustomerAgentTaskView, CustomerBrainView } from '../../src/lib/api-client';
import type { CustomerTaskReasoning, LocalTelegramPreview, LocalTelegramReceipt, TelegramFeedbackRefreshCommand } from '../../src/contracts';
const command = (customerId = 'maya', id = 'refresh-1'): TelegramFeedbackRefreshCommand => ({ id, customerId, sourceTaskId: 'source-task', sourceProductId: 'olive-jacket', sourceReceiptId: 'source-receipt', feedbackRevision: 3, brainRevision: 5, state: 'accepted', step: 'done', version: 2, reasonCode: null, taskId: 'fresh-task', taskVersion: 2, reasoningReceiptId: 'reasoning-receipt', deliveryReceiptId: 'delivery-receipt', createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:02:00Z' });
const task = (customerId = 'maya'): CustomerAgentTaskView => ({ id: 'fresh-task', customerId, agentId: 'agent', kind: 'prepare_recommendations', state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready', brainRevision: 5 }, createdAt: '', updatedAt: '' });
const brain = (customerId = 'maya'): CustomerBrainView => ({ agent: { id: 'agent', customerId, status: 'active', createdAt: '' }, profile: { id: customerId, name: customerId, segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'M', budgetCents: 10000, consented: true }, memories: [], revision: 5 });
const receipt = (customerId = 'maya'): LocalTelegramReceipt => ({ id: 'delivery-receipt', customerId, taskId: 'fresh-task', taskVersion: 2, status: 'accepted', recipientMasked: 'private', provider: 'telegram', createdAt: '', updatedAt: '' });
const preview = (customerId = 'maya'): LocalTelegramPreview => ({ taskId: 'fresh-task', customerId, expectedVersion: 2, message: 'Sent personal edit for ' + customerId, buttons: [], a2uiMessages: [] as never, productCards: [{ productId: 'olive-jacket', productName: 'Sent Olive Jacket', priceCents: 9800, rationale: 'Canonical rationale for this exact item.', imageUrl: 'https://images.example.test/olive.jpg', imageAlt: 'Sent olive jacket', feedbackRevision: 3, keyboardRows: [['explain_product', 'choose_product']], buttons: [{ actionName: 'explain_product', label: 'Why this', sourceComponentId: 'why-olive' }, { actionName: 'choose_product', label: 'Choose this', sourceComponentId: 'choose-olive' }] }] });
const reasoning = (): CustomerTaskReasoning => ({ id: 'reasoning-receipt', customerId: 'maya', taskId: 'fresh-task', taskVersion: 2, status: 'ready', createdAt: '', updatedAt: '', result: { summary: 'Accepted reasoning', topProductId: 'olive-jacket', message: 'Sent personal edit for maya', candidateRationales: [{ productId: 'olive-jacket', priceCents: 9800, rationale: 'Canonical rationale for this exact item.' }], metadata: { model: 'model', responseId: 'response', inputTokens: 5, outputTokens: 5 } } });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(); let root: Root; let container: HTMLDivElement;
let taskValue: CustomerAgentTaskView; let brainValue: CustomerBrainView; let receiptValue: LocalTelegramReceipt; let previewValue: LocalTelegramPreview;
let reasoningValue: CustomerTaskReasoning;
let pendingTask: (() => Promise<Response>) | null;
async function render(customerId = 'maya', persona: 'operator_demo' | 'manager_demo' = 'operator_demo') { await act(async () => root.render(createElement(TelegramFeedbackRefreshStatus, { customerId, persona }))); }
async function viewSent() { await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'View sent edit')!.click()); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); fetchMock.mockReset(); taskValue = task(); brainValue = brain(); receiptValue = receipt(); previewValue = preview(); reasoningValue = reasoning(); pendingTask = null;
  fetchMock.mockImplementation((path: string) => {
    const customerId = path.split('/')[4];
    if (path.endsWith('/telegram-feedback-refreshes')) return ok({ customerId, commands: customerId === 'maya' ? [command()] : [] });
    if (path.endsWith('/tasks/fresh-task')) return pendingTask ? pendingTask() : ok(taskValue);
    if (path.includes('/delivery?')) return ok(receiptValue);
    if (path.endsWith('/brain')) return ok(brainValue);
    if (path.endsWith('/reasoning')) return ok(reasoningValue);
    if (path.endsWith('/preview')) return ok(previewValue);
    throw new Error('Unexpected ' + path);
  }); vi.stubGlobal('fetch', fetchMock); localStorage.clear(); sessionStorage.clear(); localStorage.setItem('ambassadors.agentTask.maya', 'original-task'); sessionStorage.setItem('ambassadors.experienceTask.maya', 'original-task'); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('explicitly loads the exact accepted task and receipt, then renders canonical cards without changing original experience state', async () => {
  await render(); expect(fetchMock).toHaveBeenCalledTimes(1); await viewSent(); expect(container.textContent).toContain('Sent personal edit for maya'); expect(container.textContent).toContain('Sent Olive Jacket'); expect(container.textContent).toContain('context 5 · feedback 3'); expect(container.textContent).toContain('product names and artwork reflect the current catalog'); expect(container.querySelector('img')?.getAttribute('src')).toBe(previewValue.productCards![0].imageUrl); expect(container.querySelector('[aria-label="Telegram product card preview"]')?.querySelectorAll('button')).toHaveLength(0);
  expect(fetchMock.mock.calls.map(([path]) => path)).toContain('/api/v1/customers/maya/agent/tasks/fresh-task/outreach/telegram/delivery?receiptId=delivery-receipt'); expect(fetchMock.mock.calls.every(([, input]) => input.method === 'GET')).toBe(true); expect(localStorage.getItem('ambassadors.agentTask.maya')).toBe('original-task'); expect(sessionStorage.getItem('ambassadors.experienceTask.maya')).toBe('original-task');
});
it.each(['task customer', 'task id', 'task version', 'task brain', 'receipt customer', 'receipt id', 'receipt version', 'receipt status', 'brain customer', 'brain revision', 'reasoning receipt', 'reasoning version'] as const)('rejects a mismatched %s before reading a possibly recomputed preview', async (field) => {
  if (field === 'task customer') taskValue.customerId = 'jordan'; if (field === 'task id') taskValue.id = 'different-task'; if (field === 'task version') taskValue.version = 3; if (field === 'task brain') taskValue.checkpoint.brainRevision = 6;
  if (field === 'receipt customer') receiptValue.customerId = 'jordan'; if (field === 'receipt id') receiptValue.id = 'different-receipt'; if (field === 'receipt version') receiptValue.taskVersion = 3; if (field === 'receipt status') receiptValue.status = 'unknown'; if (field === 'brain customer') brainValue.agent.customerId = 'jordan'; if (field === 'brain revision') brainValue.revision = 6;
  if (field === 'reasoning receipt') reasoningValue.id = 'different-reasoning'; if (field === 'reasoning version') reasoningValue.taskVersion = 99;
  await render(); await viewSent(); expect(container.textContent).toContain('Sent edit unavailable'); expect(container.querySelectorAll('img')).toHaveLength(0); expect(fetchMock.mock.calls.some(([path]) => path.endsWith('/preview'))).toBe(false);
});
it.each(['feedback', 'preview version', 'preview customer'] as const)('does not label a changed %s preview as the original sent cards', async (field) => {
  if (field === 'feedback') previewValue.productCards![0].feedbackRevision = 4; if (field === 'preview version') previewValue.expectedVersion = 3; if (field === 'preview customer') previewValue.customerId = 'jordan';
  await render(); await viewSent(); expect(container.textContent).toContain('Sent edit unavailable'); expect(container.querySelectorAll('img')).toHaveLength(0);
});
it('drops a delayed accepted-task read after a customer or persona switch', async () => {
  let finish!: (response: Response) => void; pendingTask = () => new Promise<Response>((resolve) => { finish = resolve; }); await render(); await viewSent(); await render('jordan'); await act(async () => finish(ok(task()))); expect(container.textContent).not.toContain('Sent personal edit for maya'); expect(container.querySelector('[aria-label="Accepted Telegram task preview"]')).toBeNull();
  await render(); await viewSent(); const releaseOperator = finish; await render('maya', 'manager_demo'); pendingTask = null; await viewSent(); expect(container.textContent).toContain('Sent personal edit for maya');
  await act(async () => releaseOperator(ok({ ...task(), version: 99 }))); expect(container.textContent).not.toContain('Sent edit unavailable');
});

it('retries an unavailable preview with reads only when View sent edit is chosen again', async () => {
  pendingTask = () => Promise.reject(new TypeError('Connection lost')); await render(); await viewSent(); expect(container.textContent).toContain('Sent edit unavailable'); pendingTask = null; await viewSent(); expect(container.textContent).toContain('Sent personal edit for maya'); expect(container.textContent).not.toContain('Sent edit unavailable'); expect(fetchMock.mock.calls.every(([, input]) => input.method === 'GET')).toBe(true);
});

it.each(['message', 'product', 'price', 'rationale', 'count'] as const)('rejects a deferred preview whose %s differs from the referenced accepted reasoning', async (field) => {
  let finish!: (response: Response) => void;
  const defaultFetch = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.endsWith('/preview') ? new Promise<Response>((resolve) => { finish = resolve; }) : defaultFetch(path, input));
  await render(); await viewSent(); expect(container.textContent).toContain('Checking the accepted task preview');
  if (field === 'message') previewValue.message = 'Newer unrelated prose';
  if (field === 'product') previewValue.productCards![0].productId = 'another-item';
  if (field === 'price') previewValue.productCards![0].priceCents = 9900;
  if (field === 'rationale') previewValue.productCards![0].rationale = 'A different rationale';
  if (field === 'count') previewValue.productCards!.push({ ...previewValue.productCards![0], productId: 'second-item' });
  await act(async () => finish(ok(previewValue))); expect(container.textContent).toContain('does not match the saved reasoning'); expect(container.querySelectorAll('img')).toHaveLength(0);
});
