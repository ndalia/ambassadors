import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ configured: true, operational: true, rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/runtime', () => ({ operationalRuntimeEnabled: () => m.operational }));

import type { Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { getRecoveryWorkflowEventsPage, getRecoveryWorkflowPage, parseRecoveryWorkflowEventsPage, parseRecoveryWorkflowPage } from '../../src/server/recovery-workflow';

const origin = 'http://127.0.0.1:3000';
const caseId = '11111111-1111-4111-8111-111111111111';
const jobId = '22222222-2222-4222-8222-222222222222';
const offerId = '33333333-3333-4333-8333-333333333333';
const receiptId = '44444444-4444-4444-8444-444444444444';
const runId = '55555555-5555-4555-8555-555555555555';
const at = '2026-11-04T06:00:00.123456Z';
const older = '2026-11-04T05:59:59.123456Z';
const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };

const recoveryCase = {
  id: caseId, customerId: 'maya', customerName: 'Maya', version: 2, state: 'approved',
  order: { orderId: '66666666-6666-4666-8666-666666666666', receiptId, runId, productId: 'original', productName: 'Original', totalCents: 6800, color: 'cream', purchasedAt: older },
  delayEvidence: 'The carrier status and customer report were checked.', reportedBy: 'operator_demo',
  offer: { id: offerId, caseId, customerId: 'maya', product: { id: 'replacement', name: 'Replacement', category: 'shirt', color: 'cream', tags: [], priceCents: 5000, isSale: false, imageHint: 'cream shirt' },
    catalogPriceCents: 5000, priceCents: 4500, discountPercent: 10, qty: 1, status: 'approved', version: 2, expiresAt: '2026-11-05T06:00:00.000000Z', proposedBy: 'operator_demo', approvedBy: 'manager_demo', reviewNotes: 'Manager reviewed the evidence.', createdAt: older, updatedAt: at },
  createdAt: older, updatedAt: at,
};
const job = {
  id: jobId, workflowId: 'shipment_delay_update', customerId: 'maya', orderId: recoveryCase.order.orderId, sourceReceiptId: receiptId, sourceRunId: runId,
  ruleRevision: 1, sourceCaseId: caseId, sourceReportVersion: 1, state: 'needs_attention', step: 'done', version: 2, attempt: 1,
  deliveryReceiptId: '77777777-7777-4777-8777-777777777777', reasonCode: 'DELIVERY_UNVERIFIED', reason: 'Provider acceptance was not verified.', canRetry: false, canCancel: false,
  createdAt: older, updatedAt: at,
};
const delivery = { id: '77777777-7777-4777-8777-777777777777', jobId, kind: 'delay_delivery', status: 'unknown', messageId: null, providerStatus: 'unknown', errorCode: 'TELEGRAM_PROVIDER_UNKNOWN', createdAt: older, updatedAt: at };
const rawPage = { asOf: at, recoveryCase, currentOrderStatus: 'simulated_completed', eligibility: { offerId, offerVersion: 2, eligible: true, checkedAt: at },
  jobs: { items: [{ job, delivery }], total: 1, nextCursor: null, limit: 20 }, attentionCount: 1 };
const rawEvents = { asOf: at, caseId, job, events: { items: [{ id: '88888888-8888-4888-8888-888888888888', type: 'queued', step: 'queued', timestamp: older, summary: 'Queued.' }], total: 1, nextCursor: null, limit: 20 } };

const request = (path: string) => new Request(origin + path);

beforeEach(() => {
  vi.clearAllMocks();
  m.configured = true; m.operational = true;
  m.rpc.mockResolvedValue(rawPage);
  vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'false');
});
afterEach(() => vi.unstubAllEnvs());

describe('source-backed recovery workflow pages', () => {
  it('parses strict bounded filters and scope-bound microsecond cursors', () => {
    const parsed = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?state=attention&limit=50`), caseId);
    expect(parsed).toMatchObject({ state: 'attention', limit: 50, after: null });
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: parsed.scope, after: { createdAt: at, id: jobId } }), 'utf8').toString('base64url');
    expect(parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?state=attention&limit=50&cursor=${cursor}`), caseId).after).toEqual({ createdAt: at, id: jobId });
    for (const query of ['state=bad', 'limit=0', 'limit=51', 'limit=01', 'offset=1', 'state=all&state=attention', 'cursor=bad']) {
      expect(() => parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?${query}`), caseId)).toThrow(AppError);
    }
  });

  it('reads historical evidence with recovery execution disabled and derives the staff actor', async () => {
    const result = await getRecoveryWorkflowPage(principal, caseId, parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page`), caseId));
    expect(result).toMatchObject({ recoveryCase: { id: caseId }, currentOrderStatus: 'simulated_completed', eligibility: { eligible: true }, attentionCount: 1 });
    expect(result.jobs).toMatchObject({ total: 1, limit: 20, nextCursor: null, items: [{ job: { id: jobId }, delivery: { kind: 'delay_delivery' } }] });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_recovery_workflow_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_case: caseId, p_state: 'all', p_limit: 20, p_after_timestamp: null, p_after_id: null,
    });
    expect(JSON.stringify(result)).not.toContain('checkpoint');
    expect(JSON.stringify(result)).not.toContain('chat_hash');
  });

  it('accepts frozen Dew Edit product beauty attributes and rejects customer preferences in the product slot', async () => {
    const beauty = {
      routineStep: 'lip',
      benefits: ['hydration', 'lip-care'],
      features: ['fragrance-free', 'glossy'],
      launch: { campaignId: 'dew-drop', earlyAccessAt: '2026-11-01T00:00:00.000Z', publicReleaseAt: '2026-11-05T00:00:00.000Z' },
    } as const;
    const productWithBeauty = { ...recoveryCase.offer!.product, beauty };
    const pageWithBeauty = { ...rawPage, recoveryCase: { ...rawPage.recoveryCase, offer: { ...rawPage.recoveryCase.offer!, product: productWithBeauty } } };
    m.rpc.mockResolvedValueOnce(pageWithBeauty);
    const page = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page`), caseId);
    await expect(getRecoveryWorkflowPage(principal, caseId, page)).resolves.toMatchObject({ recoveryCase: { offer: { product: { beauty } } } });

    const customerPreferences = { routineInterests: ['hydration'], productPreferences: ['glossy'], vipEarlyAccess: true, updatedAt: at, source: 'customer_confirmation' };
    m.rpc.mockResolvedValueOnce({ ...pageWithBeauty, recoveryCase: { ...pageWithBeauty.recoveryCase, offer: { ...pageWithBeauty.recoveryCase.offer!, product: { ...productWithBeauty, beauty: customerPreferences } } } });
    await expect(getRecoveryWorkflowPage(principal, caseId, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('maps exact timestamp cursors and keeps attention totals independent of the state filter', async () => {
    m.rpc.mockResolvedValueOnce({ ...rawPage, jobs: { ...rawPage.jobs, items: [{ ...rawPage.jobs.items[0], job: { ...job, createdAt: at, updatedAt: at } }], total: 2, nextCursor: { createdAt: at, id: jobId }, limit: 1 }, attentionCount: 2 });
    const page = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?state=attention&limit=1`), caseId);
    const first = await getRecoveryWorkflowPage(principal, caseId, page);
    expect(first.jobs.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = JSON.parse(Buffer.from(first.jobs.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded.after).toEqual({ createdAt: at, id: jobId });
    expect(decoded.scope).toBe(page.scope);
    m.rpc.mockResolvedValueOnce({ ...rawPage, jobs: { ...rawPage.jobs, items: [{ ...rawPage.jobs.items[0], job: { ...job, createdAt: older, updatedAt: older } }], total: 2, nextCursor: null, limit: 1 }, attentionCount: 2 });
    const second = await getRecoveryWorkflowPage(principal, caseId, { ...page, cursor: first.jobs.nextCursor, after: { createdAt: at, id: jobId } });
    expect(second.jobs.items[0]!.job.createdAt).toBe(older);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_recovery_workflow_page', expect.objectContaining({ p_after_timestamp: at, p_after_id: jobId, p_state: 'attention' }));
  });

  it('rejects a returned row at or above the decoded descending cursor', async () => {
    const page = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?limit=1`), caseId);
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: page.scope, after: { createdAt: at, id: jobId } }), 'utf8').toString('base64url');
    const cursorPage = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page?limit=1&cursor=${cursor}`), caseId);
    m.rpc.mockResolvedValueOnce({ ...rawPage, jobs: { ...rawPage.jobs, items: [{ ...rawPage.jobs.items[0], job: { ...job, createdAt: at, updatedAt: at } }], total: 2, nextCursor: null, limit: 1 } });
    await expect(getRecoveryWorkflowPage(principal, caseId, cursorPage)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('rejects malformed ownership returned by the database before publishing it', async () => {
    m.rpc.mockResolvedValueOnce({ ...rawPage, jobs: { ...rawPage.jobs, items: [{ ...rawPage.jobs.items[0], job: { ...job, sourceCaseId: '99999999-9999-4999-8999-999999999999' } }] } });
    await expect(getRecoveryWorkflowPage(principal, caseId, parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page`), caseId))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('pages bounded events with job and case ownership binding', async () => {
    m.rpc.mockResolvedValueOnce(rawEvents);
    const page = parseRecoveryWorkflowEventsPage(request(`/api/v1/recovery-cases/${caseId}/workflow/jobs/${jobId}/events/page?limit=20`), caseId, jobId);
    const result = await getRecoveryWorkflowEventsPage(principal, caseId, jobId, page);
    expect(result).toMatchObject({ caseId, job: { id: jobId }, events: { items: [{ id: '88888888-8888-4888-8888-888888888888' }], total: 1, nextCursor: null, limit: 20 } });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_recovery_workflow_job_events_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_case: caseId, p_job: jobId, p_limit: 20, p_after_timestamp: null, p_after_id: null,
    });
    m.rpc.mockResolvedValueOnce({ ...rawEvents, caseId: '99999999-9999-4999-8999-999999999999' });
    await expect(getRecoveryWorkflowEventsPage(principal, caseId, jobId, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('denies foreign roles, tenants, and unavailable storage before RPC', async () => {
    const page = parseRecoveryWorkflowPage(request(`/api/v1/recovery-cases/${caseId}/workflow/page`), caseId);
    await expect(getRecoveryWorkflowPage({ ...principal, role: 'customer', customerId: 'maya' }, caseId, page)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getRecoveryWorkflowPage({ ...principal, orgId: 'northline' as 'northline', actorId: 'manager_demo' }, '99999999-9999-4999-8999-999999999999', page)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    m.configured = false;
    await expect(getRecoveryWorkflowPage(principal, caseId, page)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
