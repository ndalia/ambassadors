// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  CampaignBatchDetail,
  CampaignBatchList,
  CampaignBatchRecipientPage,
  CampaignBatchReceipt,
} from '../../src/contracts/campaign-batches';

const session = vi.hoisted(() => ({
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  persona: 'manager_demo' as 'manager_demo' | 'operator_demo' | null,
  workspaceRole: 'manager' as 'manager' | 'operator',
  busy: false,
  restoring: false,
  customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }],
}));
const api = vi.hoisted(() => ({
  request: vi.fn(),
  createIdempotencyKey: vi.fn((prefix: string) => `${prefix}-test`),
}));
const ApiErrorMock = vi.hoisted(() => class ApiErrorMock extends Error {
  constructor(readonly code: string, message: string) { super(message); }
});
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/lib/api-client', () => ({
  request: api.request,
  createIdempotencyKey: api.createIdempotencyKey,
  ApiError: ApiErrorMock,
}));

import { CampaignBatchWorkspace } from '../../src/components/CampaignBatchWorkspace';

const at = '2026-11-03T20:00:00.000Z';
const receipt: CampaignBatchReceipt = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Spring synthetic outreach',
  sourceVersion: 'spring-v1',
  contentDigest: 'a'.repeat(64),
  recipientCount: 0,
  chunkSize: 100,
  state: 'draft',
  version: 2,
  createdAt: at,
};
const secondReceipt: CampaignBatchReceipt = {
  ...receipt,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Second synthetic outreach',
};
const detail: CampaignBatchDetail = {
  ...receipt,
  content: 'Synthetic offer',
  completedCount: 0,
  failedCount: 0,
  attentionCount: 0,
  cancelledCount: 0,
  queuedCount: 0,
  runningCount: 0,
  launchedAt: null,
  cancelledAt: null,
};
const secondDetail: CampaignBatchDetail = { ...detail, ...secondReceipt, content: 'Second offer' };
const page: CampaignBatchRecipientPage = { asOf: at, items: [], total: 0, nextCursor: null, limit: 50 };
const list: CampaignBatchList = { asOf: at, items: [receipt], total: 1, nextCursor: null, limit: 20 };
let root: Root;
let container: HTMLDivElement;
let activeDetails: Record<string, CampaignBatchDetail>;
let requestHandler: (path: string, input?: unknown) => Promise<{ data: unknown }>;

function button(label: string) {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === label);
  if (!found) throw new Error(`Missing button ${label}\n${container.textContent}`);
  return found;
}

async function render() {
  await act(async () => {
    root.render(createElement(CampaignBatchWorkspace));
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(session, {
    authMode: 'local-demo',
    persona: 'manager_demo',
    workspaceRole: 'manager',
    busy: false,
    restoring: false,
    customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }],
  });
  activeDetails = { [detail.id]: detail, [secondDetail.id]: secondDetail };
  requestHandler = async (path, input) => {
    if (path === '/campaign-batches') {
      const created: CampaignBatchReceipt = { ...receipt, id: '33333333-3333-4333-8333-333333333333', recipientCount: 0, version: 1 };
      activeDetails[created.id] = { ...created, content: 'Canonical saved content', completedCount: 0, failedCount: 0, attentionCount: 0, cancelledCount: 0, queuedCount: 0, runningCount: 0, launchedAt: null, cancelledAt: null };
      return { data: created };
    }
    if (path.startsWith('/campaign-batches?limit=20')) return { data: list };
    const detailMatch = path.match(/^\/campaign-batches\/([^/]+)$/);
    if (detailMatch) return { data: activeDetails[detailMatch[1]] ?? detail };
    const recipientPageMatch = path.match(/^\/campaign-batches\/([^/]+)\/recipients\?limit=50$/);
    if (recipientPageMatch) return { data: page };
    if (path.endsWith('/recipients') && input) {
      const batchId = path.split('/')[2]!;
      const payload = input as { customerIds: string[] };
      const current = activeDetails[batchId] ?? detail;
      const next = { ...current, recipientCount: current.recipientCount + payload.customerIds.length, queuedCount: current.queuedCount + payload.customerIds.length, version: current.version + 1 };
      activeDetails[batchId] = next;
      return { data: next };
    }
    if (path.endsWith('/launch')) {
      const batchId = path.split('/')[2]!;
      const current = activeDetails[batchId] ?? detail;
      const next = { ...current, state: 'queued' as const, version: current.version + 1 };
      activeDetails[batchId] = next;
      return { data: { batchId, state: 'queued', version: next.version, affectedRecipients: next.recipientCount, idempotencyKey: 'campaign-batch-launch-test' } };
    }
    throw new Error(`Unexpected campaign request ${path}`);
  };
  api.request.mockReset();
  api.request.mockImplementation((path: string, input?: unknown) => requestHandler(path, input));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('renders synthetic disclosure, exact saved content, and an existing-customer picker', async () => {
  await render();
  expect(container.textContent).toContain('Synthetic transport only');
  expect(container.textContent).toContain('Exact content for approval: Synthetic offer');
  expect(container.textContent).toContain('Choose existing customers');
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
});

it('appends selected existing IDs and launches the exact reviewed audience', async () => {
  await render();
  await act(async () => button('Append selected customers (max 100)').click());
  const append = api.request.mock.calls.find(call => typeof call[0] === 'string' && call[0].endsWith('/recipients') && call[1]);
  expect(append?.[1]).toMatchObject({ expectedVersion: 2, customerIds: ['maya', 'jordan'], expectedActorId: 'manager_demo' });
  await act(async () => button('Approve and launch').click());
  const launch = api.request.mock.calls.find(call => typeof call[0] === 'string' && call[0].endsWith('/launch'));
  expect(launch?.[1]).toMatchObject({ expectedVersion: 3, recipientCount: 2, expectedActorId: 'manager_demo', contentDigest: 'a'.repeat(64) });
});

it('does not let an actor change commit a pending append result or leave the old busy state', async () => {
  let finish!: (value: { data: CampaignBatchDetail }) => void;
  const fallback = requestHandler;
  requestHandler = async (path, input) => {
    if (path.endsWith('/recipients') && input) return new Promise(resolve => { finish = resolve; });
    return fallback(path, input);
  };
  await render();
  await act(async () => button('Append selected customers (max 100)').click());
  expect(container.textContent).toContain('Appending…');
  session.persona = 'operator_demo';
  session.workspaceRole = 'operator';
  await render();
  await act(async () => finish({ data: { ...detail, recipientCount: 2, version: 3, queuedCount: 2 } }));
  expect(container.textContent).not.toContain('Appended 2 existing customers');
  expect(container.textContent).not.toContain('Appending…');
});

it('supports selecting another batch and bounded list pagination', async () => {
  const firstPage: CampaignBatchList = { ...list, total: 2, nextCursor: 'page-2' };
  const secondPage: CampaignBatchList = { asOf: at, items: [secondReceipt], total: 2, nextCursor: null, limit: 20 };
  const fallback = requestHandler;
  requestHandler = async (path, input) => {
    if (path === '/campaign-batches?limit=20') return { data: firstPage };
    if (path === '/campaign-batches?limit=20&cursor=page-2') return { data: secondPage };
    return fallback(path, input);
  };
  await render();
  expect(button('Next campaign batches')).toBeTruthy();
  await act(async () => button('Next campaign batches').click());
  expect(container.textContent).toContain('Second synthetic outreach');
  expect(button('Previous campaign batches')).toBeTruthy();
  await act(async () => button('Open').click());
  expect(container.textContent).toContain('Exact content for approval: Second offer');
  await act(async () => button('Previous campaign batches').click());
  expect(api.request.mock.calls.some(call => call[0] === '/campaign-batches?limit=20&cursor=page-2')).toBe(true);
  expect(api.request.mock.calls.filter(call => call[0] === '/campaign-batches?limit=20').length).toBeGreaterThan(1);
});

it('starts a new draft and displays server-saved content after creation', async () => {
  await render();
  await act(async () => button('New draft').click());
  expect(button('Create synthetic draft')).toBeTruthy();
  await act(async () => button('Create synthetic draft').click());
  expect(container.textContent).toContain('Exact content for approval: Canonical saved content');
  expect(container.textContent).not.toContain('Exact content for approval: A synthetic offer for a customer operations rehearsal.');
});

it('never reselects appended customers and keeps the audience picker bounded', async () => {
  session.customers = Array.from({ length: 25 }, (_, index) => ({ id: `customer-${index}`, name: `Customer ${index}` }));
  await render();
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(20);
  expect(container.textContent).toContain('first 20 existing customers');
  await act(async () => button('Append selected customers (max 100)').click());
  const boxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  expect(boxes.every(box => !box.checked)).toBe(true);
  expect(button('Append selected customers (max 100)').disabled).toBe(true);
});

it('refreshes authoritative membership after a duplicate append conflict', async () => {
  let conflict = true;
  const fallback = requestHandler;
  requestHandler = async (path, input) => {
    if (conflict && path.endsWith('/recipients') && input) {
      conflict = false;
      throw new ApiErrorMock('CONFLICT', 'duplicate membership');
    }
    return fallback(path, input);
  };
  await render();
  await act(async () => button('Append selected customers (max 100)').click());
  expect(container.textContent).toContain('member page was refreshed');
  expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).every(box => !box.checked)).toBe(true);
  expect(api.request.mock.calls.filter(call => call[0] === `/campaign-batches/${receipt.id}/recipients?limit=50`).length).toBeGreaterThan(1);
});
