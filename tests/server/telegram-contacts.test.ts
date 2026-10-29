import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), customer: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer }));
import { issuePortalSession } from '../../src/server/portal';
import { issueSession } from '../../src/server/auth';
import { GET } from '../../src/app/api/portal/telegram/route';
import { POST as issue } from '../../src/app/api/portal/telegram/links/route';
import { POST as confirm } from '../../src/app/api/portal/telegram/links/[id]/confirm/route';
import { POST as revoke } from '../../src/app/api/portal/telegram/contacts/[id]/revoke/route';
import { POST as changePurpose } from '../../src/app/api/portal/telegram/contacts/[id]/purpose/route';
import { TELEGRAM_BROWSER_COOKIE, resolveTelegramContact, verifyTelegramLinkProof } from '../../src/server/notifications/telegram-contacts';
import { AppError } from '../../src/server/errors';
const id = '11111111-1111-4111-8111-111111111111';
const origin = 'http://127.0.0.1:3000';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const opaque = 'b'.repeat(43);
let cookie: string;
const context = { params: Promise.resolve({ id }) };
function request(path = '', payload?: unknown, cookies = cookie) {
  return new Request(`${origin}/api/portal/telegram${path}`, { method: payload ? 'POST' : 'GET', headers: { origin, cookie: cookies,
    ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'telegram-contact-unit-session-secret-at-least-32-chars');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit-test-not-a-real-bot-token'); vi.stubEnv('TELEGRAM_BOT_USERNAME', 'test_ambassadors_bot');
  m.customer.mockImplementation(async (customer: string) => ({ id: customer, consented: true }));
  cookie = (await issuePortalSession('maya')).cookie.split(';')[0]!;
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_issue') ? { id, customerId: 'maya', state: 'waiting_for_telegram', expiresAt: '2026-10-28T00:10:00Z' }
    : name.endsWith('_proof') ? { verified: true } : { customerId: 'maya', contact: null });
});
afterEach(() => vi.unstubAllEnvs());
describe('customer-owned Telegram connection boundary', () => {
  it('issues a one-time deep link and dedicated strict browser cookie, storing only digests', async () => {
    const response = await issue(request('/links', { customerId: 'maya', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'telegram-issue-001' }));
    expect(response.status).toBe(200);
    const data = (await response.json()).data;
    const challenge = new URL(data.deepLink).searchParams.get('start')!;
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const setCookie = response.headers.get('set-cookie')!;
    expect(setCookie).toContain(`${TELEGRAM_BROWSER_COOKIE}=`); expect(setCookie).toContain('HttpOnly; SameSite=Strict');
    expect(setCookie).toContain('Path=/api/portal/telegram');
    const rpcArgs = m.rpc.mock.calls[0]![1];
    expect(rpcArgs.p_challenge_hash).toBe(digest(challenge));
    expect(JSON.stringify(rpcArgs)).not.toContain(challenge);
    expect(rpcArgs.p_browser_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rpcArgs.p_bot_digest).toBe(digest('unit-test-not-a-real-bot-token'));
  });
  it('retains browser binding across portal session rotation without returning cookie/challenge data', async () => {
    const bound = `${cookie}; ${TELEGRAM_BROWSER_COOKIE}=${opaque}`;
    const response = await GET(request('?customerId=maya', undefined, bound));
    expect(response.status).toBe(200); expect(response.headers.get('set-cookie')).toBeNull();
    const rotated = (await issuePortalSession('maya')).cookie.split(';')[0]!;
    await GET(request('?customerId=maya', undefined, `${rotated}; ${TELEGRAM_BROWSER_COOKIE}=${opaque}`));
    expect(m.rpc.mock.calls.map(call => call[1].p_browser_hash)).toEqual([digest(opaque), digest(opaque)]);
    expect(JSON.stringify(await response.json())).not.toContain(opaque);
  });
  it('refuses cross-tab customer mismatch and ambiguous query params before database mutations', async () => {
    expect((await GET(request('?customerId=jordan'))).status).toBe(403);
    expect((await GET(request('?customerId=maya&customerId=maya'))).status).toBe(400);
    expect((await issue(request('/links', { customerId: 'jordan', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'telegram-cross-customer' }))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects staff cookies and cross-origin mutations before issuing challenges', async () => {
    const staff = issueSession('operator_demo').cookie.split(';')[0]!;
    expect((await GET(request('?customerId=maya', undefined, staff))).status).toBe(403);
    const foreign = new Request(`${origin}/api/portal/telegram/links`, { method: 'POST', headers: { origin: 'https://evil.invalid', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'maya', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'telegram-issue-001' }) });
    expect((await issue(foreign)).status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('does not return another deep link on issuance replay', async () => {
    m.rpc.mockRejectedValue(new AppError('CONFLICT', 'This credential was already issued.', { reason: 'CREDENTIAL_ALREADY_ISSUED', receipt: { id } }));
    const response = await issue(request('/links', { customerId: 'maya', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'telegram-issue-replay' }));
    expect(response.status).toBe(409); expect(JSON.stringify(await response.json())).not.toContain('deepLink'); expect(response.headers.get('set-cookie')).toBeNull();
  });
  it('requires the originating browser for confirm and forwards explicit CAS/idempotency', async () => {
    const input = { customerId: 'maya', expectedContactRevision: 3, idempotencyKey: 'telegram-confirm-001' };
    expect((await confirm(request(`/links/${id}/confirm`, input), context)).status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
    expect((await confirm(request(`/links/${id}/confirm`, input, `${cookie}; ${TELEGRAM_BROWSER_COOKIE}=${opaque}`), context)).status).toBe(200);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_telegram_link_confirm', expect.objectContaining({ p_actor: 'maya', p_browser_hash: digest(opaque), p_expected_revision: 3, p_key: input.idempotencyKey }));
  });
  it('requires displayed identity for revocation and purpose transitions', async () => {
    const payload = { customerId: 'maya', expectedRevision: 4, idempotencyKey: 'telegram-revoke-001' };
    expect((await revoke(request(`/contacts/${id}/revoke`, { ...payload, customerId: 'jordan' }), context)).status).toBe(403);
    await revoke(request(`/contacts/${id}/revoke`, payload), context);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_telegram_contact_change', expect.objectContaining({ p_action: 'revoke', p_expected_revision: 4, p_purpose: null }));
    await changePurpose(request(`/contacts/${id}/purpose`, { ...payload, purpose: 'transactional' }), context);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_telegram_contact_change', expect.objectContaining({ p_action: 'purpose', p_purpose: 'transactional' }));
  });
  it('accepts only opaque matching private proof and never forwards the raw challenge to SQL', async () => {
    const proof = { botDigest: 'a'.repeat(64), challenge: 'c'.repeat(43), chatId: '12345', senderId: '12345', isPrivate: true };
    for (const invalid of [{ ...proof, isPrivate: false }, { ...proof, senderId: '54321' }, { ...proof, challenge: 'short' }]) expect(await verifyTelegramLinkProof(invalid)).toEqual({ verified: false });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(await verifyTelegramLinkProof(proof)).toEqual({ verified: true });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_link_proof', expect.objectContaining({ p_challenge_hash: digest(proof.challenge) }));
    expect(JSON.stringify(m.rpc.mock.calls)).not.toContain(proof.challenge);
  });
  it('resolves internal destinations only by current bot and explicit contact revision, with no fallback', async () => {
    m.rpc.mockResolvedValue(null);
    expect(await resolveTelegramContact('maya', 'proactive', { contactId: id, revision: 5 })).toBeNull();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_contact_resolve', expect.objectContaining({ p_contact_id: id, p_revision: 5, p_purpose: 'proactive' }));
  });
});
describe.skipIf(process.env.AMBASSADORS_TELEGRAM_CONTACT_SQL_TESTS !== 'true')('Telegram contact SQL invariants', () => {
  it('verifies CAS, first proof, unique owner, redaction, replay, expiration, preference and revoke semantics', () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('PG')) delete env[name];
    Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
    const output = execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { env, input: readFileSync(new URL('./telegram-contacts-regression.sql', import.meta.url), 'utf8'), encoding: 'utf8', timeout: 15000 });
    expect(output).toContain('Telegram contact SQL regression passed');
  });
});
