import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { PlaybookReviewCard } from '../../src/components/PlaybookReviewCard';
import { playbookReviewScope, submitPlaybookReview, type ReviewKeyStore } from '../../src/lib/client/playbook-review';
import type { AgentRun, HumanCase, Playbook } from '../../src/contracts';

const playbook: Playbook = { id: 'playbook-1', code: 'store_fulfillment', status: 'proposed', enabled: false, description: 'Fulfill eligible orders from verified store stock.', sourceCaseId: 'case-1', constraints: { maxOrderValueCents: 10000, storeStockGte: 1, customerConsentRequired: true } };
const sourceCase: HumanCase = { id: 'case-1', customerId: 'maya', runId: 'run-1', productId: 'denim', failureCode: 'WAREHOUSE_EMPTY', state: 'resolved', summary: 'Warehouse unavailable.', resolution: 'Verified SF store stock.', evidence: '<script>stock proof</script>', operatorMinutes: 2 };
const sourceRun: AgentRun = { id: 'run-1', customerId: 'maya', state: 'needs_human', task: 'purchase', events: [
  { id: '2', runId: 'run-1', type: 'human_resolved', actor: 'operator', summary: 'Resolved second.', timestamp: '2026-10-28T20:01:00Z' },
  { id: '1', runId: 'run-1', type: 'tool_failed', actor: 'brand_agent', summary: 'Failed first.', timestamp: '2026-10-28T20:00:00Z' },
] };
function input(keys: ReviewKeyStore = new Map()) { return { playbook, decision: 'approve' as const, notes: 'Verified limits, consent and stock.', reviewedScope: playbookReviewScope(playbook), persona: 'manager_demo' as const, dataMode: 'live_demo' as const, keys }; }
const result = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
afterEach(() => vi.unstubAllGlobals());

it('blocks operator decisions, illustrative data, unreviewed scope and short notes before a write', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  await expect(submitPlaybookReview({ ...input(), persona: 'operator_demo' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(submitPlaybookReview({ ...input(), dataMode: 'seeded' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  await expect(submitPlaybookReview({ ...input(), reviewedScope: undefined })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(submitPlaybookReview({ ...input(), notes: 'short' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('invalidates review when any displayed policy scope changes and blocks already-decided proposals', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  await expect(submitPlaybookReview({ ...input(), playbook: { ...playbook, constraints: { ...playbook.constraints, maxOrderValueCents: 20000 } } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(submitPlaybookReview({ ...input(), playbook: { ...playbook, status: 'approved', enabled: true } })).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('retains the same exact review key after failure and surfaces only the server returned status', async () => {
  const fetchMock = vi.fn().mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce(result({ ...playbook, status: 'approved', enabled: false, approvedBy: 'manager_demo' })); vi.stubGlobal('fetch', fetchMock);
  const review = input();
  await expect(submitPlaybookReview(review)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  const response = await submitPlaybookReview(review);
  expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ approverId: 'manager_demo', decision: 'approve', notes: review.notes });
  expect(response.data.status).toBe('approved'); expect(response.data.enabled).toBe(false);
  expect(playbook.status).toBe('proposed');
  expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(['/api/v1/playbooks/playbook-1/approve', '/api/v1/playbooks/playbook-1/approve']);
});

it('uses a new key for a different decision and never automatically retries a server rejection', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'APPROVAL_REQUIRED', message: 'Policy evaluation failed.' } }), { status: 409 })).mockResolvedValueOnce(result({ ...playbook, status: 'rejected' })); vi.stubGlobal('fetch', fetchMock);
  const review = input();
  await expect(submitPlaybookReview(review)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await submitPlaybookReview({ ...review, decision: 'reject' });
  const [approval, rejection] = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body));
  expect(approval.idempotencyKey).not.toBe(rejection.idempotencyKey); expect(rejection.decision).toBe('reject');
});

it('shows source evidence and safe ordered trace, with read-only operator presentation and no execution on render', () => {
  const props = { playbook, sourceCase, sourceRun, customerName: 'Maya Chen', canDecide: false, busy: null, notes: '', onNotes: vi.fn(), onReview: vi.fn(), onDecision: vi.fn() };
  const html = renderToStaticMarkup(createElement(PlaybookReviewCard, props));
  expect(html).toContain('Maya Chen'); expect(html).toContain('Verified SF store stock.'); expect(html).toContain('&lt;script&gt;stock proof&lt;/script&gt;'); expect(html).not.toContain('<script>');
  expect(html.indexOf('Failed first.')).toBeLessThan(html.indexOf('Resolved second.'));
  expect(html).not.toContain('<form'); expect(html).not.toContain('Approve playbook'); expect(html).toContain('Manager review is required');
  expect(props.onDecision).not.toHaveBeenCalled();
  const manager = renderToStaticMarkup(createElement(PlaybookReviewCard, { ...props, canDecide: true, notes: input().notes, reviewedScope: playbookReviewScope(playbook) }));
  expect(manager).toContain('Approve playbook'); expect(manager).toContain('Reject proposal'); expect(manager).not.toContain('disabled=""');
  const changed = renderToStaticMarkup(createElement(PlaybookReviewCard, { ...props, canDecide: true, notes: input().notes, reviewedScope: 'old scope' }));
  expect(changed).toContain('disabled=""');
});
