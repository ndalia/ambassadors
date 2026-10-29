// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CustomerExperience, CustomerReply, CustomerReplyContextReceipt, CustomerReplyContextWorkspace } from '../../src/contracts';
import { ReplyContextPanel, replyContextKey, type ReplyContextOperation } from '../../src/components/ReplyContextPanel';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as 'operator_demo' | 'manager_demo', refreshCustomers: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
const maya: CustomerReply = { id: 'maya-reply', customerId: 'maya', customerName: 'Maya Chen', text: 'I prefer lighter layers.', source: { kind: 'product_card', id: 'message-maya', referenceId: 'task-maya' }, status: 'open', version: 2, receivedAt: '2026-10-29T18:00:00Z', reviewNotes: null, reviewedBy: null, reviewedAt: null };
const alex: CustomerReply = { ...maya, id: 'alex-reply', customerId: 'alex', customerName: 'Alex Rivera', text: 'I prefer a relaxed fit.' };
const at = '2026-10-29T18:10:00Z';
const initial: CustomerReplyContextWorkspace['current'] = { preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, notes: 'Existing preference.', revision: 4 };
const savedReceipt = (reply: CustomerReply): CustomerReplyContextReceipt => ({ id: 'context-' + reply.id, customerId: reply.customerId, replyId: reply.id, replyVersion: 2, previousContextRevision: 4, contextRevision: 5, appliedFields: ['size'], previousValues: { size: 'M' }, patch: { size: 'L' }, appliedBy: 'operator_demo', appliedAt: at });
const experience = (customerId: string, patch: Partial<CustomerExperience> = {}): CustomerExperience => ({ id: 'experience-' + customerId, customerId, customerName: customerId === 'maya' ? 'Maya Chen' : 'Alex Rivera', state: 'queued', step: 'queued', version: 1, attempt: 0, reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: at, ...patch });
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const failure = (code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: code } }), { status: 409 });
let selected: CustomerReply; let customerId: string; let receipts: Record<string, CustomerReplyContextReceipt | undefined>;
let current: Record<string, CustomerReplyContextWorkspace['current']>; let commands: CustomerExperience[];
let contextRead: null | ((reply: CustomerReply) => Response | Promise<Response>);
let contextPost: null | ((reply: CustomerReply, body: Record<string, unknown>) => Response | Promise<Response>);
let experiencePost: null | ((body: { customerId: string; idempotencyKey: string; expectedActorId: string }) => Response | Promise<Response>);
let root: Root; let container: HTMLDivElement; const fetchMock = vi.fn();
function workspace(reply = selected): CustomerReplyContextWorkspace { return { replyId: reply.id, customerId: reply.customerId, replyVersion: 2, current: current[reply.customerId], receipt: receipts[reply.id] ?? null, canApply: session.persona === 'operator_demo' && !receipts[reply.id], blockedReason: receipts[reply.id] ? 'ALREADY_APPLIED' : session.persona === 'manager_demo' ? 'OPERATOR_REQUIRED' : null }; }
function Harness() {
  const [operations, setOperations] = useState<Record<string, ReplyContextOperation | undefined>>({});
  const key = replyContextKey(customerId, selected.id);
  return createElement(ReplyContextPanel, { key: session.persona + key, reply: selected, customerId, operation: operations[key], updateOperation: (update) => setOperations((held) => ({ ...held, [key]: update(held[key]) })) });
}
async function render() { await act(async () => root.render(createElement(Harness))); }
async function remount() { await act(async () => root.unmount()); root = createRoot(container); await render(); }
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label + ': ' + container.textContent); if (target.disabled) return; if (target.type === 'submit') target.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); else target.click(); }); }
const experienceControl = () => container.querySelector('[aria-label^="Saved experience for"]');
const experienceWrites = () => fetchMock.mock.calls.filter(([path, init]) => path === '/api/v1/customer-experiences' && init.method === 'POST');
const contextWrites = () => fetchMock.mock.calls.filter(([path, init]) => path.endsWith('/context') && init.method === 'POST');
async function propose() {
  await act(async () => { const input = Array.from(container.querySelectorAll('label')).find((node) => node.textContent?.startsWith('Proposed size'))!.querySelector('input')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'L'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
}
function saveExperience(body: { customerId: string }) { const command = experience(body.customerId, { id: 'experience-' + body.customerId + '-' + commands.length }); commands = [command, ...commands]; return command; }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); localStorage.clear(); Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  session.persona = 'operator_demo'; session.refreshCustomers.mockReset().mockResolvedValue(undefined); selected = maya; customerId = 'maya'; receipts = {}; current = { maya: { ...initial }, alex: { ...initial } }; commands = []; contextRead = null; contextPost = null; experiencePost = null;
  fetchMock.mockReset().mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/context')) {
      const reply = [maya, alex].find((source) => path.includes('/' + source.id + '/'))!;
      if (init.method === 'GET') return contextRead ? contextRead(reply) : ok(workspace(reply));
      const body = JSON.parse(init.body as string); if (contextPost) return contextPost(reply, body);
      const receipt = savedReceipt(reply); receipts[reply.id] = receipt; current[reply.customerId] = { ...current[reply.customerId], ...receipt.patch, revision: 5 }; return ok(receipt);
    }
    if (path.startsWith('/api/v1/customer-experiences?')) { const id = new URL(path, 'http://localhost').searchParams.get('customerId')!; const rows = commands.filter((command) => command.customerId === id); return ok({ customerId: id, commands: rows, total: rows.length, limit: 50 }); }
    if (path === '/api/v1/customer-experiences' && init.method === 'POST') { const body = JSON.parse(init.body as string); return experiencePost ? experiencePost(body) : ok(saveExperience(body)); }
    throw new Error('Unexpected effect ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('offers an explicit customer-bound experience from a saved context GET without automatic writes', async () => {
  receipts[maya.id] = savedReceipt(maya); await render();
  expect(experienceControl()).not.toBeNull(); expect(contextWrites()).toHaveLength(0); expect(experienceWrites()).toHaveLength(0);
  await click("Start Maya's experience"); expect(experienceWrites()).toHaveLength(1);
  expect(JSON.parse(experienceWrites()[0][1].body)).toMatchObject({ customerId: 'maya', expectedActorId: 'operator_demo' });
  expect(Object.keys(JSON.parse(experienceWrites()[0][1].body)).sort()).toEqual(['customerId', 'expectedActorId', 'idempotencyKey']);
  expect(container.textContent).toContain('Customer-confirmed styles and colors'); expect(container.textContent).toContain('messaging choices'); expect(container.textContent).toContain('Experience queued');
});
it('requires a saved reviewed context application before showing a separate explicit queue action', async () => {
  await render(); expect(experienceControl()).toBeNull(); await propose(); expect(experienceWrites()).toHaveLength(0);
  await click('Apply context changes'); expect(contextWrites()).toHaveLength(1); expect(experienceControl()).not.toBeNull(); expect(experienceWrites()).toHaveLength(0);
  await click("Start Maya's experience"); expect(experienceWrites()).toHaveLength(1); expect(selected.status).toBe('open');
});
it('finds a committed context receipt by explicit refresh after losing its POST response without automatic queueing', async () => {
  contextPost = (reply) => { const receipt = savedReceipt(reply); receipts[reply.id] = receipt; current[reply.customerId] = { ...current[reply.customerId], ...receipt.patch, revision: receipt.contextRevision }; return Promise.reject(new TypeError('Lost response after saving context')); };
  await render(); await propose(); await click('Apply context changes');
  expect(container.textContent).toContain('outcome is not confirmed'); expect(experienceControl()).toBeNull(); expect(contextWrites()).toHaveLength(1); expect(experienceWrites()).toHaveLength(0);
  await click('Refresh context');
  expect(container.textContent).toContain('Context application recorded'); expect(container.textContent).not.toContain('outcome is not confirmed'); expect(experienceControl()).not.toBeNull();
  expect(button("Start Maya's experience")?.disabled).toBe(false); expect(contextWrites()).toHaveLength(1); expect(experienceWrites()).toHaveLength(0);
  await click("Start Maya's experience"); expect(experienceWrites()).toHaveLength(1); expect(contextWrites()).toHaveLength(1);
});
it.each(['running', 'accepted'] as const)('delegates existing %s/unconfirmed experience guards to the shared control', async (state) => {
  receipts[maya.id] = savedReceipt(maya); commands = [experience('maya', { state })]; await render();
  expect(button('Experience in progress or under review')?.disabled).toBe(true); await click('Experience in progress or under review'); expect(experienceWrites()).toHaveLength(0);
});
it.each(['NETWORK_ERROR', 'CONFLICT'])('does not offer queueing while context is unknown or conflicted (%s)', async (code) => {
  contextPost = () => code === 'NETWORK_ERROR' ? Promise.reject(new TypeError('Lost context response')) : failure(code);
  await render(); await propose(); await click('Apply context changes'); expect(experienceControl()).toBeNull(); expect(experienceWrites()).toHaveLength(0);
});
it.each(['customerId', 'replyId'] as const)('rejects a saved GET receipt with the wrong %s before mounting the action', async (field) => {
  receipts[maya.id] = { ...savedReceipt(maya), [field]: field === 'customerId' ? 'alex' : 'another-reply' }; await render();
  expect(experienceControl()).toBeNull(); expect(experienceWrites()).toHaveLength(0);
});
it('keeps a mismatched POST reply receipt unconfirmed and does not mount an experience action', async () => {
  contextPost = () => ok({ ...savedReceipt(maya), replyId: 'another-reply' }); await render(); await propose(); await click('Apply context changes');
  expect(container.textContent).toContain('outcome is not confirmed'); expect(experienceControl()).toBeNull(); expect(experienceWrites()).toHaveLength(0);
});
it('keeps Manager receipt inspection read-only without mounting or reading an experience control', async () => {
  receipts[maya.id] = savedReceipt(maya); session.persona = 'manager_demo'; await render();
  expect(container.textContent).toContain('Context application recorded'); expect(experienceControl()).toBeNull(); expect(fetchMock.mock.calls.some(([path]) => path.startsWith('/api/v1/customer-experiences'))).toBe(false);
});
it('disables the inline action during context refresh or read failure and enables it only after a verified read', async () => {
  receipts[maya.id] = savedReceipt(maya); await render(); let finish!: (response: Response) => void;
  contextRead = () => new Promise((resolve) => { finish = resolve; }); await click('Refresh context'); expect(button("Start Maya's experience")?.disabled).toBe(true);
  await act(async () => finish(failure('NOT_CONFIGURED'))); expect(button("Start Maya's experience")?.disabled).toBe(true); expect(experienceWrites()).toHaveLength(0);
  contextRead = null; await click('Refresh context'); expect(button("Start Maya's experience")?.disabled).toBe(false);
});
it('ignores a late context read after switching customer and queues only the exact newly selected reply customer', async () => {
  receipts[maya.id] = savedReceipt(maya); receipts[alex.id] = savedReceipt(alex); let finish!: (response: Response) => void;
  contextRead = (reply) => reply.id === maya.id ? new Promise((resolve) => { finish = resolve; }) : ok(workspace(reply));
  await render(); selected = alex; customerId = 'alex'; await render(); await act(async () => finish(ok(workspace(maya))));
  expect(experienceControl()?.getAttribute('aria-label')).toBe('Saved experience for Alex Rivera'); await click("Start Alex's experience"); expect(JSON.parse(experienceWrites()[0][1].body).customerId).toBe('alex');
});
it('keeps a late experience POST bound to its original customer after selecting another reply', async () => {
  receipts[maya.id] = savedReceipt(maya); receipts[alex.id] = savedReceipt(alex); let finish!: (response: Response) => void;
  experiencePost = (body) => { const saved = saveExperience(body); return new Promise((resolve) => { finish = () => resolve(ok(saved)); }); };
  await render(); await click("Start Maya's experience"); selected = alex; customerId = 'alex'; await render(); await act(async () => finish(ok(null)));
  expect(experienceControl()?.getAttribute('aria-label')).toBe('Saved experience for Alex Rivera'); expect(experienceControl()?.textContent).not.toContain('Experience queued'); expect(experienceWrites()).toHaveLength(1);
});
it('restores saved experience history and the same lost-response request after a full context-panel remount', async () => {
  receipts[maya.id] = savedReceipt(maya); commands = [experience('maya', { state: 'skipped', reasonCode: 'PROMOTIONS_DISABLED' })]; let saved: CustomerExperience;
  let first = true; experiencePost = (body) => { if (first) { first = false; saved = saveExperience(body); return Promise.reject(new TypeError('Lost experience response')); } return ok(saved); };
  await render(); expect(container.textContent).toContain('does not allow promotional messages'); await click('Start a new experience'); expect(experienceWrites()).toHaveLength(1);
  await remount(); expect(button('Recover saved experience request')).toBeDefined(); expect(container.textContent).toContain('Experience queued'); expect(experienceWrites()).toHaveLength(1);
  await click('Recover saved experience request'); expect(experienceWrites()[1][1].body).toBe(experienceWrites()[0][1].body); expect(commands).toHaveLength(2); expect(localStorage.length).toBe(0);
});
