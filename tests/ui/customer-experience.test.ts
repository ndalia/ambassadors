// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CustomerExperience } from '../../src/contracts';
import { CustomerExperienceControl } from '../../src/components/CustomerExperienceControl';
import { customerExperienceBlocksNew, customerExperienceCopy } from '../../src/lib/client/customer-experience';
import type { DemoPersona } from '../../src/lib/api-client';

const command = (patch: Partial<CustomerExperience> = {}): CustomerExperience => ({ id: 'experience-maya', customerId: 'maya', customerName: 'Maya Chen', state: 'queued', step: 'queued', version: 1, attempt: 0, reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T17:00:00Z', updatedAt: '2026-10-29T17:00:00Z', expiresAt: '2026-10-29T17:15:00Z', ...patch });
const accepted = () => command({ state: 'accepted', effectiveOutcome: 'accepted', step: 'done', version: 5, taskId: 'task-maya', taskVersion: 2, reasoningReceiptId: 'reasoning-maya', deliveryReceiptId: 'delivery-maya' });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const fail = (code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: code } }), { status: 409 });
let root: Root; let container: HTMLDivElement; let rows: CustomerExperience[]; let persona: DemoPersona | null; let customerId: string;
let listHandler: null | (() => Promise<Response>); let postHandler: null | ((body: { customerId: string; idempotencyKey: string; expectedActorId: 'operator_demo' | 'manager_demo' }) => Response | Promise<Response>);
const fetchMock = vi.fn(); const selectCustomer = vi.fn(); const onChange = vi.fn();
const posts = () => fetchMock.mock.calls.filter(([, input]) => input.method === 'POST');
const listResponse = (id = customerId) => ok({ customerId: id, commands: rows.filter((row) => row.customerId === id), total: rows.filter((row) => row.customerId === id).length, limit: 50 });
async function render(strict = false) { await act(async () => root.render(strict ? createElement(StrictMode, null, createElement(CustomerExperienceControl, { customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee', persona, onSelect: selectCustomer, onChange })) : createElement(CustomerExperienceControl, { customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Jordan Lee', persona, onSelect: selectCustomer, onChange }))); }
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label + '\n' + container.textContent); target.click(); }); }
async function remount() { await act(async () => root.unmount()); root = createRoot(container); await render(); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); localStorage.clear(); rows = []; persona = 'manager_demo'; customerId = 'maya'; listHandler = null; postHandler = null; selectCustomer.mockReset().mockResolvedValue(true); onChange.mockReset(); fetchMock.mockReset();
  fetchMock.mockImplementation((path: string, input: RequestInit) => {
    if (input.method === 'GET' && path.startsWith('/api/v1/customer-experiences?')) return listHandler ? listHandler() : listResponse(new URLSearchParams(path.split('?')[1]).get('customerId')!);
    if (input.method === 'POST' && path === '/api/v1/customer-experiences') { const body = JSON.parse(input.body as string); if (postHandler) return postHandler(body); const saved = command({ customerId: body.customerId }); rows = [saved]; return ok(saved); }
    throw new Error('Unexpected effect ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('enqueues one persisted command without browser task, model, or provider orchestration and restores it after reload', async () => {
  await render(); await click("Start Maya's experience");
  expect(selectCustomer).toHaveBeenCalledWith('maya'); expect(posts()).toHaveLength(1);
  expect(Object.keys(JSON.parse(posts()[0][1].body)).sort()).toEqual(['customerId', 'expectedActorId', 'idempotencyKey']); expect(JSON.parse(posts()[0][1].body).expectedActorId).toBe('manager_demo');
  expect(container.textContent).toContain('Experience queued'); expect(button('Experience in progress or under review')?.disabled).toBe(true);
  rows = [command({ state: 'running', step: 'reasoning', version: 3, attempt: 1 })]; await remount();
  expect(container.textContent).toContain('Preparing personalized reasoning'); expect(posts()).toHaveLength(1);
  rows = [accepted()]; await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(container.textContent).toContain('Accepted by Telegram'); expect(button('Start a new experience')?.disabled).toBe(false); expect(posts()).toHaveLength(1);
});
it('preserves an uncertain submission key across closing the page and recovers only the same command', async () => {
  let savedKey = ''; postHandler = (body) => { if (!savedKey) { savedKey = body.idempotencyKey; rows = [command()]; return Promise.reject(new TypeError('offline')); } expect(body.idempotencyKey).toBe(savedKey); return ok(rows[0]); };
  await render(); await click("Start Maya's experience"); expect(container.textContent).toContain('submission response is unconfirmed');
  await remount(); expect(button('Recover saved experience request')).toBeDefined(); expect(button('Start a new experience')).toBeUndefined();
  await click('Recover saved experience request'); expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(posts()[0][1].body); expect(localStorage.length).toBe(0);
  expect(container.textContent).toContain('Experience queued'); expect(button('Experience in progress or under review')?.disabled).toBe(true);
});
it('blocks a fresh attempt after partial or unknown outcomes and allows exact late proof to settle the view', async () => {
  rows = [command({ state: 'needs_attention', step: 'delivery', reasonCode: 'PROVIDER_OUTCOME_UNKNOWN', version: 4 })]; await render();
  expect(button('Experience in progress or under review')?.disabled).toBe(true); expect(container.textContent).toContain('Manager investigations');
  await click('Experience in progress or under review'); expect(posts()).toHaveLength(0);
  rows = [{ ...accepted(), state: 'needs_attention' }]; await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(container.textContent).toContain('Accepted by Telegram'); expect(button('Start a new experience')?.disabled).toBe(false);
});
it('does not overwrite a committed response with an older poll and queues a fresh read', async () => {
  await render(); let finish!: (response: Response) => void; const stale = listResponse(); listHandler = () => new Promise((resolve) => { finish = resolve; });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); }); await click("Start Maya's experience");
  expect(container.textContent).toContain('Experience queued'); listHandler = null; await act(async () => finish(stale));
  expect(container.textContent).toContain('Experience queued'); expect(posts()).toHaveLength(1); expect(button('Experience in progress or under review')?.disabled).toBe(true);
});
it('replaces a discarded StrictMode initial read immediately and avoids overlapping polls', async () => {
  let finish!: (response: Response) => void; listHandler = () => new Promise((resolve) => { finish = resolve; }); await render(true);
  expect(fetchMock).toHaveBeenCalledTimes(1); listHandler = null; await act(async () => finish(listResponse()));
  expect(fetchMock).toHaveBeenCalledTimes(2); expect(button("Start Maya's experience")?.disabled).toBe(false);
  listHandler = () => new Promise((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(12000); }); expect(fetchMock).toHaveBeenCalledTimes(3);
  listHandler = null; await act(async () => finish(listResponse()));
});
it('isolates deferred customer and role reads and rejects mismatched customer history', async () => {
  let finish!: (response: Response) => void; listHandler = () => new Promise((resolve) => { finish = resolve; }); await render();
  customerId = 'jordan'; listHandler = null; rows = [command({ id: 'jordan-experience', customerId: 'jordan', customerName: 'Jordan Lee', state: 'skipped', reasonCode: 'CONTACT_UNAVAILABLE' })]; await render();
  await act(async () => finish(ok({ customerId: 'maya', commands: [accepted()], total: 1, limit: 50 })));
  expect(container.textContent).not.toContain('Accepted by Telegram'); expect(container.textContent).toContain('Experience skipped');
  persona = 'maya'; await render(); expect(container.textContent).toContain('A staff member'); expect(container.querySelector('button')).toBeNull();
  persona = 'manager_demo'; listHandler = async () => ok({ customerId: 'maya', commands: [accepted()], total: 1, limit: 50 }); await render();
  expect(container.textContent).toContain('does not match this customer'); expect(button("Start Jordan's experience")?.disabled).toBe(true);
});
it('refreshes a competing request conflict without exposing another new attempt', async () => {
  postHandler = () => { rows = [command({ state: 'running', version: 2 })]; return fail('CONFLICT'); };
  await render(); await click("Start Maya's experience"); expect(posts()).toHaveLength(1); expect(container.textContent).toContain('already active');
  expect(localStorage.length).toBe(0); expect(button('Experience in progress or under review')?.disabled).toBe(true);
});
it('keeps unproven acceptance blocked and respects safe terminal failure states', () => {
  const value = command({ state: 'accepted' }); expect(customerExperienceBlocksNew(value)).toBe(true); expect(customerExperienceCopy(value).label).toBe('Outcome needs investigation');
  for (const state of ['failed', 'skipped', 'cancelled'] as const) expect(customerExperienceBlocksNew(command({ state }))).toBe(false);
});

it('restores saved work when the page closes before the enqueue response returns', async () => {
  let finish!: (response: Response) => void; postHandler = () => { rows = [command()]; return new Promise((resolve) => { finish = resolve; }); };
  await render(); await click("Start Maya's experience"); expect(localStorage.length).toBe(1);
  rows = [command({ state: 'running', step: 'reasoning', version: 3, attempt: 1 })]; await remount();
  expect(container.textContent).toContain('Preparing personalized reasoning'); expect(button('Recover saved experience request')).toBeDefined();
  await act(async () => finish(ok(command()))); expect(container.textContent).toContain('Preparing personalized reasoning');
  postHandler = () => ok(rows[0]); await click('Recover saved experience request');
  expect(posts()).toHaveLength(2); expect(posts()[1][1].body).toBe(posts()[0][1].body); expect(button('Experience in progress or under review')?.disabled).toBe(true);
});

it('permits an explicit new command after a safe preparation failure', async () => {
  rows = [command({ state: 'failed', step: 'preparing', reasonCode: 'INTERNAL_ERROR', effectiveOutcome: null, version: 2 })]; await render();
  expect(container.textContent).toContain('Experience failed'); expect(button('Start a new experience')?.disabled).toBe(false);
  await click('Start a new experience'); expect(posts()).toHaveLength(1); expect(container.textContent).toContain('Experience queued');
});
