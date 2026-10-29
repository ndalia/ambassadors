import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AppError } from '../../src/server/errors';
import { createLocalOutreachTelegramService } from '../../src/server/notifications/local-outreach-telegram';
import type { TelegramContactPurpose } from '../../src/contracts';

const taskId = '11111111-1111-4111-8111-111111111111';
const now = 1_798_000_000_000;
const baseEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test', AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'true', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
  AMBASSADORS_SESSION_SECRET: 's'.repeat(48), TELEGRAM_BOT_TOKEN: '123456789:' + 'A'.repeat(40),
};
const principal = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: now + 3_600_000 };
const task = { id: taskId, version: 2, state: 'input_required' as const, customerId: 'maya', kind: 'prepare_recommendations' as const, stale: false };
const draft = { taskId, version: 2, customerId: 'maya', channel: 'sms' as const, state: 'draft' as const, message: 'A current recommendation is ready.' };

function contact(id: string, revision: number, chatId = '987654321', purpose: TelegramContactPurpose = 'transactional_and_proactive') {
  return { id, customerId: 'maya', mode: 'customer_linked' as const, status: 'active' as const,
    purpose, revision, botDigest: createHash('sha256').update(baseEnv.TELEGRAM_BOT_TOKEN!).digest('hex'), chatId,
    recipientLabel: 'Your connected private Telegram chat' };
}

describe('Telegram contact-bound transport', () => {
  it('consumes a private /start proof on the same cursor without a global chat', async () => {
    const store = { getOffset: vi.fn(async () => 10), setOffset: vi.fn(async (_digest: string, value: number) => value),
      get: vi.fn(), reserve: vi.fn(), settle: vi.fn(), resolveCallback: vi.fn(), childReserve: vi.fn(), childSettle: vi.fn(), resolveProductCallback: vi.fn() };
    const api = { getUpdates: vi.fn(async () => [
      { update_id: 10, message: { text: '/start ' + 'a'.repeat(43), from: { id: 77 }, chat: { id: 77, type: 'private' } } },
      { update_id: 11, message: { text: '/start ' + 'b'.repeat(43), from: { id: 88 }, chat: { id: 88, type: 'private' } } },
      { update_id: 12, message: { text: 'hello Maya', from: { id: 99 }, chat: { id: 99, type: 'private' } } },
    ]),
      sendMessage: vi.fn(), sendPhoto: vi.fn(), editMessageCaption: vi.fn(), answerCallbackQuery: vi.fn() };
    const verifyLinkProof = vi.fn(async () => ({ verified: true }));
    const service = createLocalOutreachTelegramService({ env: () => baseEnv, now: () => now, store: store as never, api: api as never,
      verifyLinkProof, assertLocalRequest: vi.fn() });

    await expect(service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 2, offset: 13, messageOutcomes: { disabled: 1 } });
    expect(verifyLinkProof).toHaveBeenNthCalledWith(1, expect.objectContaining({ chatId: '77', senderId: '77', isPrivate: true }));
    expect(verifyLinkProof).toHaveBeenNthCalledWith(2, expect.objectContaining({ chatId: '88', senderId: '88', isPrivate: true }));
    expect(api.getUpdates).toHaveBeenCalledOnce();
  });

  it('invalidates a reservation when the contact revision changes before provider I/O', async () => {
    let calls = 0;
    const resolveContact = vi.fn(async () => ++calls === 1 ? contact('22222222-2222-4222-8222-222222222222', 1) : contact('33333333-3333-4333-8333-333333333333', 2, '123456789'));
    const settle = vi.fn(async (input: any) => ({ id: '44444444-4444-4444-8444-444444444444', taskId, customerId: 'maya', taskVersion: 2,
      contactId: input.contactId, contactRevision: input.contactRevision, contactPurpose: input.contactPurpose, status: input.status,
      messageId: input.messageId, providerStatus: input.status, errorCode: input.errorCode,
      createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }));
    const store = { getOffset: vi.fn(), setOffset: vi.fn(), get: vi.fn(), childReserve: vi.fn(), childSettle: vi.fn(), resolveCallback: vi.fn(), resolveProductCallback: vi.fn(), noteIntro: vi.fn(),
      reserve: vi.fn(async () => ({ id: '44444444-4444-4444-8444-444444444444', taskId, customerId: 'maya', taskVersion: 2,
        contactId: '22222222-2222-4222-8222-222222222222', contactRevision: 1, contactPurpose: 'transactional_and_proactive', status: 'sending', messageId: null,
        providerStatus: null, errorCode: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), newlyReserved: true })), settle };
    const sendMessage = vi.fn(async () => ({ messageId: '99' }));
    const service = createLocalOutreachTelegramService({ env: () => ({ ...baseEnv, OPENAI_API_KEY: '' }), now: () => now,
      assertLocalRequest: vi.fn(), assertSameOrigin: vi.fn(), resolvePrincipal: async () => principal, resolveContact,
      getTask: async () => task as never, getDraft: async () => draft as never, getOptionalReasoning: async () => null,
      getCustomerContext: (async () => ({ messagePreference: 'proactive' })) as never,
      store: store as never, api: { sendMessage, sendPhoto: vi.fn(), editMessageCaption: vi.fn(), getUpdates: vi.fn(), answerCallbackQuery: vi.fn() } as never });

    await expect(service.send(new Request('http://127.0.0.1:3000'), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-stale-001' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorCode: 'CONTACT_CHANGED' }));
  });

  it('does not let a transactional-only contact receive proactive recommendation cards', async () => {
    const reserve = vi.fn();
    const service = createLocalOutreachTelegramService({ env: () => ({ ...baseEnv, OPENAI_API_KEY: '' }), now: () => now,
      assertLocalRequest: vi.fn(), assertSameOrigin: vi.fn(), resolvePrincipal: async () => principal,
      resolveContact: async () => contact('55555555-5555-4555-8555-555555555555', 1, '987654321', 'transactional'),
      getTask: async () => task as never, getDraft: async () => draft as never, getOptionalReasoning: async () => null,
      getCustomerContext: (async () => ({ messagePreference: 'proactive' })) as never,
      store: { reserve, settle: vi.fn(), get: vi.fn(), getOffset: vi.fn(), setOffset: vi.fn(), resolveCallback: vi.fn(), childReserve: vi.fn(), childSettle: vi.fn(), resolveProductCallback: vi.fn() } as never,
      api: { sendMessage: vi.fn(), sendPhoto: vi.fn(), editMessageCaption: vi.fn(), getUpdates: vi.fn(), answerCallbackQuery: vi.fn() } as never });
    await expect(service.send(new Request('http://127.0.0.1:3000'), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-purpose-001' }))
      .rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('rejects an invalid persisted purpose instead of treating it as proactive', async () => {
    const reserve = vi.fn();
    const service = createLocalOutreachTelegramService({ env: () => ({ ...baseEnv, OPENAI_API_KEY: '' }), now: () => now,
      assertLocalRequest: vi.fn(), assertSameOrigin: vi.fn(), resolvePrincipal: async () => principal,
      resolveContact: async () => ({ ...contact('66666666-6666-4666-8666-666666666666', 1), purpose: 'proactive' } as never),
      getTask: async () => task as never, getDraft: async () => draft as never, getOptionalReasoning: async () => null,
      getCustomerContext: (async () => ({ messagePreference: 'proactive' })) as never,
      store: { reserve, settle: vi.fn(), get: vi.fn(), getOffset: vi.fn(), setOffset: vi.fn(), resolveCallback: vi.fn(), childReserve: vi.fn(), childSettle: vi.fn(), resolveProductCallback: vi.fn() } as never,
      api: { sendMessage: vi.fn(), sendPhoto: vi.fn(), editMessageCaption: vi.fn(), getUpdates: vi.fn(), answerCallbackQuery: vi.fn() } as never });
    await expect(service.send(new Request('http://127.0.0.1:3000'), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-invalid-purpose' }))
      .rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('treats stale link proof failures as consumable updates', async () => {
    const store = { getOffset: vi.fn(async () => 4), setOffset: vi.fn(async (_digest: string, value: number) => value), get: vi.fn(), reserve: vi.fn(), settle: vi.fn(), resolveCallback: vi.fn(), childReserve: vi.fn(), childSettle: vi.fn(), resolveProductCallback: vi.fn() };
    const api = { getUpdates: vi.fn(async () => [{ update_id: 4, message: { text: '/start ' + 'b'.repeat(43), from: { id: 88 }, chat: { id: 88, type: 'private' } } }]),
      sendMessage: vi.fn(), sendPhoto: vi.fn(), editMessageCaption: vi.fn(), answerCallbackQuery: vi.fn() };
    const verifyLinkProof = vi.fn(async () => { throw new AppError('CONFLICT', 'stale'); });
    const service = createLocalOutreachTelegramService({ env: () => baseEnv, store: store as never, api: api as never, verifyLinkProof, assertLocalRequest: vi.fn() });
    await expect(service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 0, offset: 5 });
  });
});
