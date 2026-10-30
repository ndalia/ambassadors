// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkerHealthPanel } from '../../src/components/WorkerHealthPanel';
import type { WorkerDispatchId, WorkerHealth } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null, workspaceRole: 'operator' }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const snapshot: WorkerHealth = { asOf: '2026-10-29T20:00:00Z', enabled: true, status: 'reporting', lastSeenAt: '2026-10-29T19:59:59Z', activeProcesses: 1, heartbeatTtlSeconds: 45, lastDispatch: { queue: 'customer_reply', outcome: 'processed', errorCode: null, observedAt: '2026-10-29T19:59:55Z' }, queues: ['purchase_workflow', 'customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience'].map((id) => ({ id: id as WorkerHealth['queues'][number]['id'], enabled: true, queued: 3, running: 2, expiredLeases: 1, needsAttention: 4, oldestQueuedAt: null })) };
const ok = (data: WorkerHealth) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(StrictMode, null, createElement(WorkerHealthPanel))));
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; session.workspaceRole = 'operator'; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('shows raw queue facts and separates process liveness from dispatch and fulfillment, readonly for staff', async () => {
  const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => ok(snapshot)); vi.stubGlobal('fetch', fetchMock); await render();
  expect(container.textContent).toContain('reporting'); expect(container.textContent).toContain('Processed means work was claimed or handled'); expect(container.textContent).toContain('expired leases are included in running');
  expect(container.querySelector('caption')?.textContent).toContain('Needs attention includes released requests whose earlier outcomes remain unresolved.');
  expect(container.querySelector('caption')?.textContent).toContain('Purchase workflows and Merchant orders aggregate their order-update and recommendation dispatches.');
  expect(container.querySelectorAll('tbody tr')).toHaveLength(5); expect(container.querySelector('tbody tr')!.textContent).toContain('Yes3214'); expect(container.querySelector('button')).toBeNull(); expect(container.querySelector('[role=region]')?.getAttribute('tabindex')).toBe('0');
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  expect(container.textContent).toContain('reporting'); expect(fetchMock.mock.calls.every((call) => call[0] === '/api/workflows/health' && call[1].method === 'GET')).toBe(true);
  const calls = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(fetchMock.mock.calls.length).toBe(calls + 1);
});
it.each<[WorkerDispatchId, string]>([
  ['purchase_workflow', 'Purchase workflows'], ['customer_reply', 'Customer replies'], ['recommendation_refresh', 'Recommendation refreshes'], ['merchant_order', 'Merchant orders'], ['manual_experience', 'Manual experiences'],
  ['purchase_transactional', 'Checkout · order updates'], ['purchase_recommendation', 'Checkout · recommendations'], ['merchant_transactional', 'Store · order updates'], ['merchant_recommendation', 'Store · recommendations'],
])('labels the %s dispatch without adding raw queue rows or duplicating counts', async (queue, label) => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...snapshot, lastDispatch: { ...snapshot.lastDispatch!, queue } }))); await render();
  expect(Array.from(container.querySelectorAll('strong')).find(node => node.textContent === 'Last dispatch observation')?.parentElement?.textContent).toContain(label + ' · processed');
  expect(container.textContent).toContain('This observation covers one dispatch.');
  expect(container.querySelectorAll('tbody tr')).toHaveLength(5);
  expect(Array.from(container.querySelectorAll('tbody th')).map(node => node.textContent)).toEqual(['Purchase workflows', 'Customer replies', 'Recommendation refreshes', 'Merchant orders', 'Manual experiences']);
  expect(Array.from(container.querySelectorAll('tbody tr')).map(node => Array.from(node.querySelectorAll('td')).map(cell => cell.textContent))).toEqual(Array.from({ length: 5 }, () => ['Yes', '3', '2', '1', '4', 'Unknown']));
  expect(container.querySelector('button')).toBeNull();
});
it('uses the server stale/unknown/disabled status and exposes safe dispatch errors separately', async () => {
  let data: WorkerHealth = { ...snapshot, status: 'stale' as WorkerHealth['status'], activeProcesses: 0, lastDispatch: { ...snapshot.lastDispatch!, outcome: 'error' as const, errorCode: 'TIMEOUT' as const } };
  vi.stubGlobal('fetch', vi.fn(async () => ok(data))); await render(); expect(container.textContent).toContain('stale'); expect(container.textContent).toContain('TIMEOUT');
  data = { ...data, status: 'unknown', lastSeenAt: null, lastDispatch: null };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('unknown'); expect(container.textContent).toContain('No dispatch observation recorded');
  data = { ...data, status: 'disabled', enabled: false }; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('disabled');
});
it('marks preserved data historical after read failure and never presents failed initial reads as zero counts', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok(snapshot)); vi.stubGlobal('fetch', fetchMock); await render(); fetchMock.mockRejectedValue(new Error('Offline'));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('Showing a historical snapshot; current health is unknown.'); expect(container.querySelectorAll('tbody tr')).toHaveLength(5);
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render(); expect(container.textContent).toContain('Current health is unknown.'); expect(container.querySelector('table')).toBeNull();
});
it('ignores deferred StrictMode and previous-role completions, then stops reads without a persona', async () => {
  const pending: Array<(response: Response) => void> = []; const fetchMock = vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))); vi.stubGlobal('fetch', fetchMock); await render();
  session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  await act(async () => { pending[0](ok({ ...snapshot, status: 'stale' })); pending[1](ok({ ...snapshot, status: 'stale' })); }); expect(container.textContent).not.toContain('stale');
  await act(async () => pending[2](ok(snapshot))); expect(container.textContent).toContain('reporting');
  session.persona = null; await render(); const calls = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(calls); expect(container.textContent).toBe('');
});
