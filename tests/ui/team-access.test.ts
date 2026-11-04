// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamAccessPanel } from '../../src/components/team/TeamAccessPanel';

const session = vi.hoisted(() => ({
  authMode: 'supabase' as 'local-demo' | 'supabase',
  hostedSession: { actorId: 'manager_demo', role: 'manager', expiresAt: 1_800_000_000_000 } as { actorId: string; role: 'operator' | 'manager'; expiresAt: number } | undefined,
  persona: 'manager_demo' as 'operator_demo' | 'manager_demo' | null,
  workspaceRole: 'manager' as 'operator' | 'manager',
  busy: false,
  restoring: false,
  selectedCustomerId: 'maya',
  customers: [{ id: 'maya', name: 'Maya Chen' }],
}));

vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/team' }));

const enabledRoster = {
  asOf: '2026-11-04T20:00:00.000Z',
  scope: 'single_workspace' as const,
  mode: 'hosted' as const,
  items: [
    { actorId: 'operator_demo', role: 'operator' as const, enabled: true, version: 3, createdAt: '2026-11-01T20:00:00.000Z', disabledAt: null },
    { actorId: 'manager_demo', role: 'manager' as const, enabled: true, version: 1, createdAt: '2026-11-01T20:00:00.000Z', disabledAt: null },
  ],
};
const disabledRoster = {
  ...enabledRoster,
  asOf: '2026-11-04T20:01:00.000Z',
  items: [
    { ...enabledRoster.items[0], enabled: false, version: 4, disabledAt: '2026-11-04T20:01:00.000Z' },
    enabledRoster.items[1],
  ],
};
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(TeamAccessPanel)));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.authMode = 'supabase'; session.hostedSession = { actorId: 'manager_demo', role: 'manager', expiresAt: 1_800_000_000_000 }; session.persona = 'manager_demo'; session.workspaceRole = 'manager'; session.busy = false; session.restoring = false;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('loads the fixed hosted roster and disables only the reviewed Operator version', async () => {
  let disabled = false;
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/team/access' && init?.method === 'GET') return ok(disabled ? disabledRoster : enabledRoster);
    if (path === '/api/v1/team/access/disable' && init?.method === 'POST') {
      const input = JSON.parse(String(init.body));
      expect(input).toMatchObject({ actorId: 'operator_demo', expectedVersion: 3 });
      disabled = true;
      return ok({ id: 'receipt-1', actorId: 'operator_demo', enabled: false, version: 4, disabledAt: '2026-11-04T20:01:00.000Z', disabledBy: 'manager_demo', replayed: false });
    }
    throw new Error('unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);

  await render();
  expect(container.textContent).toContain('Operator');
  expect(container.textContent).toContain('Manager');
  expect(container.textContent).toContain('Access version3');
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await act(async () => checkbox.click());
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(container.textContent).toContain('Workspace access is disabled');
  expect(container.textContent).toContain('This takes effect on the next authorization check');
  expect(container.textContent).toContain('existing provider sign-in sessions are retained');
  expect(container.textContent).not.toContain('Disabling…');
  expect(fetchMock.mock.calls.some(([path, init]) => path === '/api/v1/team/access/disable' && init?.method === 'POST')).toBe(true);
});

it('pauses reviewed offboarding during busy or restoring verification and requires a fresh review', async () => {
  let posts = 0;
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/team/access' && init?.method === 'GET') return ok(enabledRoster);
    if (path === '/api/v1/team/access/disable' && init?.method === 'POST') {
      posts++;
      return ok({ id: 'receipt-pause', actorId: 'operator_demo', enabled: false, version: 4, disabledAt: '2026-11-04T20:01:00.000Z', disabledBy: 'manager_demo', replayed: false });
    }
    throw new Error('unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);

  await render();
  let checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  let button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  await act(async () => checkbox.click());
  expect(button.disabled).toBe(false);

  session.busy = true;
  await render();
  checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  expect(checkbox.checked).toBe(false);
  expect(checkbox.disabled).toBe(true);
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(posts).toBe(0);

  session.busy = false;
  session.restoring = true;
  await render();
  checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  expect(checkbox.checked).toBe(false);
  expect(checkbox.disabled).toBe(true);
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(posts).toBe(0);

  session.restoring = false;
  await render();
  checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  expect(checkbox.checked).toBe(false);
  expect(button.disabled).toBe(true);
  await act(async () => checkbox.click());
  await act(async () => button.click());
  expect(posts).toBe(1);
});

it('retries an unknown disable outcome with the same key and creates a new key for a newer version', async () => {
  let currentVersion = 3;
  let disabled = false;
  const keys: string[] = [];
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/team/access' && init?.method === 'GET') {
      return ok(disabled ? disabledRoster : { ...enabledRoster, items: [{ ...enabledRoster.items[0], version: currentVersion }, enabledRoster.items[1]] });
    }
    if (path === '/api/v1/team/access/disable' && init?.method === 'POST') {
      const input = JSON.parse(String(init.body));
      keys.push(input.idempotencyKey);
      if (keys.length === 1) throw new TypeError('offline');
      disabled = true;
      return ok({ id: 'receipt-retry', actorId: 'operator_demo', enabled: false, version: input.expectedVersion + 1, disabledAt: '2026-11-04T20:01:00.000Z', disabledBy: 'manager_demo', replayed: true });
    }
    throw new Error('unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);

  await render();
  let checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  let button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  await act(async () => checkbox.click());
  await act(async () => button.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not reach');
  button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(keys[1]).toBe(keys[0]);
  expect(container.textContent).toContain('Workspace access is disabled');

  disabled = false;
  currentVersion = 4;
  const refreshButton = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh team access"]')!;
  await act(async () => refreshButton.click());
  checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  button = Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes('Disable workspace access')) as HTMLButtonElement;
  await act(async () => checkbox.click());
  await act(async () => button.click());
  expect(keys[2]).not.toBe(keys[1]);
});

it('does not read or mutate the roster for local mode or an Operator session', async () => {
  const fetchMock = vi.fn(async () => ok(enabledRoster));
  vi.stubGlobal('fetch', fetchMock);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await render();
  expect(container.textContent).toContain('available after hosted sign-in');
  expect(fetchMock).not.toHaveBeenCalled();

  session.authMode = 'supabase'; session.hostedSession = { actorId: 'operator_demo', role: 'operator', expiresAt: 1_800_000_000_000 }; session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  await render();
  expect(container.textContent).toContain('Manager access is required');
  expect(container.textContent).not.toContain('operator_demo');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('ignores a late roster response after the hosted session scope changes', async () => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  await render();
  expect(container.textContent).toContain('Loading team access');
  session.hostedSession = { actorId: 'manager_demo', role: 'manager', expiresAt: 1_800_000_001_000 };
  await render();
  expect(pending).toHaveLength(2);
  await act(async () => pending[0](ok(enabledRoster)));
  expect(container.textContent).not.toContain('operator_demo');
  await act(async () => pending[1](ok(disabledRoster)));
  expect(container.textContent).toContain('Workspace access is disabled');
});

it('rejects a malformed roster without rendering arbitrary fields', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...enabledRoster, items: [{ actorId: 'customer-private', role: 'customer', secret: 'PRIVATE' }] })));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('could not be verified');
  expect(container.textContent).not.toContain('PRIVATE');
  expect(container.textContent).not.toContain('customer-private');
});

it('adds Team access only to Manager navigation', async () => {
  const { WorkspaceNav } = await import('../../src/components/WorkspaceNav');
  session.authMode = 'local-demo'; session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  await act(async () => root.render(createElement(WorkspaceNav)));
  expect(container.querySelector('a[href="/team"]')).toBeNull();
  session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await act(async () => root.render(createElement(WorkspaceNav)));
  expect(container.querySelector('a[href="/team"]')?.textContent).toContain('Team access');
});
