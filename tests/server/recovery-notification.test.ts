import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createRecoveryOfferTelegramService } from '../../src/server/notifications/recovery-offer-telegram';

const token = '123456789:' + 'A'.repeat(40);
const jobId = '11111111-1111-4111-8111-111111111111';
const owner = '99999999-9999-4999-8999-999999999999';
const offerId = '22222222-2222-4222-8222-222222222222';
const contactId = '33333333-3333-4333-8333-333333333333';
const now = Date.parse('2026-10-28T12:00:00Z');
const botDigest = createHash('sha256').update(token).digest('hex');
const input = {
  jobId, owner, fence: 3, offerId, offerVersion: 2, customerId: 'maya', customerFirstName: 'Maya', originalProductName: 'Delayed Trench',
  offerProductId: 'cardigan-cream-01', offerProductName: 'Soft Knit Cardigan', priceCents: 9000, catalogPriceCents: 10000,
  expiresAt: '2026-10-29T12:00:00Z', contactId, contactRevision: 4, contactPurpose: 'transactional_and_proactive' as const,
};
const contact = { id: contactId, customerId: 'maya', mode: 'customer_linked' as const, status: 'active' as const,
  purpose: 'transactional_and_proactive' as const, revision: 4, botDigest, chatId: '987654321', recipientLabel: 'Your connected private Telegram chat' };
function receipt(status: 'sending' | 'accepted' | 'failed' | 'unknown', newlyReserved?: boolean) {
  return { id: '44444444-4444-4444-8444-444444444444', jobId, offerId, offerVersion: 2, contactId, contactRevision: 4,
    contactPurpose: 'transactional_and_proactive', status, messageId: status === 'accepted' ? '99' : null, providerStatus: status,
    errorCode: status === 'unknown' ? 'TELEGRAM_PROVIDER_UNKNOWN' : null, createdAt: '2026-10-28T12:00:00.000Z', updatedAt: '2026-10-28T12:00:00.000Z',
    ...(newlyReserved === undefined ? {} : { newlyReserved }) };
}
function env(): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'true', TELEGRAM_BOT_TOKEN: token };
}

describe('recovery offer Telegram notification', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('reserves a contact-bound photo and sends only customer-safe storefront text', async () => {
    const reserve = vi.fn(async () => receipt('sending', true));
    const settle = vi.fn(async (_input: Record<string, unknown>) => receipt('accepted'));
    const sendPhoto = vi.fn(async (_config: unknown, _url: string, _caption: string) => ({ messageId: '99' }));
    const beforeEffect = vi.fn(async () => undefined);
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => contact, store: { reserve, settle }, api: { sendPhoto, sendMessage: vi.fn() } });
    await expect(service.send(input, { beforeEffect })).resolves.toEqual({ id: '44444444-4444-4444-8444-444444444444', status: 'accepted' });
    expect(beforeEffect).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ p_job: jobId, p_owner: owner, p_fence: 3, p_offer: offerId, p_offer_version: 2,
      p_contact_id: contactId, p_contact_revision: 4, p_contact_purpose: 'transactional_and_proactive', p_chat_hash: expect.any(String) }));
    expect(sendPhoto).toHaveBeenCalledOnce();
    const caption = sendPhoto.mock.calls[0]![2] as string;
    expect(caption).toContain('Hi Maya');
    expect(caption).toContain('Delayed Trench');
    expect(caption).toContain('Soft Knit Cardigan');
    expect(caption).toContain('10% goodwill offer');
    expect(caption).toContain('private Ambassadors storefront');
    expect(caption).not.toMatch(/delay evidence|review notes|operator_demo|manager_demo|127\.0\.0\.1|tel:/i);
    expect(sendPhoto.mock.calls[0]).toHaveLength(3);
    expect(settle.mock.calls[0]![0]).not.toHaveProperty('p_chat_hash');
    expect(settle.mock.calls[0]![0]).not.toHaveProperty('p_bot_digest');
  });

  it('uploads an original Dew Edit photo as multipart and preserves the recovery receipt', async () => {
    const reserve = vi.fn(async () => receipt('sending', true));
    const settle = vi.fn(async (_input: Record<string, unknown>) => receipt('accepted'));
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ ok: true, result: { message_id: 99, chat: { id: 987654321 } } }));
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => contact, store: { reserve, settle }, fetchImpl });
    expect(await service.send({ ...input, offerProductId: 'dew-lip-clear', offerProductName: 'Everyday Lip Veil' })).toMatchObject({ status: 'accepted' });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('/sendPhoto');
    const body = fetchImpl.mock.calls[0]![1]!.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('photo')).toBeInstanceOf(Blob);
    expect((body.get('photo') as Blob).size).toBeGreaterThan(0);
    expect(body.get('caption')).toContain('Everyday Lip Veil');
    expect(body.get('chat_id')).toBe(contact.chatId);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'accepted', p_message_id: '99' }));
  });

  it('fails closed on a relinked contact before reserving or calling Telegram', async () => {
    const reserve = vi.fn();
    const sendPhoto = vi.fn(async (_config: unknown, _url: string, _caption: string) => ({ messageId: '99' }));
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => ({ ...contact, id: '55555555-5555-4555-8555-555555555555', revision: 5 }),
      store: { reserve, settle: vi.fn() }, api: { sendPhoto, sendMessage: vi.fn() } });
    await expect(service.send(input)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(reserve).not.toHaveBeenCalled();
    expect(sendPhoto).not.toHaveBeenCalled();
  });

  it('does not resend an existing sending/unknown reservation after a worker restart', async () => {
    const reserve = vi.fn(async () => receipt('sending', false));
    const sendPhoto = vi.fn(async (_config: unknown, _url: string, _caption: string) => ({ messageId: '99' }));
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => contact, store: { reserve, settle: vi.fn() }, api: { sendPhoto, sendMessage: vi.fn() } });
    await expect(service.send(input)).resolves.toEqual({ id: '44444444-4444-4444-8444-444444444444', status: 'unknown' });
    expect(sendPhoto).not.toHaveBeenCalled();
  });

  it('persists a provider transport failure as unknown instead of retrying', async () => {
    const reserve = vi.fn(async () => receipt('sending', true));
    const settle = vi.fn(async () => receipt('unknown'));
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => contact, store: { reserve, settle }, api: { sendPhoto: vi.fn(async (_config: unknown, _url: string, _caption: string) => { throw new Error('network'); }), sendMessage: vi.fn() } });
    await expect(service.send(input)).resolves.toEqual({ id: '44444444-4444-4444-8444-444444444444', status: 'unknown' });
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'unknown', p_error_code: 'TELEGRAM_PROVIDER_UNKNOWN' }));
  });

  it('rechecks the pinned contact after reservation and never calls Telegram after a relink', async () => {
    let resolveCount = 0;
    const reserve = vi.fn(async () => receipt('sending', true));
    const settle = vi.fn(async () => receipt('failed'));
    const sendPhoto = vi.fn(async (_config: unknown, _url: string, _caption: string) => ({ messageId: '99' }));
    const service = createRecoveryOfferTelegramService({ env, now: () => now,
      resolveContact: async () => resolveCount++ === 0 ? contact : { ...contact, revision: 5 }, store: { reserve, settle }, api: { sendPhoto, sendMessage: vi.fn() } });
    await expect(service.send(input)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(reserve).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'failed', p_error_code: 'CONTACT_CHANGED' }));
    expect(sendPhoto).not.toHaveBeenCalled();
  });
});
