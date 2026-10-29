// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelegramFeedbackRefreshStatus } from '../../src/components/TelegramFeedbackRefreshStatus';
import { getTelegramFeedbackRefreshes } from '../../src/lib/api-client';
import type { TelegramFeedbackRefreshCommand } from '../../src/contracts';
const command = (id: string, state: TelegramFeedbackRefreshCommand['state'] = 'queued', customerId = 'maya'): TelegramFeedbackRefreshCommand => ({ id, customerId, sourceTaskId: 'source-task', sourceProductId: 'olive-jacket', sourceReceiptId: 'source-receipt', feedbackRevision: 3, brainRevision: 5, state, step: 'queued', version: 0, reasonCode: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z' });
const ok = (customerId: string, commands: TelegramFeedbackRefreshCommand[]) => new Response(JSON.stringify({ ok: true, data: { customerId, commands } }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let container: HTMLDivElement;
const fetchMock = vi.fn();
async function render(customerId = 'maya', persona: 'operator_demo' | 'manager_demo' | null = 'operator_demo') { await act(async () => root.render(createElement(TelegramFeedbackRefreshStatus, { customerId, persona }))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('shows persisted latest requests read-only and requires complete acceptance references', async () => {
  fetchMock.mockResolvedValue(ok('maya', [command('queued'), { ...command('working', 'running'), step: 'reasoning' }, { ...command('complete', 'accepted'), taskId: 'fresh-task', taskVersion: 2, reasoningReceiptId: 'reasoning', deliveryReceiptId: 'delivery' }, command('incomplete', 'accepted'), command('attention', 'needs_attention'), { ...command('unknown'), state: 'future_state' as never }]));
  await render(); expect(container.textContent).toContain('Queued'); expect(container.textContent).toContain('Personalized reasoning is in progress'); expect(container.textContent).toContain('Accepted by Telegram'); expect(container.textContent?.match(/Status not confirmed/g)).toHaveLength(2); expect(container.textContent).toContain('Needs attention'); expect(container.textContent).toContain('Delivery and read receipts are not available');
  expect(container.querySelectorAll('a')).toHaveLength(0); expect(Array.from(container.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['Refresh status', 'View sent edit']); expect(fetchMock.mock.calls.every(([, input]) => input.method === 'GET')).toBe(true);
});
it('discards late reads for another customer and another persona', async () => {
  let releaseMaya!: (value: Response) => void; let releaseOperator!: (value: Response) => void;
  fetchMock.mockImplementation((path: string) => path.includes('/maya/') ? new Promise<Response>((resolve) => { releaseMaya = resolve; }) : ok('jordan', [command('jordan-only', 'queued', 'jordan')]));
  await render(); await render('jordan'); expect(container.textContent).toContain('jordan-only');
  await act(async () => releaseMaya(ok('maya', [command('maya-late')]))); expect(container.textContent).not.toContain('maya-late');
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseOperator = resolve; })).mockImplementation(() => ok('jordan', [command('manager-snapshot', 'queued', 'jordan')]));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); await render('jordan', 'manager_demo'); expect(container.textContent).toContain('manager-snapshot');
  await act(async () => releaseOperator(ok('jordan', [command('operator-late', 'queued', 'jordan')]))); expect(container.textContent).not.toContain('operator-late');
});
it('keeps unavailable distinct from no requests, stops unauthorized polling, and permits an explicit read retry', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Workspace session expired.' } }), { status: 401 }));
  await render(); expect(container.textContent).toContain('Request history is unavailable'); expect(container.textContent).not.toContain('No fresh edit requests recorded');
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValue(ok('maya', [])); await act(async () => container.querySelector<HTMLButtonElement>('button')!.click()); expect(container.textContent).toContain('No fresh edit requests recorded');
});
it('does not overlap polling, skips hidden tabs, caps records, and retains a labelled last snapshot on read failure', async () => {
  let finish!: (response: Response) => void; fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
  await render(); await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => finish(ok('maya', Array.from({ length: 23 }, (_, index) => command('request-' + index))))); expect(container.querySelectorAll('li')).toHaveLength(20);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); fetchMock.mockRejectedValue(new TypeError('offline')); await act(async () => document.dispatchEvent(new Event('visibilitychange'))); expect(container.textContent).toContain('last successful snapshot'); expect(container.querySelectorAll('li')).toHaveLength(20);
});
it('rejects mixed-customer server records and does not fetch without a staff persona', async () => {
  fetchMock.mockResolvedValue(ok('maya', [command('wrong', 'queued', 'jordan')])); await expect(getTelegramFeedbackRefreshes('maya')).rejects.toThrow('does not match this customer');
  fetchMock.mockClear(); await render('maya', null); expect(fetchMock).not.toHaveBeenCalled(); expect(container.textContent).toBe('');
});
