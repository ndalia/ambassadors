import { vi } from 'vitest';
import { customers } from '../../../src/fixtures/demo-data';
import { AppError } from '../../../src/server/errors';
import { createSmsOutbox } from '../../../src/server/notifications/outbox';
import type { SmsEnqueue, SmsReceipt, SmsOutboxStore, SmsServerPorts } from '../../../src/server/notifications/contracts';
import type { ProviderResult } from '../../../src/server/notifications/twilio';

export const uuid = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const request = new Request('https://demo.example/internal', { method: 'POST', headers: { origin: 'https://demo.example' } });
// Mock durable-port contract tests only. This store is not exported or used as a persistence fallback.
export function fixture() {
  const state = { now: 1000, status: 'ready' as SmsReceipt['state'], fingerprint: '', notBefore: 0,
    principal: { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: 100_000 },
    profile: structuredClone(customers.find(c => c.id === 'maya')!),
    task: { id: uuid(1), customerId: 'maya', kind: 'prepare_recommendations', state: 'queued', version: 0, stale: false } as any,
    contact: { id: uuid(2), orgId: 'northline' as const, customerId: 'maya', revision: 1, phone: '+12025550123', verified: true,
      consentId: uuid(3), purpose: 'demo_notification' as const, expiresAtMs: 90_000, revoked: false, optedOut: false },
    attempt: 1, binding: undefined as SmsEnqueue | undefined,
  };
  const receipt = (): SmsReceipt => ({ id: uuid(4), taskId: state.task.id, channel: 'sms', state: state.status });
  const ports: SmsServerPorts = {
    resolvePrincipal: vi.fn(async () => ({ ...state.principal })), assertSameOrigin: vi.fn(),
    getCustomer: vi.fn(async () => structuredClone(state.profile)), getTask: vi.fn(async () => structuredClone(state.task)),
    loadSmsContact: vi.fn(async () => structuredClone(state.contact)),
  };
  const store: SmsOutboxStore = {
    enqueue: vi.fn(async input => { if (state.fingerprint && state.fingerprint !== input.fingerprint) throw new AppError('CONFLICT', 'Changed notification replay.');
      state.fingerprint = input.fingerprint; state.binding ??= structuredClone(input); return receipt(); }),
    claim: vi.fn(async (_principal, id) => {
      if (id !== uuid(4) || !['ready', 'retry'].includes(state.status) || state.notBefore > state.now) return null;
      state.status = 'claimed'; const { idempotencyKey: _key, fingerprint: _fingerprint, ...binding } = state.binding!;
      return { ...binding, id, revision: 1, attempt: state.attempt, attemptId: uuid(5) };
    }),
    beginSend: vi.fn(async () => { if (state.status !== 'claimed') return false; state.status = 'sending'; return true; }),
    suppress: vi.fn(async () => { state.status = 'suppressed'; return receipt(); }),
    settle: vi.fn(async (_claim, result, retryAt) => {
      state.status = result.kind === 'accepted' ? 'accepted' : result.kind === 'unknown' ? 'unknown'
        : result.kind === 'retry_safe' ? retryAt === null ? 'failed' : 'retry' : result.optedOut ? 'suppressed' : 'failed';
      state.notBefore = retryAt ?? 0; return receipt();
    }),
  };
  const provider = { assertCustomSmsCapability: vi.fn(async () => {}), send: vi.fn(async (_input: unknown): Promise<ProviderResult> => ({ kind: 'accepted', sid: 'SM' + 'a'.repeat(32), status: 'accepted' })) };
  const options = { enabled: true, now: () => state.now, appOrigin: 'https://demo.example', ports, store, provider };
  const service = () => createSmsOutbox(options)!;
  const enqueue = { taskId: state.task.id, idempotencyKey: 'demo-enqueue-key' };
  const dispatch = { notificationId: uuid(4), idempotencyKey: 'demo-dispatch-key' };
  return { state, ports, store, provider, options, service, enqueue, dispatch };
}
