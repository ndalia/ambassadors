// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { CustomerExperience, QueuedCampaignReceipt } from '../../src/contracts';

const backend = vi.hoisted(() => ({ rpc: vi.fn(), status: vi.fn() }));
const session = vi.hoisted(() => ({ persona: 'operator_demo', busy: false, restoring: false }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: backend.rpc }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: backend.status }) }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
import { QueuedCampaignsWorkspace } from '../../src/components/QueuedCampaignsWorkspace';
import { readCampaignJournal } from '../../src/lib/client/queued-campaigns';

let issueSession: typeof import('../../src/server/auth').issueSession;
let GET: typeof import('../../src/app/api/v1/queued-campaigns/route').GET;
let POST: typeof import('../../src/app/api/v1/queued-campaigns/route').POST;
let detailGET: typeof import('../../src/app/api/v1/queued-campaigns/[id]/route').GET;
beforeAll(async () => {
  // Real server modules enforce their environment at import; UI rendering still runs in happy-dom.
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')!;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
  try {
    issueSession = (await import('../../src/server/auth')).issueSession;
    ({ GET, POST } = await import('../../src/app/api/v1/queued-campaigns/route'));
    detailGET = (await import('../../src/app/api/v1/queued-campaigns/[id]/route')).GET;
  } finally { Object.defineProperty(globalThis, 'window', descriptor); }
});

const origin = 'http://127.0.0.1:3000'; const at = '2026-10-29T20:00:00Z';
let root: Root; let container: HTMLDivElement; let cookieActor: 'operator_demo' | 'manager_demo';
let loseNextCommittedResponse: boolean;
let committed: Map<string, QueuedCampaignReceipt>; let nextId: number;
let postResponses: Array<{ status: number; body: Record<string, unknown>; result: unknown }>;
const fetchMock = vi.fn();
const queuedWrites = () => backend.rpc.mock.calls.filter(([name]) => name === 'ambassadors_local_queued_campaign_enqueue');
const uuid = (prefix: number, id: number) => prefix + '0000000-0000-4000-8000-' + String(id).padStart(12, '0');
function member(receipt: QueuedCampaignReceipt): CustomerExperience {
  return { id: receipt.recipients[0].commandId, customerId: 'maya', customerName: 'Maya Chen', state: 'queued', step: 'queued', version: 1, attempt: 0, reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: at };
}
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((target) => target.textContent === label);
async function click(label: string) { await act(async () => { const target = button(label); if (!target) throw new Error('Missing ' + label + ': ' + container.textContent); target.click(); }); }
async function render() { await act(async () => root.render(createElement(QueuedCampaignsWorkspace))); }
async function prepare() {
  await render(); await act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[name="campaignName"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'October edit');
    input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  for (const [key, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_APP_ORIGIN: origin,
    AMBASSADORS_SESSION_SECRET: 'actor-regression-fixture-secret-at-least-32-characters', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'true', TELEGRAM_BOT_TOKEN: 'actor-regression-fixture-token' })) vi.stubEnv(key, value);
  cookieActor = 'operator_demo'; loseNextCommittedResponse = false; committed = new Map(); nextId = 0; postResponses = [];
  session.persona = 'operator_demo'; backend.status.mockReset().mockReturnValue({ enabled: true, configured: true }); backend.rpc.mockReset(); fetchMock.mockReset();
  backend.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    const actor = args.p_actor as string;
    if (name === 'ambassadors_local_queued_campaign_enqueue') {
      const key = actor + ':' + args.p_key;
      if (!committed.has(key)) {
        const id = ++nextId;
        committed.set(key, { id: uuid(1, id), name: args.p_name as string, createdAt: at, recipients: (args.p_customers as string[]).map((customerId) => ({ customerId, commandId: uuid(2, id) })) });
      }
      return committed.get(key);
    }
    const receipts = Array.from(committed.entries()).filter(([key]) => key.startsWith(actor + ':')).map(([, receipt]) => receipt);
    if (name === 'ambassadors_local_queued_campaign_list') return { asOf: at, total: receipts.length, limit: 20, campaigns: receipts.map((receipt) => ({ receipt, members: [member(receipt)] })) };
    if (name === 'ambassadors_local_queued_campaign_get') { const receipt = receipts.find((item) => item.id === args.p_id)!; return { asOf: at, receipt, members: receipt ? [member(receipt)] : [] }; }
    throw new Error('Unexpected RPC ' + name);
  });
  fetchMock.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/api/v1/customers') return new Response(JSON.stringify({ ok: true, data: [{ id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['Relaxed'], preferredColors: ['Neutral'], size: 'M', budgetCents: 15000, consented: true }] }));
    const request = new Request(origin + path, { method: init.method, headers: { cookie: issueSession(cookieActor).cookie.split(';')[0], ...(init.method === 'POST' ? { origin, 'content-type': 'application/json' } : {}) }, ...(init.body ? { body: init.body } : {}) });
    // happy-dom strips browser-forbidden headers in Request construction; the server receives these transport headers.
    request.headers.set('cookie', issueSession(cookieActor).cookie.split(';')[0]);
    if (init.method === 'POST') request.headers.set('origin', origin);
    if (path === '/api/v1/queued-campaigns' && init.method === 'POST') {
      const response = await POST(request); const result = await response.clone().json();
      postResponses.push({ status: response.status, body: JSON.parse(init.body as string), result });
      if (loseNextCommittedResponse && response.ok) { loseNextCommittedResponse = false; throw new TypeError('Response lost after commit'); }
      return response;
    }
    if (path === '/api/v1/queued-campaigns' && init.method === 'GET') return GET(request);
    if (path.startsWith('/api/v1/queued-campaigns/') && init.method === 'GET') return detailGET(request, { params: Promise.resolve({ id: path.split('/').at(-1)! }) });
    throw new Error('Unexpected HTTP effect ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('rejects a cookie-only actor switch during recovery and later replays the original actor receipt and mapping', async () => {
  loseNextCommittedResponse = true; await prepare(); await click('Queue personalized messages');
  expect(postResponses[0].status, JSON.stringify(postResponses[0].result)).toBe(200); expect(committed.size).toBe(1); expect(queuedWrites()).toHaveLength(1);
  const originalJournal = readCampaignJournal(localStorage)!; const originalReceipt = Array.from(committed.values())[0];
  expect(postResponses[0].body).toEqual({ ...originalJournal.body, expectedActorId: originalJournal.actorId });
  expect(Object.keys(originalJournal.body).sort()).toEqual(['customerIds', 'idempotencyKey', 'name']);
  expect(originalJournal.actorId).toBe('operator_demo'); expect(container.textContent).toContain('submission response is unconfirmed');
  cookieActor = 'manager_demo'; await click('Recover saved campaign request');
  expect({ status: postResponses[1].status, enqueueCalls: queuedWrites().length, committedParents: committed.size }).toEqual({ status: 403, enqueueCalls: 1, committedParents: 1 });
  expect(readCampaignJournal(localStorage)).toEqual(originalJournal); expect(session.persona).toBe('operator_demo');
  cookieActor = 'operator_demo'; await click('Recover saved campaign request');
  expect(postResponses[2].status).toBe(200); expect((postResponses[2].result as { data: QueuedCampaignReceipt }).data).toEqual(originalReceipt);
  expect(postResponses[2].body).toEqual(postResponses[0].body); expect(committed.size).toBe(1); expect(queuedWrites()).toHaveLength(2);
  expect(readCampaignJournal(localStorage)).toBeNull(); expect(container.textContent).toContain('Campaign saved');
});
it('rejects a fresh Operator UI submission with a Manager cookie before any enqueue RPC', async () => {
  cookieActor = 'manager_demo'; await prepare(); await click('Queue personalized messages');
  expect({ status: postResponses[0].status, enqueueCalls: queuedWrites().length, committedParents: committed.size }).toEqual({ status: 403, enqueueCalls: 0, committedParents: 0 });
  expect(readCampaignJournal(localStorage)?.actorId).toBe('operator_demo'); expect(button('Queue personalized messages')?.disabled).toBe(true);
});
it('recovers the same-actor lost response successfully through the real route contract', async () => {
  loseNextCommittedResponse = true; await prepare(); await click('Queue personalized messages'); const original = Array.from(committed.values())[0];
  expect(postResponses[0].status, JSON.stringify(postResponses[0].result)).toBe(200); expect(readCampaignJournal(localStorage)?.actorId).toBe('operator_demo');
  await click('Recover saved campaign request'); expect(postResponses[1].status).toBe(200); expect((postResponses[1].result as { data: QueuedCampaignReceipt }).data).toEqual(original);
  expect(postResponses[1].body).toEqual(postResponses[0].body); expect(queuedWrites()).toHaveLength(2); expect(committed.size).toBe(1); expect(readCampaignJournal(localStorage)).toBeNull();
});
