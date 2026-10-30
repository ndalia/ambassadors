import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc }));
import { applyTelegramRecommendationPause, resolveTelegramRecommendationPause } from '../../src/server/notifications/telegram-recommendation-pause';

const binding = { botDigest: 'a'.repeat(64), chatHash: 'b'.repeat(64), handleHash: 'c'.repeat(64) };
const callback = { ...binding, messageId: '42', callbackId: 'pause-callback-1', updateId: 7 };
const saved = { id: '11111111-1111-4111-8111-111111111111', customerId: 'maya', childReceiptId: '22222222-2222-4222-8222-222222222222',
  previousPreference: 'proactive', preference: 'transactional', changed: true, replayed: false,
  previousContextRevision: 3, contextRevision: 4, appliedAt: '2026-10-29T00:00:00Z' };
afterEach(() => vi.resetAllMocks());

describe('private Telegram pause RPC adapter', () => {
  it('resolves only bot/chat/registered-handle evidence and never sends an actor or arbitrary customer', async () => {
    mocks.rpc.mockResolvedValue({ source: 'fixture-binding' });
    expect(await resolveTelegramRecommendationPause(binding)).toEqual({ source: 'fixture-binding' });
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_pause_resolve', {
      p_org: 'northline', p_bot_digest: binding.botDigest, p_chat_hash: binding.chatHash, p_handle_hash: binding.handleHash,
    });
  });

  it('applies exact Telegram callback evidence and validates the saved one-way transition', async () => {
    mocks.rpc.mockResolvedValue(saved);
    expect(await applyTelegramRecommendationPause(callback)).toEqual(saved);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_pause_apply', {
      p_org: 'northline', p_bot_digest: binding.botDigest, p_chat_hash: binding.chatHash, p_handle_hash: binding.handleHash,
      p_message_id: '42', p_callback_id: 'pause-callback-1', p_update_id: 7,
    });
    mocks.rpc.mockResolvedValue({ ...saved, replayed: true });
    expect((await applyTelegramRecommendationPause({ ...callback, callbackId: 'another-callback' })).replayed).toBe(true);
  });

  it.each(['none', 'transactional'])('accepts an unchanged %s preference without a revision or change counter', async preference => {
    const noop = { ...saved, previousPreference: preference, preference, changed: false, contextRevision: 3 };
    mocks.rpc.mockResolvedValue(noop);
    expect(await applyTelegramRecommendationPause(callback)).toEqual(noop);
  });

  it.each([
    { ...callback, customerId: 'jordan' }, { ...callback, preference: 'proactive' }, { ...callback, messageId: '0' },
    { ...callback, callbackId: '' }, { ...callback, updateId: -1 }, { ...callback, botDigest: 'invalid' },
  ])('rejects malformed or caller-selected authority before RPC: %j', async value => {
    await expect(applyTelegramRecommendationPause(value)).rejects.toBeDefined();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { ...saved, preference: 'proactive' }, { ...saved, changed: false }, { ...saved, contextRevision: 3 },
    { ...saved, previousPreference: 'none' }, { ...saved, consentId: 'private-extra-field' }, { ...saved, replayed: undefined },
  ])('fails closed for a malformed saved receipt: %j', async value => {
    mocks.rpc.mockResolvedValue(value);
    await expect(applyTelegramRecommendationPause(callback)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
