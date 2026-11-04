import { beforeEach, expect, it, vi } from 'vitest';
import { createCustomerSmsTask, enqueueCustomerSmsNotification } from '../../src/lib/client/portal-sms';

const taskId = '70000000-0000-4000-8000-000000000012';
const customerAgentId = '70000000-0000-4000-8000-000000000011';
const consentId = '70000000-0000-4000-8000-000000000014';
const task = { id: taskId, agentId: customerAgentId, customerId: 'maya', kind: 'prepare_recommendations' as const,
  state: 'queued' as const, version: 0, checkpoint: { step: 'queued' as const, brainRevision: 1 }, createdAt: '2026-11-04T20:00:00.000Z', updatedAt: '2026-11-04T20:00:00.000Z' };
const receipt = { id: '70000000-0000-4000-8000-000000000013', taskId, channel: 'sms' as const, state: 'ready' as const };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => vi.unstubAllGlobals());

it('creates a recommendation task with a same-origin customer request and verifies ownership', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok(task));
  vi.stubGlobal('fetch', fetcher);
  await expect(createCustomerSmsTask('maya', 'sms-task-' + consentId)).resolves.toMatchObject({ data: task });
  expect(fetcher).toHaveBeenCalledWith('/api/v1/customer-agent/tasks', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'prepare_recommendations', idempotencyKey: 'sms-task-' + consentId }),
  }));
});

it('rejects a task response for another customer before admitting SMS', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...task, customerId: 'jordan' }));
  vi.stubGlobal('fetch', fetcher);
  await expect(createCustomerSmsTask('maya', 'sms-task-' + consentId)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

it('sends the consent fence and stable key, and verifies the task-bound receipt', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok(receipt));
  vi.stubGlobal('fetch', fetcher);
  await expect(enqueueCustomerSmsNotification(taskId, { idempotencyKey: 'sms-notify-' + consentId, expectedConsentId: consentId })).resolves.toMatchObject({ data: receipt });
  expect(fetcher).toHaveBeenCalledWith(`/api/v1/customer-agent/tasks/${taskId}/notifications/sms`, expect.objectContaining({
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idempotencyKey: 'sms-notify-' + consentId, expectedConsentId: consentId }),
  }));
});

it('rejects malformed receipt bindings and forged task/consent inputs before fetch', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...receipt, taskId: '70000000-0000-4000-8000-000000000099' }));
  vi.stubGlobal('fetch', fetcher);
  await expect(enqueueCustomerSmsNotification(taskId, { idempotencyKey: 'sms-notify-' + consentId, expectedConsentId: consentId })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(enqueueCustomerSmsNotification('not-a-uuid', { idempotencyKey: 'sms-notify-' + consentId, expectedConsentId: consentId })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(enqueueCustomerSmsNotification(taskId, { idempotencyKey: 'sms-notify-' + consentId, expectedConsentId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
