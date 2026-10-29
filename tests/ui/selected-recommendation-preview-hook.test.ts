// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSelectedRecommendationPreview } from '../../src/lib/client/use-selected-recommendation-preview';
import type { CustomerRecommendationPreview } from '../../src/contracts';
import type { DemoPersona } from '../../src/lib/api-client';
const at = '2026-10-29T12:00:00Z';
const preview = (id = 'maya', checkedAt = at): CustomerRecommendationPreview => ({ customerId: id, checkedAt, profileRevision: 4, brainRevision: null, feedbackRevision: 0, preferences: { styles: { values: [], source: 'customer_confirmed' }, colors: { values: ['olive'], source: 'profile' } }, recommendations: [] });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let host: HTMLDivElement; let customer: string | null; let persona: DemoPersona | null;
let state: ReturnType<typeof useSelectedRecommendationPreview>; const fetchMock = vi.fn();
function Probe() { state = useSelectedRecommendationPreview(customer, persona); return null; }
async function render(strict = false) { await act(async () => root.render(strict ? createElement(StrictMode, null, createElement(Probe)) : createElement(Probe))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); customer = 'maya'; persona = 'operator_demo'; fetchMock.mockReset().mockImplementation((path: string) => ok(preview(path.split('/')[4]))); vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('reads only an explicitly selected Operator customer and preserves the server time and empty override', async () => {
  customer = null; await render(); expect(fetchMock).not.toHaveBeenCalled(); customer = 'maya'; persona = 'manager_demo'; await render(); expect(fetchMock).not.toHaveBeenCalled();
  persona = 'operator_demo'; await render(); expect(fetchMock).toHaveBeenCalledTimes(1); expect(state.view?.checkedAt).toBe(at); expect(state.view?.preferences.styles.values).toEqual([]);
});
it('retains the last dated snapshot while pending and rejects scope, timestamp, source and malformed data without marking success', async () => {
  await render(); let finish!: (response: Response) => void; fetchMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => { void state.refresh(); }); expect(state.pending).toBe(true); expect(state.view?.checkedAt).toBe(at);
  await act(async () => finish(ok(preview('jordan', '2026-10-29T12:01:00Z')))); expect(state.view?.checkedAt).toBe(at); expect(state.error).toContain('does not match');
  for (const value of [{ ...preview(), checkedAt: 'yesterday' }, { ...preview(), preferences: { styles: { values: [], source: 'agent' }, colors: preview().preferences.colors } }, { ...preview(), recommendations: [{ product: {} }] }]) {
    fetchMock.mockResolvedValueOnce(ok(value)); await act(async () => { await state.refresh(); }); expect(state.view?.checkedAt).toBe(at); expect(state.error).not.toBeNull();
  }
  fetchMock.mockRejectedValueOnce(new TypeError('offline')); await act(async () => { await state.refresh(); }); expect(state.view?.checkedAt).toBe(at); expect(state.pending).toBe(false);
});
it('does not read hidden tabs or overlap polling, focus, visibility and manual refresh', async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); await render(); expect(fetchMock).not.toHaveBeenCalled(); expect(state.view).toBeNull();
  let finish!: (response: Response) => void; fetchMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; })); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  await act(async () => document.dispatchEvent(new Event('visibilitychange'))); expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { void state.refresh(); window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => finish(ok(preview()))); await act(async () => vi.advanceTimersByTimeAsync(5000)); expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('fences A-to-B-to-A reads so an old result or finally cannot release the newer request', async () => {
  await render(); const finishes: ((response: Response) => void)[] = [];
  fetchMock.mockImplementation((path: string) => path.includes('/maya/') ? new Promise((resolve) => finishes.push(resolve)) : ok(preview('jordan')));
  await act(async () => { void state.refresh(); }); customer = 'jordan'; await render(); customer = 'maya'; await render(); expect(finishes).toHaveLength(2);
  await act(async () => finishes[0](ok(preview('maya', '2026-10-29T12:01:00Z')))); expect(state.view).toBeNull(); expect(state.pending).toBe(true);
  await act(async () => { void state.refresh(); window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(15000); }); expect(finishes).toHaveLength(2);
  await act(async () => finishes[1](ok(preview('maya', '2026-10-29T12:02:00Z')))); expect(state.view?.checkedAt).toBe('2026-10-29T12:02:00Z'); expect(state.pending).toBe(false);
});
it('ignores old-role and StrictMode completions while the active request can still finish', async () => {
  const finishes: ((response: Response) => void)[] = []; fetchMock.mockImplementation(() => new Promise((resolve) => finishes.push(resolve)));
  await render(true); expect(finishes).toHaveLength(2); await act(async () => finishes[0](ok(preview('maya', '2026-10-29T12:01:00Z')))); expect(state.view).toBeNull(); expect(state.pending).toBe(true);
  await act(async () => finishes[1](ok(preview()))); expect(state.view?.checkedAt).toBe(at);
  await act(async () => { void state.refresh(); }); persona = 'manager_demo'; await render(true); await act(async () => finishes[2](ok(preview('maya', '2026-10-29T12:02:00Z'))));
  expect(state.view).toBeNull(); expect(state.pending).toBe(false); expect(fetchMock).toHaveBeenCalledTimes(3);
});
