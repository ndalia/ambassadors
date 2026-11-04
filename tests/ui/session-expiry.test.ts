// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { DemoSessionProvider, useDemoSession } from '../../src/components/DemoSessionProvider';
import { DemoPersonaPicker } from '../../src/components/DemoPersonaPicker';
import { getDashboard } from '../../src/lib/api-client';

vi.mock('next/navigation', () => ({ usePathname: () => '/workflows', useRouter: () => ({ push: vi.fn() }) }));
const now = new Date('2026-10-29T17:00:00Z');
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const denied = (message = 'Select a local demo persona first.', status = 403) => new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message } }), { status });
const fetchMock = vi.fn();
let root: Root;
let container: HTMLDivElement;
function Probe() {
  const { persona, customers } = useDemoSession();
  return createElement('div', null, createElement(DemoPersonaPicker), createElement('output', null, persona ?? 'no session'), createElement('span', { id: 'customer-count' }, customers.length));
}
async function render() { await act(async () => root.render(createElement(DemoSessionProvider, null, createElement(Probe)))); }
async function choose(role: string) { await act(async () => { const select = container.querySelector<HTMLSelectElement>('#workspace-role')!; select.value = role; select.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); vi.setSystemTime(now); localStorage.clear(); localStorage.setItem('ambassadors.localDemoPersona', 'manager_demo');
  fetchMock.mockReset(); fetchMock.mockImplementation(async (path: string, input: RequestInit) => {
    if (path === '/api/v1/demo/session') { const persona = JSON.parse(input.body as string).persona; return ok({ actorId: persona, role: persona === 'manager_demo' ? 'manager' : 'operator', expiresAt: new Date(Date.now() + 3600000).toISOString(), simulated: true }); }
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: [{ id: 'maya', name: 'Maya Chen' }], total: 1, nextCursor: null, limit: 20 });
    if (path === '/api/v1/customers/maya') return ok({ id: 'maya', name: 'Maya Chen' });
    return denied();
  });
  vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('expires the displayed role at the server deadline and requires explicit reselection', async () => {
  await render(); expect(container.querySelector('output')?.textContent).toBe('manager_demo');
  await act(async () => { await vi.advanceTimersByTimeAsync(3600000); });
  expect(container.querySelector('output')?.textContent).toBe('no session');
  expect(container.querySelector<HTMLSelectElement>('#workspace-role')?.value).toBe('');
  expect(container.textContent).toContain('Select a role to continue.');
  expect(container.querySelector('#customer-count')?.textContent).toBe('0');
  expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/demo/session')).toHaveLength(1);
  await choose('manager'); expect(container.querySelector('output')?.textContent).toBe('manager_demo'); expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('checks the deadline when a sleeping tab regains focus', async () => {
  await render(); vi.setSystemTime(new Date(now.getTime() + 3600001));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(container.querySelector('output')?.textContent).toBe('no session');
});

it.each(['success', 'failure'] as const)('ignores a delayed customer-list %s after expiration', async (outcome) => {
  const normalFetch = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  fetchMock.mockImplementation((path: string, input: RequestInit) => path.startsWith('/api/v1/customers/page?') ? new Promise<Response>((resolve) => { finish = resolve; }) : normalFetch(path, input));
  await render();
  await act(async () => { await vi.advanceTimersByTimeAsync(3600000); });
  await act(async () => finish(outcome === 'success' ? ok({ items: [{ id: 'maya', name: 'Maya Chen' }], total: 1, nextCursor: null, limit: 20 }) : new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Old customer read failed.' } }), { status: 503 })));
  expect(container.querySelector('#customer-count')?.textContent).toBe('0');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Select a role to continue.');
});

it.each([403, 401])('clears a missing local cookie reported by a mounted request with HTTP %s', async (status) => {
  await render(); fetchMock.mockImplementationOnce(async () => denied(undefined, status));
  await act(async () => { await expect(getDashboard()).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); });
  expect(container.querySelector('output')?.textContent).toBe('no session'); expect(container.querySelector<HTMLSelectElement>('#workspace-role')?.value).toBe('');
});

it('does not clear a newly selected role for a delayed old-session failure', async () => {
  await render(); let finish!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
  const oldRead = getDashboard().catch(() => undefined);
  await choose('operator'); expect(container.querySelector('output')?.textContent).toBe('operator_demo');
  await act(async () => { finish(denied('Invalid or expired demo session.')); await oldRead; });
  expect(container.querySelector('output')?.textContent).toBe('operator_demo'); expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('ignores an old queued expiry callback after a new role session succeeds', async () => {
  const listeners = vi.spyOn(window, 'addEventListener');
  await render();
  const oldFocus = listeners.mock.calls.find(([type]) => type === 'focus')![1] as EventListener;
  vi.setSystemTime(new Date(now.getTime() + 1800000));
  await choose('operator');
  vi.setSystemTime(new Date(now.getTime() + 3600001));
  await act(async () => oldFocus(new Event('focus')));
  expect(container.querySelector('output')?.textContent).toBe('operator_demo');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('keeps the current role after an action permission denial', async () => {
  await render(); fetchMock.mockImplementationOnce(async () => denied('This persona does not have permission for that action.'));
  await act(async () => { await expect(getDashboard()).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); });
  expect(container.querySelector('output')?.textContent).toBe('manager_demo'); expect(container.querySelector('[role="alert"]')).toBeNull();
});
