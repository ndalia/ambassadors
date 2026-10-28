import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTwilioProvider, reduceTwilioStatus, type TwilioStatus } from '../../src/server/notifications/twilio';
import { createTwilioWebhooks } from '../../src/server/notifications/webhooks';

// Deliberately unusable identifiers/placeholder; SDK calls are mocks, never network.
const config = { accountSid: 'AC' + 'a'.repeat(32), messagingServiceSid: 'MG' + 'b'.repeat(32),
  authToken: 'unusable-test-placeholder', callbackOrigin: 'https://demo.example' };
const id = '40000000-0000-4000-8000-000000000001'; const attempt = '40000000-0000-4000-8000-000000000002';
const sid = 'SM' + 'c'.repeat(32); const sender = '+12025550100'; const recipient = '+12025550123';
function fixture() {
  const create = vi.fn(async (): Promise<unknown> => ({ sid, accountSid: config.accountSid, status: 'accepted' }));
  const fetchAccount = vi.fn(async (_sid: string): Promise<unknown> => ({ sid: config.accountSid, ownerAccountSid: config.accountSid, type: 'Full', status: 'active' }));
  const accounts = vi.fn((accountSid: string) => ({ fetch: () => fetchAccount(accountSid) }));
  const sdk = { createClient: vi.fn(() => ({ api: { v2010: { accounts } }, messages: { create } })), validateRequest: vi.fn(() => true) };
  const store = { applyStatus: vi.fn(async (_event: unknown) => {}), suppressContact: vi.fn(async (_input: unknown) => {}) };
  const provider = () => createTwilioProvider({ enabled: true, config, sdk })!;
  const webhooks = () => createTwilioWebhooks({ enabled: true, config, sdk, store, inboundNumbers: [sender] })!;
  const input = { to: recipient, body: 'Northline fictional demo link', notificationId: id, attemptId: attempt, validitySeconds: 60 };
  const fields = { AccountSid: config.accountSid, MessagingServiceSid: config.messagingServiceSid, MessageSid: sid,
    MessageStatus: 'delivered', From: sender, To: recipient, ErrorCode: '' };
  function request(kind: 'status' | 'inbound', values: Record<string, string> = fields, suffix = '') {
    const query = kind === 'status' ? `?notificationId=${id}&attemptId=${attempt}` : '';
    return new Request(`http://127.0.0.1:3008/api/v1/notifications/twilio/${kind}${query}${suffix}`, { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'mock-sdk-signature',
        'x-forwarded-host': 'attacker.example' }, body: new URLSearchParams(values) });
  }
  return { create, fetchAccount, accounts, sdk, store, provider, webhooks, input, fields, request };
}
afterEach(() => vi.unstubAllEnvs());

describe('Twilio SDK binding: mocked provider only', () => {
  it('is inert by default and in production', () => {
    const f = fixture(); expect(createTwilioProvider({ config, sdk: f.sdk })).toBeNull();
    vi.stubEnv('NODE_ENV', 'production'); expect(f.provider()).toBeNull(); expect(f.webhooks()).toBeNull();
    expect(f.sdk.createClient).not.toHaveBeenCalled();
  });
  it('requires the explicit server notification opt-in for a production provider binding', () => {
    const f = fixture(); vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
    expect(f.provider()).not.toBeNull(); expect(f.create).not.toHaveBeenCalled();
    expect(f.fetchAccount).not.toHaveBeenCalled(); expect(f.webhooks()).toBeNull();
  });
  it('maps one SDK send with retries disabled, fixed sender and bound callback', async () => {
    const f = fixture(); await expect(f.provider().send(f.input)).resolves.toEqual({ kind: 'accepted', sid, status: 'accepted' });
    expect(f.sdk.createClient).toHaveBeenCalledWith(config.accountSid, config.authToken, { autoRetry: false, maxRetries: 0, timeout: 10000 });
    expect(f.create).toHaveBeenCalledExactlyOnceWith({ to: recipient, body: f.input.body, messagingServiceSid: config.messagingServiceSid,
      statusCallback: `https://demo.example/api/v1/notifications/twilio/status?notificationId=${id}&attemptId=${attempt}`, validityPeriod: 60 });
  });
  it.each([
    [{ status: 429, code: 20429 }, { kind: 'retry_safe', code: 'TWILIO_20429' }],
    [{ status: 400, code: 21610 }, { kind: 'rejected', code: 'TWILIO_21610', optedOut: true }],
    [{ status: 400, code: 21211 }, { kind: 'rejected', code: 'TWILIO_21211', optedOut: false }],
    [{ status: 500, code: 20500 }, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }],
    [{ status: 408, code: 20408 }, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }],
    [new Error('untrusted provider detail must not escape'), { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }],
  ])('classifies errors without resending or returning raw details', async (error, expected) => {
    const f = fixture(); f.create.mockRejectedValue(error); await expect(f.provider().send(f.input)).resolves.toEqual(expected);
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it.each(['Trial', 'unknown', 'suspended', 'closed', 'foreign', 'lookup fails', 'missing metadata'])('blocks custom-link SMS for %s account capability', async kind => {
    const f = fixture();
    const account: Record<string, unknown> = { sid: config.accountSid, ownerAccountSid: config.accountSid, type: 'Full', status: 'active' };
    if (kind === 'Trial') account.type = 'Trial';
    if (kind === 'unknown') account.type = 'unknown';
    if (kind === 'suspended' || kind === 'closed') account.status = kind;
    if (kind === 'foreign') account.sid = 'AC' + 'f'.repeat(32);
    if (kind === 'missing metadata') delete account.ownerAccountSid;
    f.fetchAccount.mockResolvedValue(account);
    if (kind === 'lookup fails') f.fetchAccount.mockRejectedValue(new Error('untrusted account detail'));
    await expect(f.provider().send(f.input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.create).not.toHaveBeenCalled();
  });
  it('checks the parent account and refuses trial inheritance', async () => {
    const f = fixture(); const parent = 'AC' + 'e'.repeat(32);
    f.fetchAccount.mockImplementation(async queriedSid => ({ sid: queriedSid, ownerAccountSid: parent, type: queriedSid === parent ? 'Trial' : 'Full', status: 'active' }));
    await expect(f.provider().send(f.input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.fetchAccount.mock.calls).toEqual([[config.accountSid], [parent]]); expect(f.create).not.toHaveBeenCalled();
  });
  it('revalidates each send and never reads secret fields from account resources', async () => {
    const f = fixture(); const account = { sid: config.accountSid, ownerAccountSid: config.accountSid, type: 'Full', status: 'active' };
    Object.defineProperty(account, 'authToken', { enumerable: true, get() { throw new Error('Secret field must not be read'); } });
    f.fetchAccount.mockResolvedValueOnce(account).mockResolvedValueOnce({ sid: config.accountSid, ownerAccountSid: config.accountSid, type: 'Trial', status: 'active' });
    const provider = f.provider(); await provider.send(f.input);
    await expect(provider.send(f.input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' }); expect(f.create).toHaveBeenCalledTimes(1);
  });
  it('quarantines an invalid or foreign-account acceptance', async () => {
    const f = fixture(); f.create.mockResolvedValue({ sid, accountSid: 'AC' + 'f'.repeat(32), status: 'accepted' });
    await expect(f.provider().send(f.input)).resolves.toEqual({ kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' });
  });
  it('refuses invalid phone/extra parameters and non-HTTPS callback configuration', async () => {
    const f = fixture(); await expect(f.provider().send({ ...f.input, to: 'not-a-phone' })).rejects.toThrow();
    await expect(f.provider().send({ ...f.input, priceCents: 1 } as any)).rejects.toThrow(); expect(f.create).not.toHaveBeenCalled();
    expect(() => createTwilioProvider({ enabled: true, config: { ...config, callbackOrigin: 'http://evil.example' }, sdk: f.sdk })).toThrow();
  });
});

describe('unregistered webhook contracts (SDK verifier is mocked, not cryptographic proof)', () => {
  it('passes the exact configured public URL and all future form fields to the official validator interface', async () => {
    const f = fixture(); const fields = { ...f.fields, FutureTwilioField: 'preserve for signature verification' };
    expect((await f.webhooks().status(f.request('status', fields))).status).toBe(200);
    expect(f.sdk.validateRequest).toHaveBeenCalledWith(config.authToken, 'mock-sdk-signature',
      `https://demo.example/api/v1/notifications/twilio/status?notificationId=${id}&attemptId=${attempt}`, fields);
    const event = f.store.applyStatus.mock.calls[0][0] as any;
    expect(event).toMatchObject({ notificationId: id, attemptId: attempt, messageSid: sid, status: 'delivered', errorCode: null });
    expect(JSON.stringify(event)).not.toMatch(/From|To|Body|FutureTwilioField|signature|authToken/);
  });
  it('produces a stable dedup fingerprint; durable dedup is the store requirement', async () => {
    const f = fixture(); const h = f.webhooks(); await h.status(f.request('status')); await h.status(f.request('status'));
    expect(f.store.applyStatus.mock.calls[0]).toEqual(f.store.applyStatus.mock.calls[1]);
  });
  it.each(['signature', 'account', 'service', 'missing signature', 'validator throws'])('refuses invalid %s before storage', async kind => {
    const f = fixture(); const values = { ...f.fields }; const req = f.request('status', values);
    if (kind === 'signature') f.sdk.validateRequest.mockReturnValue(false);
    if (kind === 'validator throws') f.sdk.validateRequest.mockImplementation(() => { throw new Error('do not disclose'); });
    if (kind === 'missing signature') req.headers.delete('x-twilio-signature');
    if (kind === 'account') values.AccountSid = 'AC' + 'd'.repeat(32);
    if (kind === 'service') values.MessagingServiceSid = 'MG' + 'd'.repeat(32);
    await expect(f.webhooks().status(kind === 'account' || kind === 'service' ? f.request('status', values) : req)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.store.applyStatus).not.toHaveBeenCalled();
  });
  it('refuses duplicate parameters, oversized bodies and unknown callback status', async () => {
    const f = fixture(); const h = f.webhooks();
    const duplicate = f.request('status'); const text = await duplicate.text();
    await expect(h.status(new Request(duplicate.url, { method: 'POST', headers: duplicate.headers, body: text + '&MessageSid=' + sid }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(h.status(f.request('status', { ...f.fields, Body: 'x'.repeat(17000) }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(h.status(f.request('status', { ...f.fields, MessageStatus: 'purchase_completed' }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.store.applyStatus).not.toHaveBeenCalled();
  });
  it.each(['&notificationId=' + id, '&redirect=https://evil.example'])('refuses forged callback correlation %s', async suffix => {
    const f = fixture(); await expect(f.webhooks().status(f.request('status', f.fields, suffix))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.store.applyStatus).not.toHaveBeenCalled();
  });
  it('does not acknowledge persistence failure as a successful callback', async () => {
    const f = fixture(); f.store.applyStatus.mockRejectedValue(new Error('store unavailable'));
    await expect(f.webhooks().status(f.request('status'))).rejects.toThrow();
  });
  it.each(['STOP', ' stop ', 'UNSUBSCRIBE', 'REVOKE'])('suppresses %s without sending a reply or passing raw text to storage', async keyword => {
    const f = fixture(); const result = await f.webhooks().inbound(f.request('inbound', { ...f.fields, From: recipient, To: sender, Body: keyword }));
    expect(await result.text()).toBe('<Response/>'); expect(f.store.suppressContact).toHaveBeenCalledWith({ orgId: 'northline', accountSid: config.accountSid,
      messagingServiceSid: config.messagingServiceSid, from: recipient, inboundSid: sid }); expect(f.create).not.toHaveBeenCalled();
  });
  it('honors provider Advanced Opt-Out while START/HELP and purchase text grant no application consent', async () => {
    const f = fixture(); const h = f.webhooks(); await h.inbound(f.request('inbound', { ...f.fields, From: recipient, To: sender, Body: 'custom keyword', OptOutType: 'STOP' }));
    for (const Body of ['START', 'HELP', 'buy it now']) await h.inbound(f.request('inbound', { ...f.fields, From: recipient, To: sender, Body }));
    expect(f.store.suppressContact).toHaveBeenCalledTimes(1); expect(f.create).not.toHaveBeenCalled();
  });
  it('refuses inbound messages addressed to an unapproved sender', async () => {
    const f = fixture(); await expect(f.webhooks().inbound(f.request('inbound', { ...f.fields, From: recipient, To: '+12025550199', Body: 'STOP' }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.store.suppressContact).not.toHaveBeenCalled();
  });
});

describe('delivery status is separate from business completion', () => {
  it.each([
    ['accepted', 'sent', 'sent', 'apply'], ['sent', 'queued', 'sent', 'ignore'], ['sent', 'delivered', 'delivered', 'apply'],
    ['delivered', 'sent', 'delivered', 'ignore'], ['delivered', 'delivered', 'delivered', 'ignore'],
    ['delivered', 'failed', 'delivered', 'conflict'], ['failed', 'delivered', 'failed', 'conflict'],
  ])('reduces %s then %s conservatively', (before, after, status, decision) => {
    expect(reduceTwilioStatus(before as TwilioStatus, after as TwilioStatus)).toEqual({ status, decision });
  });
});
