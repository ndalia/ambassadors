// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CustomerExperienceControl } from '../../src/components/CustomerExperienceControl';
import type { CustomerExperience } from '../../src/contracts';
const at = '2026-11-01T20:00:00Z'; const key = 'ambassadors.customerExperience.pending.operator_demo.maya';
const command = (): CustomerExperience => ({ id: 'experience-1', customerId: 'maya', customerName: 'Maya Chen', state: 'queued', step: 'queued', version: 1, attempt: 0, reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: '2026-12-01T20:00:00Z' });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
let root: Root; let host: HTMLDivElement; let ready: boolean; let lost: boolean; let current: CustomerExperience | null; const fetchMock = vi.fn(); const ledger = new Map<string, CustomerExperience>();
const writes = () => fetchMock.mock.calls.filter(([, input]) => input.method === 'POST');
async function click(text: string) { await act(async () => { const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent === text); if (!button) throw new Error('Missing ' + text + ': ' + host.textContent); button.click(); }); }
async function render() { await act(async () => root.render(createElement(CustomerExperienceControl, { customerId: 'maya', customerName: 'Maya Chen', persona: 'operator_demo', hosted: true }))); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); localStorage.clear(); ready = true; lost = false; current = null; ledger.clear();
  fetchMock.mockReset().mockImplementation(async (path: string, input: RequestInit) => {
    if (!ready) return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'PRIVATE_CONFIGURATION' } }), { status: 503 });
    if (path === '/api/v1/customer-experiences?customerId=maya') return ok({ customerId: 'maya', commands: current ? [current] : [], total: current ? 1 : 0, limit: 50 });
    if (path === '/api/v1/customer-experiences' && input.method === 'POST') {
      const body = JSON.parse(input.body as string); if (!ledger.has(body.idempotencyKey)) ledger.set(body.idempotencyKey, command()); current = ledger.get(body.idempotencyKey)!;
      if (lost) { lost = false; throw new TypeError('Response lost after save'); }
      return ok(current);
    }
    throw new Error('Unexpected hosted experience request ' + path);
  });
  vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('saves an explicit canonical staff request and distinguishes queued, accepted and uncertain outcomes', async () => {
  await render(); expect(writes()).toHaveLength(0); await click("Start Maya's experience");
  expect(JSON.parse(writes()[0][1].body as string)).toMatchObject({ customerId: 'maya', expectedActorId: 'operator_demo', idempotencyKey: expect.any(String) }); expect(host.textContent).toContain('Experience queued');
  current = { ...current!, state: 'accepted', effectiveOutcome: 'accepted', deliveryReceiptId: 'telegram-receipt-1' }; await click('Refresh experience status');
  expect(host.textContent).toContain('Accepted by Telegram'); expect(host.textContent).toContain('Delivery and reading are not confirmed.'); expect(host.textContent).toContain('telegram-receipt-1');
  current = { ...current, state: 'needs_attention', effectiveOutcome: null, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN' }; await click('Refresh experience status');
  expect(host.textContent).toContain('Outcome needs investigation'); expect(host.textContent).not.toContain('Manager investigations are available in Workflows');
  expect(Array.from(host.querySelectorAll('button')).find(item => item.textContent === 'Experience in progress or under review')?.disabled).toBe(true); expect(writes()).toHaveLength(1);
  expect(fetchMock.mock.calls.every(([path]) => path.startsWith('/api/v1/customer-experiences'))).toBe(true);
});

it('suppresses stale send controls after capability loss and only probes again on explicit refresh', async () => {
  await render(); ready = false; await click('Refresh experience status');
  expect(host.textContent).toContain('Telegram recommendations are unavailable'); expect(host.textContent).not.toContain('PRIVATE_CONFIGURATION'); expect(host.textContent).not.toContain("Start Maya's experience");
  const reads = fetchMock.mock.calls.length; await act(async () => { await vi.advanceTimersByTimeAsync(9000); }); expect(fetchMock).toHaveBeenCalledTimes(reads);
  ready = true; await click('Refresh experience status'); expect(host.textContent).toContain("Start Maya's experience"); expect(writes()).toHaveLength(0);
});

it('retains an uncertain command across capability loss and recovers the original key without a second command', async () => {
  await render(); lost = true; await click("Start Maya's experience"); const first = writes()[0]; const original = localStorage.getItem(key); expect(original).not.toBeNull();
  ready = false; await click('Refresh experience status'); expect(localStorage.getItem(key)).toBe(original); expect(host.textContent).toContain('Your saved request is retained.');
  await act(async () => root.unmount()); root = createRoot(host); await render(); expect(localStorage.getItem(key)).toBe(original);
  ready = true; await click('Refresh experience status'); await click('Recover saved experience request'); expect(writes()[1]).toEqual(first); expect(ledger.size).toBe(1); expect(localStorage.getItem(key)).toBeNull();
});

it('shows saving for a held fresh request and recovery only after a lost response', async () => {
  const original = fetchMock.getMockImplementation() as (path: string, input: RequestInit) => Promise<Response>;
  let fail!: () => void; let finish!: () => void; let posts = 0;
  fetchMock.mockImplementation(async (path: string, input: RequestInit) => {
    const response = await original(path, input); if (input.method !== 'POST') return response; posts++;
    return new Promise<Response>((resolve, reject) => { if (posts === 1) fail = () => reject(new TypeError('Response lost after save')); else finish = () => resolve(response); });
  });
  await render(); await click("Start Maya's experience"); expect(host.textContent).toContain('Saving request…'); expect(host.textContent).not.toContain('Recovering request…'); expect(writes()).toHaveLength(1);
  const first = writes()[0]; await act(async () => fail()); expect(host.textContent).toContain('Recover saved experience request');
  await act(async () => root.unmount()); root = createRoot(host); await render(); await click('Recover saved experience request');
  expect(host.textContent).toContain('Recovering request…'); expect(host.textContent).not.toContain('Saving request…'); expect(writes()[1]).toEqual(first);
  await act(async () => finish()); expect(ledger.size).toBe(1); expect(localStorage.getItem(key)).toBeNull();
});
