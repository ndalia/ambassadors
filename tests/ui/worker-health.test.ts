// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { readFileSync } from 'node:fs';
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

const selectedProcess: NonNullable<WorkerHealth['selectedProcess']> = { id: '12345678-abcd-4000-8000-123456789abc', stopped: false, lastSeenAt: snapshot.lastSeenAt!, dispatchSequence: 2, observationMode: 'per_dispatch', observations: [
  { queue: 'purchase_recommendation', sequence: 1, outcome: 'error', errorCode: 'TIMEOUT', observedAt: '2026-10-29T19:59:50Z' },
  { queue: 'customer_reply', sequence: 2, outcome: 'idle', errorCode: null, observedAt: '2026-10-29T19:59:55Z' },
] };
it('keeps simultaneous dispatch error and idle observations visible within the selected process', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...snapshot, selectedProcess }))); await render();
  const observations = container.querySelector('[aria-label="Completed dispatch observations"]')!;
  expect(observations.querySelectorAll('li')).toHaveLength(2);
  expect(observations.textContent).toContain('Checkout · recommendations'); expect(observations.textContent).toContain('error'); expect(observations.textContent).toContain('TIMEOUT');
  expect(observations.textContent).toContain('Customer replies'); expect(observations.textContent).toContain('idle');
  expect(Array.from(observations.querySelectorAll('time')).map(node => node.dateTime)).toEqual(selectedProcess.observations!.map(item => item.observedAt));
  expect(observations.textContent).toContain('Server observed'); expect(observations.textContent).not.toContain('Server completion');
  expect(container.textContent).toContain('12345678…9abc'); expect(container.textContent).toContain('Selected process');
  expect(container.textContent).toContain('Only completed dispatch observations are shown');
  expect(container.textContent).toContain('A missing dispatch does not establish idle or failure');
  expect(container.textContent).toContain('An earlier result does not describe an in-flight request');
  expect(container.textContent).not.toContain('Last dispatch observation');
});
it('does not invent dispatch outcomes for empty observations or an absent selected process', async () => {
  let data: WorkerHealth = { ...snapshot, status: 'unknown', lastSeenAt: null, activeProcesses: 0, lastDispatch: null, selectedProcess: null };
  vi.stubGlobal('fetch', vi.fn(async () => ok(data))); await render();
  expect(container.textContent).toContain('No selected process recorded'); expect(container.textContent).toContain('No completed dispatch observations');
  expect(container.textContent).not.toContain('Legacy single-observation support');
  data = { ...snapshot, selectedProcess: { ...selectedProcess, observations: [] } };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('No completed dispatch observations'); expect(container.querySelector('[aria-label="Completed dispatch observations"]')).toBeNull();
  expect(container.textContent).not.toContain('Customer replies · processed');
});
it('identifies legacy single-observation support for older API and legacy selected processes', async () => {
  let data: WorkerHealth = snapshot; vi.stubGlobal('fetch', vi.fn(async () => ok(data))); await render();
  expect(container.textContent).toContain('Legacy single-observation support'); expect(container.textContent).toContain('Last dispatch observation');
  data = { ...snapshot, selectedProcess: { ...selectedProcess, observationMode: 'legacy', observations: null } };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('Legacy single-observation support'); expect(container.textContent).toContain('Customer replies · processed');
  expect(container.querySelector('[aria-label="Completed dispatch observations"]')).toBeNull();
});
it('distinguishes the selected stopped process from another active process', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...snapshot, activeProcesses: 1, selectedProcess: { ...selectedProcess, stopped: true } }))); await render();
  const facts = Array.from(container.querySelectorAll('dl div'));
  expect(facts.find(node => node.querySelector('dt')?.textContent === 'Active processes (all)')?.querySelector('dd')?.textContent).toBe('1');
  expect(facts.find(node => node.querySelector('dt')?.textContent === 'Selected process status')?.querySelector('dd')?.textContent).toBe('stopped');
  expect(container.textContent).toContain('Active processes counts all processes');
});
it('derives selected process freshness from the server snapshot clock including the TTL boundary', async () => {
  let data: WorkerHealth = { ...snapshot, selectedProcess: { ...selectedProcess, lastSeenAt: '2026-10-29T19:59:15Z' } };
  vi.stubGlobal('fetch', vi.fn(async () => ok(data))); await render();
  const selectedStatus = () => Array.from(container.querySelectorAll('dl div')).find(node => node.querySelector('dt')?.textContent === 'Selected process status')?.querySelector('dd')?.textContent;
  expect(selectedStatus()).toBe('stale');
  data = { ...data, selectedProcess: { ...selectedProcess, lastSeenAt: '2026-10-29T19:59:16Z' } };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(selectedStatus()).toBe('reporting');
});
it('labels selected process and completed observations historical when a later read fails', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => ok({ ...snapshot, selectedProcess })); vi.stubGlobal('fetch', fetchMock); await render();
  fetchMock.mockRejectedValue(new Error('Offline')); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('Showing a historical snapshot; current health is unknown.');
  expect(container.textContent).toContain('Selected process status at snapshot');
  expect(container.textContent).toContain('Completed dispatch observations at snapshot');
  expect(container.querySelectorAll('[aria-label="Completed dispatch observations"] li')).toHaveLength(2);
});
it('labels all nine completed dispatch identities while retaining exactly five raw queue aggregates', async () => {
  const identities: WorkerDispatchId[] = ['purchase_workflow', 'customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience', 'purchase_transactional', 'purchase_recommendation', 'merchant_transactional', 'merchant_recommendation'];
  vi.stubGlobal('fetch', vi.fn(async () => ok({ ...snapshot, selectedProcess: { ...selectedProcess, dispatchSequence: 9, observations: identities.map((queue, index) => ({ queue, sequence: index + 1, outcome: 'processed', errorCode: null, observedAt: '2026-10-29T19:59:55Z' })) } }))); await render();
  const observations = container.querySelector('[aria-label="Completed dispatch observations"]')!;
  expect(observations.querySelectorAll('li')).toHaveLength(9);
  for (const label of ['Purchase workflows', 'Customer replies', 'Recommendation refreshes', 'Merchant orders', 'Manual experiences', 'Checkout · order updates', 'Checkout · recommendations', 'Store · order updates', 'Store · recommendations']) expect(observations.textContent).toContain(label);
  expect(container.querySelectorAll('tbody tr')).toHaveLength(5);
  expect(Array.from(container.querySelectorAll('tbody tr')).map(node => Array.from(node.querySelectorAll('td')).map(cell => cell.textContent))).toEqual(Array.from({ length: 5 }, () => ['Yes', '3', '2', '1', '4', 'Unknown']));
});
it('keeps observation content wrapping on mobile and wide queue facts in their own scroll region', () => {
  const css = readFileSync('src/components/WorkerHealthPanel.module.css', 'utf8');
  expect(css).toMatch(/\.panel\s*\{[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.observations li > span\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere/);
  expect(css).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{\s*\.observations li\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(css).toMatch(/\.tableScroll\s*\{[^}]*overflow-x:\s*auto;[^}]*max-width:\s*100%/);
});
