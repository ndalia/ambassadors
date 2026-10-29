// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StockIngressDiagnosticsPanel } from '../../src/components/StockIngressDiagnosticsPanel';
import type { StockIngressDiagnostics } from '../../src/contracts';
const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const data: StockIngressDiagnostics = { asOf: '2026-10-29T21:00:00Z', limit: 20, entries: [{ id: '7d43f010-c03c-4c07-806c-7cf2efc0fd7b', receivedAt: '2026-10-29T20:59:00Z', capability: 'stock_adjustments', stage: 'validation', reason: 'INVALID_INPUT', httpStatus: 400 }] };
const ok = (value: unknown) => new Response(JSON.stringify({ ok: true, data: value }));
let root: Root; let container: HTMLDivElement;
const render = () => act(async () => root.render(createElement(StrictMode, null, createElement(StockIngressDiagnosticsPanel))));
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); session.persona = 'operator_demo'; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('shows only safe diagnostics for both staff roles with bounded scope and GET-only reads', async () => {
  const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => ok({ ...data, rawBody: 'PRIVATE PAYLOAD', entries: [{ ...data.entries[0], eventId: 'PRIVATE EVENT', exception: 'PRIVATE SQL' }] })); vi.stubGlobal('fetch', fetchMock); await render();
  expect(container.textContent).toContain(data.entries[0].id); expect(container.textContent).toContain('HTTP 400'); expect(container.textContent).toContain('INVALID_INPUT'); expect(container.textContent).toContain('Unauthenticated requests and domain failures are outside this view'); expect(container.textContent).not.toContain('PRIVATE'); expect(container.querySelector('button')).toBeNull();
  session.persona = 'manager_demo'; await render(); expect(container.textContent).toContain(data.entries[0].id);
  expect(fetchMock.mock.calls.every((call) => call[0] === '/api/workflows/stock-ingress-diagnostics' && call[1].method === 'GET')).toBe(true);
});
it('distinguishes verified empty history from unavailable reads and preserves labelled historical entries', async () => {
  let response = () => ok({ ...data, entries: [] }); const fetchMock = vi.fn(async () => response()); vi.stubGlobal('fetch', fetchMock); await render(); expect(container.textContent).toContain('No stock validation problems are recorded');
  response = () => ok(data); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  response = () => new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'PRIVATE ERROR' } }), { status: 503 }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.textContent).toContain('Showing a historical snapshot'); expect(container.textContent).toContain(data.entries[0].id); expect(container.textContent).not.toContain('PRIVATE ERROR');
  session.persona = 'manager_demo'; await render(); expect(container.textContent).toContain('No verified diagnostic history'); expect(container.textContent).not.toContain('No stock validation problems are recorded'); expect(container.textContent).not.toContain(data.entries[0].id);
});
it('rejects invalid IDs, arbitrary outcomes and oversized history instead of rendering untrusted values', async () => {
  let response: unknown = { ...data, entries: [{ ...data.entries[0], id: 'BODY-SECRET' }] }; vi.stubGlobal('fetch', vi.fn(async () => ok(response))); await render(); expect(container.textContent).toContain('unavailable'); expect(container.textContent).not.toContain('BODY-SECRET');
  response = { ...data, entries: [{ ...data.entries[0], reason: 'RAW EXCEPTION' }] }; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).not.toContain('RAW EXCEPTION');
  response = { ...data, entries: Array(21).fill(data.entries[0]) }; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.textContent).toContain('No verified diagnostic history');
});
it('ignores deferred StrictMode and previous-role responses, avoids overlapping polls and stops without staff', async () => {
  const pending: Array<(response: Response) => void> = []; const fetchMock = vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))); vi.stubGlobal('fetch', fetchMock); await render(); expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(2);
  session.persona = 'manager_demo'; await render(); await act(async () => { pending[0](ok(data)); pending[1](ok(data)); }); expect(container.textContent).not.toContain(data.entries[0].id);
  await act(async () => { pending[2](ok(data)); pending[3](ok({ ...data, entries: [] })); }); expect(container.textContent).toContain('No stock validation problems'); session.persona = null; await render(); const calls = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(fetchMock).toHaveBeenCalledTimes(calls); expect(container.textContent).toBe('');
});
