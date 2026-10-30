// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelegramFeedbackRefreshStatus, telegramRefreshCopy } from '../../src/components/TelegramFeedbackRefreshStatus';
import { getTelegramFeedbackRefreshes } from '../../src/lib/api-client';
import type { TelegramFeedbackRefreshCommand, TelegramFeedbackRefreshRelease } from '../../src/contracts';
const command = (id: string, state: TelegramFeedbackRefreshCommand['state'] = 'queued', customerId = 'maya'): TelegramFeedbackRefreshCommand => ({ id, customerId, sourceTaskId: 'source-task', sourceProductId: 'olive-jacket', sourceReceiptId: 'source-receipt', feedbackRevision: 3, brainRevision: 5, state, step: 'queued', version: 0, reasonCode: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z' });
const ok = (customerId: string, commands: TelegramFeedbackRefreshCommand[]) => new Response(JSON.stringify({ ok: true, data: { customerId, commands } }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let container: HTMLDivElement;
const fetchMock = vi.fn();
async function render(customerId = 'maya', persona: 'operator_demo' | 'manager_demo' | null = 'operator_demo') { await act(async () => root.render(createElement(TelegramFeedbackRefreshStatus, { customerId, persona }))); }
async function click(label: string) { await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === label)!.click()); }
const fresh = (id = 'fresh-1', customerId = 'maya'): TelegramFeedbackRefreshCommand => ({ ...command(id, 'needs_attention', customerId), origin: 'fresh_request', step: 'done', version: 4, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', expiresAt: '2026-10-29T08:15:00Z' });
function released(source = fresh()): TelegramFeedbackRefreshRelease {
  const disposition = { id: 'release-' + source.id, commandId: source.id, customerId: source.customerId, actorId: 'manager_demo' as const, originalReasonCode: source.reasonCode, originalStep: source.step, originalVersion: source.version, createdAt: '2026-10-29T08:03:00Z' };
  return { command: { ...source, version: source.version + 1, disposition }, disposition };
}
const releaseOk = (data = released()) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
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

it('offers release only to Managers for an unresolved new-origin request and shows its origin/deadline', async () => {
  fetchMock.mockImplementation(() => ok('maya', [fresh(), command('legacy', 'needs_attention'), { ...fresh('working'), state: 'running' }, released(fresh('disposed')).command]));
  await render(); expect(container.textContent).not.toContain('Allow a new request');
  await render('maya', 'manager_demo');
  expect(Array.from(container.querySelectorAll('button')).filter(button => button.textContent === 'Allow a new request')).toHaveLength(1);
  expect(container.textContent).toContain('Fresh recommendation request'); expect(container.textContent).toContain('Deadline');
  expect(container.textContent).toContain('Get fresh recommendations after shopping controls expire');
  expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});

it('requires an inline review and records a Manager release without claiming a failed send or renewing the button', async () => {
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation((_path: string, init: RequestInit) => init.method === 'POST' ? new Promise<Response>(resolve => { finish = resolve; }) : ok('maya', [fresh()]));
  await render('maya', 'manager_demo'); await click('Allow a new request');
  expect(container.textContent).toContain('sends nothing'); expect(container.textContent).toContain('Earlier messages may still arrive or be confirmed');
  expect(container.textContent).toContain('original button remains used'); expect(container.textContent).toContain('Reply to an accepted bot message');
  expect(fetchMock).toHaveBeenCalledTimes(1); await click('Confirm allow a new request');
  expect(container.textContent).toContain('Saving…'); expect(container.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); }); expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => finish(releaseOk()));
  expect(container.textContent).toContain('Released for a new request'); expect(container.textContent).toContain('Earlier messages may still be confirmed');
  expect(container.textContent).toContain('Release receipt'); expect(container.textContent).toContain('provider outcome unknown');
  expect(container.querySelector('[aria-label="Review allowing a new request"]')).toBeNull();
  expect(Array.from(container.querySelectorAll('button')).some(button => button.textContent === 'Allow a new request')).toBe(false);
});

it('recovers a lost release response with the same command/version key after a full remount', async () => {
  let postCount = 0;
  fetchMock.mockImplementation((_path: string, init: RequestInit) => init.method === 'POST' ? (++postCount === 1 ? Promise.reject(new TypeError('lost response')) : releaseOk()) : ok('maya', [fresh()]));
  await render('maya', 'manager_demo'); await click('Allow a new request'); await click('Confirm allow a new request');
  expect(container.textContent).toContain('Retry this same request to recover its saved result');
  await render('maya', null); await render('maya', 'manager_demo'); await click('Allow a new request'); await click('Confirm allow a new request');
  const writes = fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(writes).toHaveLength(2); expect(writes[0][1].body).toBe(writes[1][1].body);
  expect(JSON.parse(writes[1][1].body)).toEqual({ expectedVersion: 4, idempotencyKey: 'telegram-request-release-fresh-1-4' });
  expect(container.textContent).toContain('Released for a new request');
});

it('checks the latest request after a conflict instead of treating the attempted release as saved', async () => {
  let conflict = false;
  fetchMock.mockImplementation((_path: string, init: RequestInit) => {
    if (init.method === 'POST') { conflict = true; return new Response(JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'Request changed.' } }), { status: 409 }); }
    return ok('maya', [conflict ? { ...fresh(), version: 5, state: 'accepted', taskId: 'task', taskVersion: 2, reasoningReceiptId: 'reasoning', deliveryReceiptId: 'delivery' } : fresh()]);
  });
  await render('maya', 'manager_demo'); await click('Allow a new request'); await click('Confirm allow a new request');
  expect(container.textContent).toContain('This request changed'); expect(container.textContent).toContain('Accepted by Telegram');
  expect(container.textContent).not.toContain('A new request is allowed.'); expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
});

it('does not overwrite a verified release with an older in-flight polling snapshot', async () => {
  let finishRead!: (response: Response) => void; let reads = 0;
  fetchMock.mockImplementation((_path: string, init: RequestInit) => init.method === 'POST' ? releaseOk() : ++reads === 1 ? ok('maya', [fresh()]) : new Promise<Response>(resolve => { finishRead = resolve; }));
  await render('maya', 'manager_demo'); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await click('Allow a new request'); await click('Confirm allow a new request'); expect(container.textContent).toContain('Released for a new request');
  await act(async () => finishRead(ok('maya', [fresh()]))); expect(container.textContent).toContain('Released for a new request');
  expect(Array.from(container.querySelectorAll('button')).some(button => button.textContent === 'Allow a new request')).toBe(false);
});

it('discards a late release result after customer or persona changes', async () => {
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, init: RequestInit) => init.method === 'POST' ? new Promise<Response>(resolve => { finish = resolve; }) : path.includes('/jordan/') ? ok('jordan', []) : ok('maya', [fresh()]));
  await render('maya', 'manager_demo'); await click('Allow a new request'); await click('Confirm allow a new request');
  await render('jordan', 'manager_demo'); await act(async () => finish(releaseOk()));
  expect(container.textContent).not.toContain('Released for a new request'); expect(container.textContent).not.toContain('A new request is allowed.');
  await render('maya', 'manager_demo'); await click('Allow a new request'); await click('Confirm allow a new request');
  await render('maya', 'operator_demo'); await act(async () => finish(releaseOk()));
  expect(container.textContent).not.toContain('A new request is allowed.'); expect(container.textContent).not.toContain('Allow a new request');
});

it('keeps later accepted delivery proof above a historical Manager release', async () => {
  fetchMock.mockResolvedValue(ok('maya', [{ ...released().command, state: 'accepted', taskId: 'task', taskVersion: 2, reasoningReceiptId: 'reasoning', deliveryReceiptId: 'delivery' }]));
  await render('maya', 'manager_demo'); expect(container.textContent).toContain('Accepted by Telegram');
  expect(container.textContent).not.toContain('Released for a new request'); expect(container.textContent).toContain('Manager release');
  expect(Array.from(container.querySelectorAll('button')).some(button => button.textContent === 'View sent edit')).toBe(true);
});


it('shows recoverable empty-edit guidance only for a verified skipped NO_RECOMMENDATIONS outcome', async () => {
  const empty = { ...command('empty', 'skipped'), reasonCode: 'NO_RECOMMENDATIONS' };
  fetchMock.mockResolvedValue(ok('maya', [empty]));
  await render();
  expect(container.textContent).toContain('No eligible picks right now');
  expect(container.textContent).toContain('web edit, saved choices, and current preferences alongside catalog eligibility');
  expect(container.textContent).not.toContain('Accepted by Telegram');
  expect(container.textContent).not.toContain('Refresh failed');
  expect(Array.from(container.querySelectorAll('button')).map(node => node.textContent)).toEqual(['Refresh status']);
  for (const state of ['queued', 'running', 'failed', 'needs_attention', 'cancelled', 'accepted'] as const) {
    expect(telegramRefreshCopy({ ...empty, state }).label).not.toBe('No eligible picks right now');
  }
  expect(telegramRefreshCopy({ ...empty, reasonCode: 'CUSTOMER_CONTEXT_CHANGED' }).label).toBe('Refresh skipped');
  expect(telegramRefreshCopy({ ...released().command, reasonCode: 'NO_RECOMMENDATIONS' }).label).toBe('Released for a new request');
  expect(telegramRefreshCopy({ ...empty, state: 'accepted', taskId: 'task', taskVersion: 1, reasoningReceiptId: 'reasoning', deliveryReceiptId: 'delivery' }).label).toBe('Accepted by Telegram');
});
