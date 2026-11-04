// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildTaskSurface } from '../../src/server/protocols/a2ui/task-surface';
const portal = vi.hoisted(() => ({ mode: 'supabase', busy: false }));
vi.mock('../../src/components/PortalSessionGate', () => ({ usePortalAccount: () => portal }));
import { CustomerSmsTaskSurface } from '../../src/components/CustomerSmsTaskSurface';
const id = 'decefd59-cc45-4e27-9175-d0f43339b9f3';
const task = { id, customerId: 'maya', version: 1, state: 'running' as const };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
let root: Root; let host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); portal.mode = 'supabase'; portal.busy = false; window.history.replaceState(null, '', '/shop/maya?taskId=' + id); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it('opens the exact customer task and retains the canonical A2UI action binding', async () => {
  let version = 1;
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith('/actions')) { version = 2; return ok({ ...task, version }); }
    if (path.endsWith('/surface')) return ok(buildTaskSurface({ ...task, version }));
    return ok({ ...task, version });
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsTaskSurface, { customerId: 'maya' })));
  expect(host.querySelector('[aria-label="Interactive task card"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.a2ui-task-card button')!.click());
  const action = fetcher.mock.calls.find(([path]) => path.endsWith('/actions'))!;
  const input = JSON.parse(String(action[1].body));
  expect(input.message.action.context).toEqual({ taskId: id, expectedVersion: 1 });
  expect(input.idempotencyKey).toBeTruthy();
});
it('never loads a surface after an old customer read finishes in a new scope', async () => {
  let finish!: (value: Response) => void;
  let reads = 0;
  const fetcher = vi.fn((path: string) => {
    if (path.endsWith('/surface')) return Promise.resolve(ok(buildTaskSurface(task)));
    return ++reads === 1 ? new Promise<Response>(resolve => { finish = resolve; }) : Promise.resolve(ok({ ...task, customerId: 'jordan' }));
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsTaskSurface, { customerId: 'maya' })));
  await act(async () => root.render(createElement(CustomerSmsTaskSurface, { customerId: 'jordan' })));
  const before = fetcher.mock.calls.length;
  await act(async () => finish(ok(task)));
  expect(fetcher.mock.calls).toHaveLength(before);
});
it('rejects duplicate task IDs before API reads and hides local-demo task links', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  window.history.replaceState(null, '', '/shop/maya?taskId=' + id + '&taskId=' + id);
  await act(async () => root.render(createElement(CustomerSmsTaskSurface, { customerId: 'maya' })));
  expect(host.textContent).toContain('This task link is invalid.'); expect(fetcher).not.toHaveBeenCalled();
  portal.mode = 'local-demo'; await act(async () => root.render(createElement(CustomerSmsTaskSurface, { customerId: 'maya' })));
  expect(host.textContent).toBe('');
});
