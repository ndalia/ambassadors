import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createShipmentDelayTelegramService, type ShipmentDelayNotificationInput } from '../../src/server/notifications/shipment-delay-telegram';
import { AppError } from '../../src/server/errors';
import type { ResolvedTelegramContact } from '../../src/server/notifications/telegram-contacts';

const input: ShipmentDelayNotificationInput = { jobId: '11111111-1111-4111-8111-111111111111', owner: '22222222-2222-4222-8222-222222222222',
  fence: 7, caseId: '33333333-3333-4333-8333-333333333333', reportVersion: 1, customerId: 'maya', customerFirstName: 'Maya',
  originalProductName: 'Original Trench', contactId: '44444444-4444-4444-8444-444444444444', contactRevision: 3, contactPurpose: 'transactional' };
const token = '123456789:' + 'A'.repeat(40);
const botDigest = createHash('sha256').update(token).digest('hex');
const accepted = () => Response.json({ ok: true, result: { message_id: 42, chat: { id: 987654321 } } });
function fixture() {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
    AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'true', TELEGRAM_BOT_TOKEN: token };
  const contact: Pick<ResolvedTelegramContact, 'id' | 'revision' | 'purpose' | 'botDigest' | 'chatId'> = {
    id: input.contactId, revision: 3, purpose: 'transactional', botDigest, chatId: '987654321' };
  const resolve = vi.fn(async (): Promise<typeof contact | null> => ({ ...contact }));
  const fetch = vi.fn(async () => accepted());
  let row = { id: '55555555-5555-4555-8555-555555555555', jobId: input.jobId, caseId: input.caseId, reportVersion: 1,
    contactId: input.contactId, contactRevision: 3, contactPurpose: 'transactional', status: 'sending',
    messageId: null as string | null, providerStatus: null as string | null, errorCode: null as string | null,
    createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z', newlyReserved: true };
  const store = { reserve: vi.fn(async (_args: Record<string, unknown>) => ({ ...row })),
    settle: vi.fn(async (args: Record<string, unknown>) => {
      row = { ...row, status: String(args.p_status), messageId: args.p_message_id as string | null,
        providerStatus: String(args.p_status), errorCode: args.p_error_code as string | null, newlyReserved: false };
      return { ...row };
    }) };
  const service = createShipmentDelayTelegramService({ env: () => env, resolveContact: resolve, store, fetchImpl: fetch });
  return { env, contact, resolve, fetch, store, service, setRow(value: Partial<typeof row>) { row = { ...row, ...value }; } };
}

describe('transactional shipment-delay Telegram service', () => {
  it('sends only deterministic plain text about the original delayed item, with no promotional payload', async () => {
    const f = fixture();
    expect(await f.service.send(input)).toEqual({ id: '55555555-5555-4555-8555-555555555555', status: 'accepted' });
    expect(f.resolve).toHaveBeenCalledWith('maya', 'transactional', { contactId: input.contactId, revision: 3 });
    const [url, options] = f.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url.endsWith('/sendMessage')).toBe(true);
    const body = JSON.parse(options.body as string);
    expect(body).toEqual({ chat_id: '987654321', text: 'Hi Maya — your Original Trench shipment has been reported as delayed. We’re sorry for the delay.' });
    expect(body.text).not.toMatch(/offer|discount|\$|ETA|recommend|purchase|storefront|review|click/i);
    expect(f.store.reserve).toHaveBeenCalledWith(expect.objectContaining({ p_job: input.jobId, p_owner: input.owner, p_fence: 7,
      p_case: input.caseId, p_report_version: 1, p_key: `job-${input.jobId}-shipment-delay`, p_contact_purpose: 'transactional',
      p_chat_hash: createHash('sha256').update('987654321').digest('hex'), p_bot_digest: botDigest }));
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ ...f.store.reserve.mock.calls[0][0],
      p_status: 'accepted', p_message_id: '42', p_error_code: null }));
  });

  it('accepts the original proactive contact purpose using transactional intent', async () => {
    const f = fixture();
    f.resolve.mockResolvedValue({ ...f.contact, purpose: 'transactional_and_proactive' });
    f.setRow({ contactPurpose: 'transactional_and_proactive' });
    expect((await f.service.send({ ...input, contactPurpose: 'transactional_and_proactive' })).status).toBe('accepted');
    expect(f.resolve).toHaveBeenCalledWith('maya', 'transactional', expect.anything());
  });

  it.each(['none or consent withdrawn', 'relinked', 'purpose changed', 'bot changed', 'invalid chat'])('blocks before reservation when the source contact is %s', async kind => {
    const f = fixture();
    if (kind === 'none or consent withdrawn') f.resolve.mockResolvedValue(null);
    if (kind === 'relinked') f.resolve.mockResolvedValue({ ...f.contact, revision: 4 });
    if (kind === 'purpose changed') f.resolve.mockResolvedValue({ ...f.contact, purpose: 'transactional_and_proactive' });
    if (kind === 'bot changed') f.resolve.mockResolvedValue({ ...f.contact, botDigest: 'b'.repeat(64) });
    if (kind === 'invalid chat') f.resolve.mockResolvedValue({ ...f.contact, chatId: '-123' });
    await expect(f.service.send(input)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(f.store.reserve).not.toHaveBeenCalled(); expect(f.fetch).not.toHaveBeenCalled();
  });

  it.each(['none or consent withdrawn', 'relinked', 'purpose changed', 'chat changed'])('rechecks %s after reservation without retargeting', async kind => {
    const f = fixture();
    await expect(f.service.send(input, { beforeEffect: async () => {
      if (kind === 'none or consent withdrawn') f.resolve.mockResolvedValue(null);
      if (kind === 'relinked') f.resolve.mockResolvedValue({ ...f.contact, revision: 4 });
      if (kind === 'purpose changed') f.resolve.mockResolvedValue({ ...f.contact, purpose: 'transactional_and_proactive' });
      if (kind === 'chat changed') f.resolve.mockResolvedValue({ ...f.contact, chatId: '111' });
    } })).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'failed', p_error_code: 'CONTACT_CHANGED', p_chat_hash: createHash('sha256').update('987654321').digest('hex') }));
  });

  it.each(['AMBASSADORS_AUTH_MODE', 'AMBASSADORS_LOCAL_DEMO', 'AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'TELEGRAM_BOT_TOKEN'])('checks %s before reservation and again before the provider', async flag => {
    const first = fixture(); first.env[flag] = '';
    await expect(first.service.send(input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(first.store.reserve).not.toHaveBeenCalled(); expect(first.fetch).not.toHaveBeenCalled();
    const final = fixture();
    await expect(final.service.send(input, { beforeEffect: async () => { final.env[flag] = ''; } })).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(final.store.reserve).toHaveBeenCalledOnce(); expect(final.fetch).not.toHaveBeenCalled();
    expect(final.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'failed', p_error_code: 'DELIVERY_NOT_STARTED' }));
  });

  it('blocks a valid bot-token rotation during the final guard', async () => {
    const f = fixture();
    await expect(f.service.send(input, { beforeEffect: async () => { f.env.TELEGRAM_BOT_TOKEN = '999999999:' + 'B'.repeat(40); } }))
      .rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it('closes a reservation without sending when the final lease/policy guard refuses work', async () => {
    const f = fixture();
    await expect(f.service.send(input, { beforeEffect: async () => { throw new AppError('CONFLICT', 'Lease lost.'); } }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.fetch).not.toHaveBeenCalled(); expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'failed' }));
  });

  it.each(['accepted', 'failed', 'unknown', 'sending'])('never resends an existing %s reservation', async status => {
    const f = fixture(); f.setRow({ status, newlyReserved: false, ...(status === 'accepted' ? { messageId: '42' } : {}) });
    expect((await f.service.send(input)).status).toBe(status === 'sending' ? 'unknown' : status);
    expect(f.fetch).not.toHaveBeenCalled(); expect(f.store.settle).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'failed', 'unknown'])('never sends a terminal %s receipt even if its new-reservation marker is inconsistent', async status => {
    const f = fixture(); f.setRow({ status, newlyReserved: true, ...(status === 'accepted' ? { messageId: '42' } : {}) });
    expect((await f.service.send(input)).status).toBe(status); expect(f.fetch).not.toHaveBeenCalled();
  });

  it.each([400, 403, 429])('persists a definitive provider refusal %s', async code => {
    const f = fixture(); f.fetch.mockResolvedValue(Response.json({ ok: false, error_code: code }, { status: code }));
    expect((await f.service.send(input)).status).toBe('failed');
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'failed', p_error_code: 'TELEGRAM_PROVIDER_REJECTED' }));
  });

  it.each(['timeout', 'bad JSON', 'server error', 'wrong chat', 'missing message'])('persists an ambiguous %s without automatic resend', async kind => {
    const f = fixture();
    if (kind === 'timeout') f.fetch.mockRejectedValue(new Error('Network timeout.'));
    if (kind === 'bad JSON') f.fetch.mockResolvedValue(new Response('unparseable'));
    if (kind === 'server error') f.fetch.mockResolvedValue(Response.json({ ok: false }, { status: 500 }));
    if (kind === 'wrong chat') f.fetch.mockResolvedValue(Response.json({ ok: true, result: { message_id: 42, chat: { id: 111 } } }));
    if (kind === 'missing message') f.fetch.mockResolvedValue(Response.json({ ok: true, result: {} }));
    expect((await f.service.send(input)).status).toBe('unknown');
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_status: 'unknown', p_error_code: 'TELEGRAM_PROVIDER_UNKNOWN' }));
    expect((await f.service.send(input)).status).toBe('unknown'); expect(f.fetch).toHaveBeenCalledOnce();
  });

  it.each(['lease loss', 'cancellation'])('settles late accepted evidence after %s without another authorization', async _kind => {
    const f = fixture(); const started = Promise.withResolvers<void>(); const response = Promise.withResolvers<Response>();
    const guard = vi.fn(async () => undefined);
    f.fetch.mockImplementation(async () => { started.resolve(); return response.promise; });
    const pending = f.service.send(input, { beforeEffect: guard });
    await started.promise;
    guard.mockRejectedValue(new AppError('CONFLICT', 'The original wrapper is no longer runnable.'));
    response.resolve(accepted());
    expect((await pending).status).toBe('accepted'); expect(guard).toHaveBeenCalledOnce();
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ p_owner: input.owner, p_fence: 7, p_status: 'accepted', p_message_id: '42' }));
  });

  it('does not resend after a lost accepted-settlement response', async () => {
    const f = fixture(); const settle = f.store.settle.getMockImplementation()!;
    f.store.settle.mockImplementationOnce(async args => { await settle(args); throw new Error('Settlement response lost.'); });
    await expect(f.service.send(input)).rejects.toThrow('Settlement response lost.');
    expect((await f.service.send(input)).status).toBe('accepted'); expect(f.fetch).toHaveBeenCalledOnce();
  });

  it.each(['jobId', 'caseId', 'reportVersion', 'contactId', 'contactRevision', 'contactPurpose', 'accepted without message'])('rejects an invalid private receipt binding: %s', async field => {
    const f = fixture();
    const original = f.store.reserve.getMockImplementation()!;
    f.store.reserve.mockImplementation(async args => ({ ...await original(args),
      ...(field === 'jobId' || field === 'caseId' || field === 'contactId' ? { [field]: '66666666-6666-4666-8666-666666666666' }
        : field === 'reportVersion' ? { reportVersion: 2 } : field === 'contactRevision' ? { contactRevision: 4 }
        : field === 'contactPurpose' ? { contactPurpose: 'transactional_and_proactive' } : { status: 'accepted' }) }));
    await expect(f.service.send(input)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' }); expect(f.fetch).not.toHaveBeenCalled();
  });

  it('rejects private evidence or offer fields instead of including them in the deterministic notice', async () => {
    const f = fixture();
    await expect(f.service.send({ ...input, operatorEvidence: 'Private case notes.', offerProductName: 'Alternative', priceCents: 100 } as ShipmentDelayNotificationInput)).rejects.toBeDefined();
    expect(f.store.reserve).not.toHaveBeenCalled(); expect(f.fetch).not.toHaveBeenCalled();
  });
});
