// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RecoveryWorkflowDetail } from '../../src/components/RecoveryWorkflowDetail';
import type { WorkflowJob } from '../../src/contracts';
import type { RecoveryWorkflowDelivery } from '../../src/contracts/recovery-workflow';

const session = vi.hoisted(() => ({
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  hostedSession: undefined as { actorId: string; role: 'operator' | 'manager'; expiresAt: string } | undefined,
  persona: 'operator_demo' as string | null,
  workspaceRole: 'operator' as 'operator' | 'manager',
  busy: false,
  restoring: false,
}));

vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));

const baseCase = {
  id: 'recovery-case-1',
  customerId: 'maya',
  customerName: 'Maya Chen',
  version: 3,
  state: 'approved' as const,
  order: {
    orderId: 'order-1', receiptId: 'receipt-1', runId: 'run-1', productId: 'product-1', productName: 'Silk scarf',
    totalCents: 12000, color: 'navy', purchasedAt: '2026-11-01T12:00:00.000Z',
  },
  delayEvidence: 'Carrier scan is five days late.',
  reportedBy: 'operator_demo',
  offer: {
    id: 'offer-1', caseId: 'recovery-case-1', customerId: 'maya',
    product: { id: 'product-2', name: 'Travel cream', category: 'skin', color: 'cream', tags: [], priceCents: 9000, isSale: false, imageHint: 'Travel cream' },
    catalogPriceCents: 10000, priceCents: 9000, discountPercent: 10 as const, qty: 1 as const, status: 'approved' as const,
    version: 2, expiresAt: '2026-11-04T12:00:00.000Z', proposedBy: 'operator_demo', approvedBy: 'manager_demo',
    reviewNotes: 'Reviewed the order evidence.', notificationJobId: 'job-1', createdAt: '2026-11-03T12:00:00.000Z', updatedAt: '2026-11-03T12:30:00.000Z',
  },
  createdAt: '2026-11-03T11:00:00.000Z', updatedAt: '2026-11-03T12:30:00.000Z',
};

const job = {
  id: 'job-1', workflowId: 'shipment_recovery_offer' as const, customerId: 'maya', orderId: 'order-1', sourceReceiptId: 'receipt-1', sourceRunId: 'run-1',
  ruleRevision: 7, sourceOfferId: 'offer-1', sourceOfferVersion: 2, sourceCaseId: 'recovery-case-1', sourceReportVersion: 3,
  state: 'accepted' as const, step: 'done' as const, version: 4, attempt: 1, taskId: 'task-1', deliveryReceiptId: 'delivery-1',
  canRetry: false, canCancel: false, createdAt: '2026-11-03T12:01:00.000Z', updatedAt: '2026-11-03T12:31:00.000Z',
} as WorkflowJob;

const delivery = {
  id: 'delivery-1', jobId: 'job-1', kind: 'recovery_delivery' as const, status: 'accepted' as const, messageId: 'provider-message-1',
  providerStatus: 'accepted', errorCode: null, createdAt: '2026-11-03T12:02:00.000Z', updatedAt: '2026-11-03T12:02:01.000Z',
  contactId: 'private-contact-id', contactDigest: 'private-contact-digest', providerPayload: { recipient: 'private-recipient' },
} as RecoveryWorkflowDelivery;

const secondJob = { ...job, id: 'job-2', workflowId: 'shipment_delay_update' as const, state: 'needs_attention' as const, step: 'delivery' as const, version: 2, sourceOfferId: undefined, sourceOfferVersion: undefined } as WorkflowJob;
const event = { id: 'event-1', type: 'accepted' as const, step: 'done' as const, timestamp: '2026-11-03T12:31:00.000Z', summary: 'Provider accepted the bounded delivery request.' };

function page(caseValue = baseCase, items: { job: WorkflowJob; delivery: RecoveryWorkflowDelivery | null }[] = [{ job, delivery }], nextCursor: string | null = null) {
  return {
    asOf: '2026-11-03T12:35:00.000Z', recoveryCase: caseValue, currentOrderStatus: 'needs_human' as const,
    eligibility: { offerId: 'offer-1', offerVersion: 2, eligible: true, checkedAt: '2026-11-03T12:34:00.000Z' },
    jobs: { items, total: 2, nextCursor, limit: 20 }, attentionCount: 1,
  };
}

function events(caseId = 'recovery-case-1', selectedJob = job) {
  return { asOf: '2026-11-03T12:35:00.000Z', caseId, job: selectedJob, events: { items: [event], total: 1, nextCursor: null, limit: 20 } };
}

function ok(data: unknown) {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
}

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

async function settle() {
  await act(async () => {});
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim() === text);
  if (!found) throw new Error('Missing button ' + text + '\n' + container.textContent);
  return found;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'operator_demo'; session.workspaceRole = 'operator'; session.busy = false; session.restoring = false;
});

afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('renders source-backed order, delay, decision, versions, redacted receipt, and bounded events', async () => {
  fetchMock = vi.fn().mockImplementation((path: string) => path.includes('/events/page?') ? Promise.resolve(ok(events())) : Promise.resolve(ok(page(baseCase, [{ job, delivery }]))));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: baseCase.id })));
  await settle();
  expect(container.textContent).toContain('Persisted order evidence');
  expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('run-1'); expect(container.textContent).toContain('Carrier scan is five days late.');
  expect(container.textContent).toContain('Approved'); expect(container.textContent).toContain('Rule revision 7'); expect(container.textContent).toContain('Job version 4'); expect(container.textContent).toContain('Source offer version 2');
  expect(container.textContent).toContain('Provider accepted'); expect(container.textContent).toContain('does not confirm customer delivery');
  expect(container.textContent).not.toContain('private-contact-id'); expect(container.textContent).not.toContain('private-contact-digest'); expect(container.textContent).not.toContain('private-recipient');
  expect(container.querySelector('a[href="/customers/maya"]')?.textContent).toBe('Customer relationship');
  expect(container.querySelector('a[href="/operator?caseId=recovery-case-1"]')).toBeNull(); expect(container.textContent).not.toContain('Recovery workflow source');
  await act(async () => button('Inspect').click()); await settle();
  expect(container.textContent).toContain('Provider accepted the bounded delivery request.');
  expect(fetchMock.mock.calls.every(call => call[1]?.method === 'GET')).toBe(true);
  expect(fetchMock.mock.calls.some(call => String(call[0]).includes('/recovery-cases/recovery-case-1/workflow/jobs/job-1/events/page?limit=20'))).toBe(true);
});

it('uses the projected delivery receipt when the job pointer is absent', async () => {
  const pointerlessJob = { ...job, deliveryReceiptId: undefined } as WorkflowJob;
  fetchMock = vi.fn().mockImplementation((path: string) => path.includes('/events/page?') ? Promise.resolve(ok(events())) : Promise.resolve(ok(page(baseCase, [{ job: pointerlessJob, delivery }]))));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: baseCase.id })));
  await settle(); await act(async () => button('Inspect').click()); await settle();
  expect(container.textContent).toContain('Delivery receiptdelivery-1');
  expect(container.textContent).not.toContain('Delivery receiptNot recorded');
});

it('resets job cursors on filter changes and keeps exact server totals while paging', async () => {
  fetchMock = vi.fn().mockImplementation((path: string) => {
    const url = new URL('http://workspace' + path);
    if (url.pathname.includes('/events/page')) return Promise.resolve(ok(events()));
    if (url.searchParams.get('state') === 'attention') return Promise.resolve(ok(page(baseCase, [{ job: secondJob, delivery: null }], null)));
    return Promise.resolve(ok(url.searchParams.get('cursor') ? page(baseCase, [{ job: secondJob, delivery: null }], null) : page(baseCase, [{ job, delivery }], 'cursor-2')));
  });
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: baseCase.id })));
  await settle();
  expect(container.textContent).toContain('Showing 1 of 2'); expect(button('Next').disabled).toBe(false);
  await act(async () => button('Next').click()); await settle();
  expect(container.textContent).toContain('Shipment delay update');
  expect(fetchMock.mock.calls.some(call => String(call[0]).includes('cursor=cursor-2'))).toBe(true);
  await act(async () => button('Needs attention · 1').click()); await settle();
  const attentionCall = fetchMock.mock.calls.map(call => String(call[0])).find(path => path.includes('state=attention'));
  expect(attentionCall).toContain('state=attention'); expect(attentionCall).not.toContain('cursor=cursor-2'); expect(container.textContent).toContain('Showing 1 of 2 attention jobs');
});

it('ignores a late response from an old case or role scope', async () => {
  let finishOld: (value: Response) => void = () => {};
  fetchMock = vi.fn().mockImplementation((path: string) => {
    if (path.includes('old-case')) return new Promise<Response>(resolve => { finishOld = resolve; });
    return Promise.resolve(ok(page({ ...baseCase, id: 'new-case', customerName: 'Jordan Lee' }, [])));
  });
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: 'old-case' })));
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: 'new-case' })));
  await settle(); expect(container.textContent).toContain('Jordan Lee');
  await act(async () => finishOld(ok(page({ ...baseCase, id: 'old-case', customerName: 'Old customer' }, []))));
  expect(container.textContent).not.toContain('Old customer');
  let finishRole: (value: Response) => void = () => {};
  fetchMock.mockImplementation((path: string) => {
    if (path.includes('new-case') && session.workspaceRole === 'manager') return new Promise<Response>(resolve => { finishRole = resolve; });
    return Promise.resolve(ok(page({ ...baseCase, id: 'new-case', customerName: 'Operator customer' }, [])));
  });
  session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: 'new-case' })));
  session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: 'new-case' })));
  await settle(); expect(container.textContent).toContain('Operator customer');
  await act(async () => finishRole(ok(page({ ...baseCase, id: 'new-case', customerName: 'Late manager response' }, []))));
  expect(container.textContent).not.toContain('Late manager response');
});

it('keeps historical reads available without an execution flag and does not fabricate workflow versions or provider payloads', async () => {
  const historical = { ...job, state: 'failed' as const, reasonCode: 'PROVIDER_TIMEOUT', reason: 'The provider timed out.' } as WorkflowJob;
  const historicalPage = { ...page(baseCase, [{ job: historical, delivery: { ...delivery, status: 'unknown' as const, providerStatus: null, messageId: null } }]), workflowVersion: 99, providerPayload: { secret: 'must not render' } };
  fetchMock = vi.fn().mockResolvedValue(ok(historicalPage)); vi.stubGlobal('fetch', fetchMock);
  await act(async () => root.render(createElement(RecoveryWorkflowDetail, { caseId: baseCase.id })));
  await settle();
  expect(container.textContent).toContain('Provider outcome unknown');
  await act(async () => button('Inspect').click()); await settle();
  expect(container.textContent).toContain('The provider timed out.');
  expect(container.textContent).not.toContain('workflowVersion'); expect(container.textContent).not.toContain('99'); expect(container.textContent).not.toContain('must not render');
});
