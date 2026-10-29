// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { CustomerExperience } from '../../src/contracts';
import { AppError } from '../../src/server/errors';
import { enqueueCustomerExperience } from '../../src/lib/api-client';

const backend = vi.hoisted(() => ({ rpc: vi.fn(), status: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: backend.rpc }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: backend.status }) }));
import { CustomerExperienceControl } from '../../src/components/CustomerExperienceControl';

let issueSession: typeof import('../../src/server/auth').issueSession;
let GET: typeof import('../../src/app/api/v1/customer-experiences/route').GET;
let POST: typeof import('../../src/app/api/v1/customer-experiences/route').POST;
beforeAll(async () => {
  // Server modules check their environment at import; the mounted control still runs in happy-dom.
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')!;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
  try {
    issueSession = (await import('../../src/server/auth')).issueSession;
    ({ GET, POST } = await import('../../src/app/api/v1/customer-experiences/route'));
  } finally { Object.defineProperty(globalThis, 'window', descriptor); }
});

const origin = 'http://127.0.0.1:3000'; const at = '2026-10-29T20:00:00Z';
const storageKey = 'ambassadors.customerExperience.pending.operator_demo.maya';
let root: Root; let container: HTMLDivElement;
let cookieActor: 'operator_demo' | 'manager_demo'; let uiPersona: 'operator_demo' | 'manager_demo';
let loseNextCommittedResponse: boolean; let enqueueUnavailable: boolean; let committed: Map<string, CustomerExperience>;
let postResponses: Array<{ status: number; body: Record<string, unknown>; result: unknown }>;
const fetchMock = vi.fn();
const writes = () => backend.rpc.mock.calls.filter(([name]) => name === 'ambassadors_local_customer_experience_enqueue');
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((target) => target.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label + ': ' + container.textContent); target.click(); }); }
async function render() { await act(async () => root.render(createElement(CustomerExperienceControl, { customerId: 'maya', customerName: 'Maya Chen', persona: uiPersona }))); }
async function remount() { await act(async () => root.unmount()); root = createRoot(container); await render(); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  for (const [key, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_APP_ORIGIN: origin,
    AMBASSADORS_SESSION_SECRET: 'experience-actor-fixture-secret-at-least-32-characters', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'false', TELEGRAM_BOT_TOKEN: 'experience-actor-fixture-token' })) vi.stubEnv(key, value);
  cookieActor = 'operator_demo'; uiPersona = 'operator_demo'; loseNextCommittedResponse = false; enqueueUnavailable = false; committed = new Map(); postResponses = [];
  backend.status.mockReset().mockReturnValue({ enabled: false, configured: false }); backend.rpc.mockReset(); fetchMock.mockReset();
  backend.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_local_customer_experience_enqueue') {
      if (enqueueUnavailable) throw new AppError('NOT_CONFIGURED', 'The fixture database is temporarily unavailable.');
      const key = args.p_actor + ':' + args.p_key;
      if (!committed.has(key)) committed.set(key, { id: '10000000-0000-4000-8000-' + String(committed.size + 1).padStart(12, '0'),
        customerId: args.p_customer as string, customerName: 'Maya Chen', state: 'skipped', step: 'done', version: 1, attempt: 0,
        reasonCode: 'TRANSPORT_DISABLED', effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: at });
      return committed.get(key);
    }
    if (name === 'ambassadors_local_customer_experience_list') {
      const commands = Array.from(committed.values()).filter((command) => command.customerId === args.p_customer);
      return { customerId: args.p_customer, commands, total: commands.length, limit: 50 };
    }
    throw new Error('Unexpected RPC ' + name);
  });
  fetchMock.mockImplementation(async (path: string, init: RequestInit) => {
    const request = new Request(origin + path, { method: init.method, ...(init.body ? { body: init.body, headers: { 'content-type': 'application/json' } } : {}) });
    // The server receives these transport headers; happy-dom strips them in Request construction.
    request.headers.set('cookie', issueSession(cookieActor).cookie.split(';')[0]);
    if (init.method === 'POST') request.headers.set('origin', origin);
    if (path === '/api/v1/customer-experiences' && init.method === 'POST') {
      const response = await POST(request); const result = await response.clone().json();
      postResponses.push({ status: response.status, body: JSON.parse(init.body as string), result });
      if (loseNextCommittedResponse && response.ok) { loseNextCommittedResponse = false; throw new TypeError('Response lost after terminal commit'); }
      return response;
    }
    if (path.startsWith('/api/v1/customer-experiences?') && init.method === 'GET') return GET(request);
    throw new Error('Unexpected HTTP effect ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('rejects cookie-only actor changes after a lost terminal commit and later recovers the exact original command', async () => {
  loseNextCommittedResponse = true; await render(); await click("Start Maya's experience");
  expect(postResponses[0].status, JSON.stringify(postResponses[0].result)).toBe(200); expect(committed.size).toBe(1); expect(writes()).toHaveLength(1);
  const originalKey = localStorage.getItem(storageKey)!; const originalCommand = Array.from(committed.values())[0]; expect(originalCommand.state).toBe('skipped');
  expect(postResponses[0].body).toEqual({ customerId: 'maya', idempotencyKey: originalKey, expectedActorId: 'operator_demo' });
  cookieActor = 'manager_demo'; await click('Recover saved experience request');
  expect({ status: postResponses[1].status, enqueueCalls: writes().length, commands: committed.size }).toEqual({ status: 403, enqueueCalls: 1, commands: 1 });
  expect(localStorage.getItem(storageKey)).toBe(originalKey); expect(uiPersona).toBe('operator_demo'); expect(button('Start a new experience')).toBeUndefined();
  expect(container.textContent).toContain('Switch to Manager, then back to Operator');
  await remount(); expect(localStorage.getItem(storageKey)).toBe(originalKey); expect(button('Recover saved experience request')).toBeDefined();
  cookieActor = 'operator_demo'; await click('Recover saved experience request');
  expect(postResponses[2].status).toBe(200); expect((postResponses[2].result as { data: CustomerExperience }).data).toEqual(originalCommand);
  expect(postResponses[2].body).toEqual(postResponses[0].body); expect(writes()).toHaveLength(2); expect(committed.size).toBe(1); expect(localStorage.getItem(storageKey)).toBeNull();
});
it('rejects a fresh Operator control with a Manager cookie before any enqueue and retains its pending key', async () => {
  cookieActor = 'manager_demo'; await render(); await click("Start Maya's experience");
  expect({ status: postResponses[0].status, enqueueCalls: writes().length, commands: committed.size }).toEqual({ status: 403, enqueueCalls: 0, commands: 0 });
  expect(localStorage.getItem(storageKey)).toBeTruthy(); expect(button('Recover saved experience request')).toBeDefined();
});
it('allows exact same-actor recovery through the real route contract after losing a terminal response', async () => {
  loseNextCommittedResponse = true; await render(); await click("Start Maya's experience");
  expect(postResponses[0].status, JSON.stringify(postResponses[0].result)).toBe(200); const original = Array.from(committed.values())[0]; const key = localStorage.getItem(storageKey);
  await remount(); expect(localStorage.getItem(storageKey)).toBe(key); await click('Recover saved experience request');
  expect(postResponses[1].status).toBe(200); expect((postResponses[1].result as { data: CustomerExperience }).data).toEqual(original);
  expect(postResponses[1].body).toEqual(postResponses[0].body); expect(writes()).toHaveLength(2); expect(committed.size).toBe(1); expect(localStorage.getItem(storageKey)).toBeNull();
});
it('keeps the original role-scoped request through role navigation and a complete control remount', async () => {
  loseNextCommittedResponse = true; await render(); await click("Start Maya's experience"); const originalKey = localStorage.getItem(storageKey);
  uiPersona = 'manager_demo'; cookieActor = 'manager_demo'; await render(); await remount();
  expect(localStorage.getItem(storageKey)).toBe(originalKey); expect(postResponses).toHaveLength(1); expect(button('Recover saved experience request')).toBeUndefined();
  uiPersona = 'operator_demo'; cookieActor = 'operator_demo'; await render(); expect(button('Recover saved experience request')).toBeDefined();
  await click('Recover saved experience request'); expect(postResponses[1].body).toEqual(postResponses[0].body); expect(committed.size).toBe(1); expect(localStorage.getItem(storageKey)).toBeNull();
});
it('retains the original uncertain key when a recovery is temporarily unavailable and later replays it exactly', async () => {
  loseNextCommittedResponse = true; await render(); await click("Start Maya's experience"); const originalKey = localStorage.getItem(storageKey); const originalCommand = Array.from(committed.values())[0];
  enqueueUnavailable = true; await click('Recover saved experience request');
  expect(postResponses[1].status).toBe(503); expect(localStorage.getItem(storageKey)).toBe(originalKey); expect(button('Start a new experience')).toBeUndefined();
  expect(button('Recover saved experience request')).toBeDefined(); expect(committed.size).toBe(1);
  enqueueUnavailable = false; await remount(); await click('Recover saved experience request');
  expect(postResponses[2].status).toBe(200); expect(postResponses[2].body).toEqual(postResponses[0].body); expect((postResponses[2].result as { data: CustomerExperience }).data).toEqual(originalCommand);
  expect(committed.size).toBe(1); expect(localStorage.getItem(storageKey)).toBeNull();
});
it('adopts another tab’s saved unknown request as recovery even from a stale fresh-request button', async () => {
  await render(); expect(button("Start Maya's experience")?.disabled).toBe(false); expect(localStorage.getItem(storageKey)).toBeNull();
  const originalKey = 'customer-experience-other-tab-original';
  localStorage.setItem(storageKey, originalKey); loseNextCommittedResponse = true;
  await expect(enqueueCustomerExperience({ customerId: 'maya', idempotencyKey: originalKey, expectedActorId: 'operator_demo' })).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  const originalCommand = Array.from(committed.values())[0]; expect(originalCommand.state).toBe('skipped'); expect(committed.size).toBe(1);
  expect(button("Start Maya's experience")?.disabled).toBe(false); expect(button('Recover saved experience request')).toBeUndefined();
  enqueueUnavailable = true; await click("Start Maya's experience");
  expect(postResponses[1].status).toBe(503); expect(postResponses[1].body).toEqual(postResponses[0].body);
  expect({ savedKey: localStorage.getItem(storageKey), canRecover: Boolean(button('Recover saved experience request')) }).toEqual({ savedKey: originalKey, canRecover: true });
  expect(button('Start a new experience')).toBeUndefined(); expect(committed.size).toBe(1);
  enqueueUnavailable = false; await remount(); await click('Recover saved experience request');
  expect(postResponses[2].status).toBe(200); expect(postResponses[2].body).toEqual(postResponses[0].body); expect((postResponses[2].result as { data: CustomerExperience }).data).toEqual(originalCommand);
  expect(committed.size).toBe(1); expect(localStorage.getItem(storageKey)).toBeNull();
});
