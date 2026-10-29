import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { getWorkflowJob, getWorkflowJobs, retryWorkflowJob, cancelWorkflowJob } from '../../src/lib/api-client';
import { getPortalWorkflowJobs } from '../../src/lib/client/portal-api';
import { WorkflowRunDetails } from '../../src/components/WorkflowRunInspector';
import { PortalWorkflowProgress } from '../../src/components/PortalWorkflowStatus';
import type { WorkflowJob, WorkflowJobDetail } from '../../src/contracts';

vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: vi.fn() }));
const job: WorkflowJob = { id: 'job-1', workflowId: 'personalized_followup', customerId: 'maya', orderId: 'order-1', sourceReceiptId: 'receipt-1', sourceRunId: 'run-1', ruleRevision: 2, state: 'failed', step: 'reasoning', version: 3, attempt: 1, canRetry: true, canCancel: false, createdAt: '2026-10-28T20:00:00Z', updatedAt: '2026-10-28T20:01:00Z' };
const detail: WorkflowJobDetail = { job, events: [
  { id: 'event-2', type: 'failed', step: 'reasoning', timestamp: '2026-10-28T20:01:00Z', summary: '<script>Failed</script>' },
  { id: 'event-1', type: 'queued', step: 'queued', timestamp: '2026-10-28T20:00:00Z', summary: 'First checkpoint' },
] };
const response = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
afterEach(() => vi.unstubAllGlobals());

it('reads persisted job lists and details without triggering work', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response({ jobs: [job] })).mockResolvedValueOnce(response(detail)); vi.stubGlobal('fetch', fetchMock);
  expect((await getWorkflowJobs()).data.jobs[0].state).toBe('failed');
  expect((await getWorkflowJob('job/1')).data.job.version).toBe(3);
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/workflow-jobs', expect.objectContaining({ method: 'GET' }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/workflow-jobs/job%2F1', expect.objectContaining({ method: 'GET' }));
});

it('sends recovery versions and caller keys unchanged and does not auto-retry a rejected action', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response({ ...detail, job: { ...job, state: 'queued', version: 4 } })).mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'Run changed.' } }), { status: 409 })); vi.stubGlobal('fetch', fetchMock);
  await retryWorkflowJob(job.id, { expectedVersion: 3, idempotencyKey: 'retry-stable' });
  await expect(cancelWorkflowJob(job.id, { expectedVersion: 3, idempotencyKey: 'cancel-stable' })).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/workflow-jobs/job-1/retry', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 3, idempotencyKey: 'retry-stable' }) }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/workflow-jobs/job-1/cancel', expect.objectContaining({ body: JSON.stringify({ expectedVersion: 3, idempotencyKey: 'cancel-stable' }) }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('renders safe chronological events and only server-permitted manager actions', () => {
  const props = { detail, customerName: 'Maya', isManager: true, busy: false, onAction: vi.fn() };
  const manager = renderToStaticMarkup(createElement(WorkflowRunDetails, props));
  expect(manager.indexOf('First checkpoint')).toBeLessThan(manager.indexOf('&lt;script&gt;Failed'));
  expect(manager).not.toContain('<script>');
  expect(manager).toContain('Retry workflow'); expect(manager).not.toContain('Cancel pending work');
  const operator = renderToStaticMarkup(createElement(WorkflowRunDetails, { ...props, isManager: false }));
  expect(operator).not.toContain('Retry workflow'); expect(operator).toContain('A manager can apply');
  const ambiguous = renderToStaticMarkup(createElement(WorkflowRunDetails, { ...props, detail: { ...detail, job: { ...job, state: 'needs_attention', canRetry: false } } }));
  expect(ambiguous).toContain('Needs review'); expect(ambiguous).not.toContain('Retry workflow');
  expect(props.onAction).not.toHaveBeenCalled();
});

it('loads order progress after refresh with expected customer and order, without resetting any cookie', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response({ jobs: [job] })); vi.stubGlobal('fetch', fetchMock);
  expect((await getPortalWorkflowJobs('maya', 'order-1')).jobs).toEqual([job]);
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/workflow-jobs?customerId=maya&orderId=order-1', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([{ ...job, customerId: 'jordan' }, { ...job, orderId: 'another-order' }])('rejects cross-customer or cross-order job responses', async (wrongJob) => {
  const fetchMock = vi.fn().mockResolvedValue(response({ jobs: [wrongJob] })); vi.stubGlobal('fetch', fetchMock);
  await expect(getPortalWorkflowJobs('maya', 'order-1')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps queued and processing customer states separate from provider acceptance', () => {
  const pending = renderToStaticMarkup(createElement(PortalWorkflowProgress, { jobs: [{ ...job, state: 'queued', step: 'queued' }, { ...job, id: 'job-2', state: 'running', step: 'reasoning' }] }));
  expect(pending).toContain('Queued'); expect(pending).toContain('Processing'); expect(pending).not.toContain('Message accepted');
  const accepted = renderToStaticMarkup(createElement(PortalWorkflowProgress, { jobs: [{ ...job, state: 'accepted' }] }));
  expect(accepted).toContain('Message accepted'); expect(accepted).toContain('does not confirm delivery or reading');
});
