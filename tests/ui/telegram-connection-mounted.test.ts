// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { TelegramConnectionPanel } from '../../src/components/TelegramConnectionPanel';
import type { TelegramConnectionWorkspace } from '../../src/contracts';

let root: Root;
let container: HTMLDivElement;
const empty: TelegramConnectionWorkspace = { customerId: 'maya', contact: null };
const connected: TelegramConnectionWorkspace = { customerId: 'maya', contact: { id: 'contact-1', mode: 'customer_linked', status: 'active', purpose: 'transactional', revision: 1, recipientLabel: 'Your connected private Telegram chat', updatedAt: '2026-10-28T20:00:00Z' } };
const response = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
const failure = (code: string, message: string, details?: unknown) => new Response(JSON.stringify({ ok: false, error: { code, message, details } }), { status: 403 });
function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label);
  if (!found) throw new Error('Missing button: ' + label + '\n' + container.textContent);
  return found;
}
async function click(label: string) { await act(async () => { button(label).dispatchEvent(new MouseEvent('click', { bubbles: true })); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('loads through Strict Mode effect cleanup when the first request is still in flight', async () => {
  const reads: ((value: Response) => void)[] = [];
  const fetchMock = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => reads.push(resolve)));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { root.render(createElement(StrictMode, null, createElement(TelegramConnectionPanel, { customerId: 'maya' }))); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('Loading your connection');
  await act(async () => { reads[0](response(empty)); });
  expect(container.textContent).toContain('Loading your connection');
  await act(async () => { reads[1](response(connected)); });
  expect(container.textContent).not.toContain('Loading your connection');
  expect(container.textContent).toContain('Your connected private Telegram chat');
  expect(container.textContent).toContain('Connected · Order updates only');
  expect(container.textContent).toContain('Messages this chat can receive');
});

it('allows an explicit new link after losing the first issue response and browser cookie with no visible pending link', async () => {
  const issueKeys: string[] = [];
  let freshPending: TelegramConnectionWorkspace | null = null;
  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/portal/telegram?customerId=maya') return response(freshPending ?? empty);
    if (url === '/api/portal/session') return response({ customerId: 'maya' });
    if (url === '/api/portal/telegram/links') {
      const input = JSON.parse(init!.body as string); issueKeys.push(input.idempotencyKey);
      if (issueKeys.length === 1) throw new Error('Response and Set-Cookie lost after server commit');
      if (input.idempotencyKey === issueKeys[0]) return failure('CONFLICT', 'Browser binding changed for this key.');
      const expiresAt = new Date(Date.now() + 600000).toISOString();
      freshPending = { ...empty, pendingLink: { id: 'fresh-link', state: 'waiting_for_telegram', purpose: 'transactional', expiresAt } };
      return response({ customerId: 'maya', id: 'fresh-link', state: 'waiting_for_telegram', expiresAt, deepLink: 'https://t.me/ambassadors_bot?start=fresh-private-proof' });
    }
    throw new Error('Unexpected request ' + url);
  });
  vi.stubGlobal('fetch', fetchMock);
  const storageWrite = vi.spyOn(Storage.prototype, 'setItem');
  await act(async () => { root.render(createElement(TelegramConnectionPanel, { customerId: 'maya' })); });
  await click('Create 10-minute link');
  expect(container.textContent).toContain('Response and Set-Cookie lost');
  expect(container.textContent).toContain('Create a new link');
  await click('Retry previous request');
  expect(issueKeys[1]).toBe(issueKeys[0]);
  expect(container.textContent).toContain('Browser binding changed');
  await click('Create a new link');
  expect(issueKeys[2]).not.toBe(issueKeys[0]);
  const link = container.querySelector('a');
  expect(link?.textContent).toBe('Open Telegram');
  expect(link?.getAttribute('href')).toBe('https://t.me/ambassadors_bot?start=fresh-private-proof');
  expect(container.textContent).not.toContain('Finish connecting');
  expect(storageWrite).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls.every((call) => (call[0] as string).startsWith('/api/portal/'))).toBe(true);
});

it('stops pending-link polling and visibility reads after unauthorized until manual refresh, then stops without a pending link', async () => {
  vi.useFakeTimers();
  const pending: TelegramConnectionWorkspace = { ...empty, pendingLink: { id: 'link-1', purpose: 'transactional', state: 'waiting_for_telegram', expiresAt: new Date(Date.now() + 600000).toISOString() } };
  const fetchMock = vi.fn().mockResolvedValueOnce(response(pending)).mockResolvedValueOnce(failure('UNAUTHORIZED', 'Session changed.')).mockResolvedValue(response(empty));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { root.render(createElement(TelegramConnectionPanel, { customerId: 'maya' })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('Session changed.');
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); document.dispatchEvent(new Event('visibilitychange')); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await click('Refresh connection');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(container.textContent).not.toContain('Session changed.');
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
