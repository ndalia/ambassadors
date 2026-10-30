import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { releaseTelegramFeedbackRefresh } from '../../src/lib/api-client';
import type { TelegramFeedbackRefreshRelease } from '../../src/contracts';

const fetchMock = vi.fn();
function release(): TelegramFeedbackRefreshRelease {
  const disposition = { id: 'disposition-1', commandId: 'request-1', customerId: 'maya', actorId: 'manager_demo' as const,
    originalReasonCode: 'PROVIDER_OUTCOME_UNKNOWN', originalStep: 'delivery' as const, originalVersion: 4, createdAt: '2026-10-29T08:02:00Z' };
  return { command: { id: 'request-1', customerId: 'maya', sourceTaskId: 'task-1', sourceProductId: 'olive-jacket', sourceReceiptId: 'card-1',
    feedbackRevision: 3, brainRevision: 5, state: 'needs_attention', step: 'done', version: 5, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN',
    taskId: 'task-2', taskVersion: 2, reasoningReceiptId: 'reasoning-1', deliveryReceiptId: null,
    createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:02:00Z', origin: 'fresh_request', disposition }, disposition };
}
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

it('posts only the expected version and stable mutation key to the selected customer/request', async () => {
  const saved = release(); fetchMock.mockResolvedValue(ok(saved));
  const result = await releaseTelegramFeedbackRefresh('maya', 'request-1', 4, 'telegram-request-release-request-1-4');
  expect(result.data).toEqual(saved);
  const [path, init] = fetchMock.mock.calls[0];
  expect(path).toBe('/api/v1/customers/maya/telegram-feedback-refreshes/request-1/release');
  expect(init.method).toBe('POST'); expect(init.credentials).toBe('same-origin');
  expect(JSON.parse(init.body)).toEqual({ expectedVersion: 4, idempotencyKey: 'telegram-request-release-request-1-4' });
});

it.each(['command customer', 'command id', 'origin', 'disposition customer', 'disposition command', 'actor', 'original version', 'receipt id', 'missing command', 'missing disposition', 'missing nested disposition'] as const)('rejects a mismatched %s receipt', async field => {
  const saved = release();
  if (field === 'command customer') saved.command.customerId = 'jordan';
  if (field === 'command id') saved.command.id = 'another-request';
  if (field === 'origin') saved.command.origin = 'feedback_refresh';
  if (field === 'disposition customer') saved.disposition.customerId = 'jordan';
  if (field === 'disposition command') saved.disposition.commandId = 'another-request';
  if (field === 'actor') saved.disposition.actorId = 'operator_demo' as never;
  if (field === 'original version') saved.disposition.originalVersion = 3;
  if (field === 'receipt id') saved.command.disposition = { ...saved.disposition, id: 'another-disposition' };
  if (field === 'missing command') saved.command = null as never;
  if (field === 'missing disposition') saved.disposition = null as never;
  if (field === 'missing nested disposition') saved.command.disposition = null;
  fetchMock.mockResolvedValue(ok(saved));
  await expect(releaseTelegramFeedbackRefresh('maya', 'request-1', 4, 'stable-release-key')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
