// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAgentLabRanking } from '../../src/lib/client/use-agent-lab-ranking';
import type { CustomerContextView } from '../../src/contracts';
import type { DemoPersona } from '../../src/lib/api-client';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/api-client', () => ({ getCustomerContext: read, isStaffPersona: (persona: string) => ['operator_demo', 'manager_demo'].includes(persona), errorMessage: (reason: Error) => reason.message }));
let root: Root; let host: HTMLDivElement; let ranking: ReturnType<typeof useAgentLabRanking>; let customer = 'maya'; let persona: DemoPersona = 'operator_demo';
const context = (id: string, name = id) => ({ customer: { id, name }, recommendations: [] }) as unknown as CustomerContextView;
function Probe() { ranking = useAgentLabRanking(customer, persona, ['maya', 'jordan']); return null; }
async function render(strict = false) { await act(async () => root.render(strict ? createElement(StrictMode, null, createElement(Probe)) : createElement(Probe))); }
async function refresh() { await act(async () => { await ranking.refresh(); }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z')); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); customer = 'maya'; persona = 'operator_demo'; read.mockReset().mockImplementation(async (id) => ({ data: context(id) })); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('keeps old data and check time during a held refresh and error, advancing time only after verified success', async () => {
  await render(); const first = '2026-10-29T12:00:00.000Z';
  expect(ranking.checks.maya).toEqual({ checkedAt: first, pending: false, error: null });
  expect(ranking.checks.jordan.checkedAt).toBe(first);
  let finish!: (value: { data: CustomerContextView }) => void; read.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  vi.setSystemTime(new Date('2026-10-29T12:01:00Z')); await act(async () => { void ranking.refresh(); });
  expect(ranking.checks.maya).toEqual({ checkedAt: first, pending: true, error: null }); expect(ranking.view?.customer.name).toBe('maya');
  await act(async () => finish({ data: context('jordan', 'Wrong owner') }));
  expect(ranking.checks.maya.checkedAt).toBe(first); expect(ranking.checks.maya.pending).toBe(false); expect(ranking.checks.maya.error).toContain('does not match');
  read.mockRejectedValueOnce(new Error('offline')); await refresh(); expect(ranking.checks.maya.checkedAt).toBe(first); expect(ranking.checks.maya.error).toBe('offline');
  read.mockImplementation(() => new Promise(resolve => { finish = resolve; })); await act(async () => { void ranking.refresh(); });
  expect(ranking.error).toBeNull(); expect(ranking.checks.maya).toEqual({ checkedAt: first, pending: true, error: null });
  await act(async () => finish({ data: context('maya', 'Fresh Maya') }));
  expect(ranking.checks.maya).toEqual({ checkedAt: '2026-10-29T12:01:00.000Z', pending: false, error: null }); expect(ranking.view?.customer.name).toBe('Fresh Maya'); expect(ranking.checks.jordan.checkedAt).toBe(first);
});
it('excludes old-scope pending and rejects late customer and persona results', async () => {
  await render(); let oldCustomer!: (value: unknown) => void;
  read.mockImplementation(id => id === 'maya' ? new Promise(resolve => { oldCustomer = resolve; }) : Promise.resolve({ data: context(id, 'Selected Jordan') }));
  await act(async () => { void ranking.refresh(); }); customer = 'jordan'; await render();
  expect(ranking.checks.maya.pending).toBe(false); const mayaTime = ranking.checks.maya.checkedAt;
  await act(async () => oldCustomer({ data: context('maya', 'Late Maya') })); expect(ranking.views.maya.customer.name).toBe('maya'); expect(ranking.checks.maya.checkedAt).toBe(mayaTime);
  let oldRole!: (value: unknown) => void; read.mockImplementation(() => new Promise(resolve => { oldRole = resolve; })); await act(async () => { void ranking.refresh(); });
  persona = 'manager_demo'; read.mockImplementation(async id => ({ data: context(id, 'Manager ' + id) })); await render();
  await act(async () => oldRole({ data: context('jordan', 'Late operator') })); expect(ranking.view?.customer.name).toBe('Manager jordan'); expect(ranking.checks.jordan.pending).toBe(false);
});
it('fences StrictMode replay and unmounted responses without duplicate current polling', async () => {
  const completions: ((value: unknown) => void)[] = []; read.mockImplementation(() => new Promise(resolve => completions.push(resolve)));
  await render(true); expect(completions).toHaveLength(4);
  await act(async () => { completions[0]({ data: context('maya', 'Old strict response') }); completions[1]({ data: context('jordan') }); }); expect(ranking.view).toBeNull(); expect(ranking.checks.maya.pending).toBe(true);
  await act(async () => { completions[2]({ data: context('maya', 'Current strict response') }); completions[3]({ data: context('jordan') }); }); expect(ranking.view?.customer.name).toBe('Current strict response');
  await act(async () => { void ranking.refresh(); }); const snapshot = ranking; await act(async () => root.unmount());
  await act(async () => completions[4]({ data: context('maya', 'Unmounted response') })); expect(ranking).toBe(snapshot);
  root = createRoot(host);
});

it('fences A-to-B-to-A responses and an old finally cannot release the newer request', async () => {
  await render(); const completions: ((value: unknown) => void)[] = [];
  read.mockImplementation(id => id === 'maya' ? new Promise(resolve => completions.push(resolve)) : Promise.resolve({ data: context(id) }));
  await act(async () => { void ranking.refresh(); }); customer = 'jordan'; await render(); customer = 'maya'; await render();
  expect(completions).toHaveLength(2);
  await act(async () => completions[0]({ data: context('maya', 'Before selection switch') }));
  expect(ranking.view).toBeNull(); expect(ranking.views.maya.customer.name).toBe('maya'); expect(ranking.checks.maya.pending).toBe(true);
  await act(async () => { void ranking.refresh(); document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(15000); });
  expect(completions).toHaveLength(2);
  await act(async () => completions[1]({ data: context('maya', 'New selection') }));
  expect(ranking.view?.customer.name).toBe('New selection'); expect(ranking.checks.maya.pending).toBe(false);
});
it('has no invented timestamp on a hidden mount and keeps one request while initial reads stay pending', async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await render(); expect(read).not.toHaveBeenCalled(); expect(ranking.checks).toEqual({});
  read.mockImplementation(() => new Promise(() => {})); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(read).toHaveBeenCalledTimes(1); expect(ranking.checks.maya).toEqual({ checkedAt: null, pending: true, error: null });
  await act(async () => { void ranking.refresh(); document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(30000); });
  expect(read).toHaveBeenCalledTimes(1); expect(ranking.checks.maya.checkedAt).toBeNull(); expect(ranking.checks.maya.pending).toBe(true);
});
