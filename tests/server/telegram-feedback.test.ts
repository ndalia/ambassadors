import { afterEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
import { applyTelegramFeedback, listTelegramFeedbackRefreshes } from '../../src/server/agents/telegram-feedback';
const staff = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const callback = { botDigest: 'a'.repeat(64), chatHash: 'b'.repeat(64), handleHash: 'c'.repeat(64), messageId: '42', callbackId: 'cb-1', updateId: 7 };
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe('Telegram feedback boundaries', () => {
  it('passes only verified callback identifiers and checks the saved result', async () => {
    m.rpc.mockResolvedValue({ customerId: 'maya', productId: 'denim-01', value: 'clear', revision: 2, changed: true });
    await applyTelegramFeedback(callback, false);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_apply', { p_org: 'northline', p_bot_digest: callback.botDigest,
      p_chat_hash: callback.chatHash, p_handle_hash: callback.handleHash, p_message_id: '42', p_callback_id: 'cb-1', p_update_id: 7 });
    m.rpc.mockResolvedValueOnce({ customerId: 'maya' });
    await expect(applyTelegramFeedback(callback, false)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('exposes staff-only matching metadata and rejects customer or foreign projections', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
    m.rpc.mockResolvedValue({ customerId: 'maya', commands: [] });
    expect(await listTelegramFeedbackRefreshes(staff, 'maya')).toEqual({ customerId: 'maya', commands: [] });
    await expect(listTelegramFeedbackRefreshes({ ...staff, role: 'customer', customerId: 'maya' }, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    m.rpc.mockResolvedValueOnce({ customerId: 'jordan', commands: [] });
    await expect(listTelegramFeedbackRefreshes(staff, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
