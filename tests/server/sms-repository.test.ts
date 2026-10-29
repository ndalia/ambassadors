import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSmsRepository, createSmsWebhookRepository } from '../../src/server/notifications/repository';
import type { Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { readFileSync } from 'node:fs';
const candidate = readFileSync(new URL('../../supabase/proposed_migrations/sms_notification_outbox.sql', import.meta.url), 'utf8');
const signatures = new Map([...candidate.matchAll(/create function public\.(ambassadors_sms_\w+)\(([^)]*)\)/g)].map(match => [match[1], match[2].split(',').map(part => part.trim().split(/\s/)[0]).sort()]));
const rpcCalls: Array<Array<[string, Record<string, unknown>]>> = [];
const uuid = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { accountSid: 'AC' + 'a'.repeat(32), messagingServiceSid: 'MG' + 'b'.repeat(32) };
const request = new Request('http://127.0.0.1/internal');
const claim = { id: uuid(1), orgId: 'northline' as const, customerId: 'maya', taskId: uuid(2), taskVersion: 1,
 contactId: uuid(3), contactRevision: 1, consentId: uuid(4), expiresAtMs: 90000, revision: 2, attempt: 1, attemptId: uuid(5) };
const receipt = { id: uuid(1), taskId: uuid(2), channel: 'sms', state: 'ready' };
function fixture() {
 const principal: Principal = { actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: 100000 };
 const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>): Promise<unknown> => receipt);
 rpcCalls.push(rpc.mock.calls);
 const resolvePrincipal = vi.fn(async () => ({ ...principal })); const assertSameOrigin = vi.fn();
 const options = { enabled: true, request, now: () => 1000, rpc, resolvePrincipal, assertSameOrigin, deliveryScope: scope };
 return { principal, rpc, resolvePrincipal, assertSameOrigin, options, repo: () => createSmsRepository(options)! };
}
afterEach(() => {
 for (const calls of rpcCalls) for (const [name, args] of calls) expect(Object.keys(args).sort()).toEqual(signatures.get(name));
 rpcCalls.length = 0; vi.unstubAllEnvs();
});
describe('candidate SMS RPC repository mappings, no database execution', () => {
 it('has no constructor I/O/default provider and stays off in production', () => {
  const f = fixture(); expect(createSmsRepository({ ...f.options, enabled: false })).toBeNull();
  vi.stubEnv('NODE_ENV', 'production'); expect(f.repo()).toBeNull(); expect(createSmsWebhookRepository({ enabled: true, rpc: f.rpc, ...scope })).toBeNull();
  expect(f.resolvePrincipal).not.toHaveBeenCalled(); expect(f.rpc).not.toHaveBeenCalled();
 });
 it('scopes and validates enqueue without sending caller-owned role/org fields in the payload', async () => {
  const f = fixture(); const { id: _id, revision: _rev, attempt: _n, attemptId: _attempt, ...intent } = claim;
  await f.repo().outbox.enqueue({ ...intent, idempotencyKey: 'repository-enqueue', fingerprint: 'a'.repeat(64) });
  const { orgId: _org, customerId: _customer, ...payload } = intent;
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_enqueue', { p_org: 'northline', p_actor: 'maya', p_payload: { ...payload, idempotencyKey: 'repository-enqueue', fingerprint: 'a'.repeat(64) } });
  expect(f.assertSameOrigin).toHaveBeenCalledWith(request); expect(f.resolvePrincipal).toHaveBeenCalledWith(request);
 });
 it('maps claim/fenced begin/suppression/settlement with DB time authoritative', async () => {
  const f = fixture(); const r = f.repo(); f.rpc.mockResolvedValueOnce(claim).mockResolvedValueOnce(true).mockResolvedValueOnce({ ...receipt, state: 'suppressed' }).mockResolvedValueOnce({ ...receipt, state: 'unknown' });
  expect(await r.outbox.claim(f.principal, uuid(1), 'repository-claim', 1234)).toEqual(claim);
  expect(await r.outbox.beginSend(claim, 9999)).toBe(true); await r.outbox.suppress(claim, 'CONSENT_OR_TASK_CHANGED');
  await r.outbox.settle(claim, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, null);
  expect(f.rpc.mock.calls).toEqual([
   ['ambassadors_sms_claim', { p_org: 'northline', p_actor: 'maya', p_id: uuid(1), p_key: 'repository-claim' }],
   ['ambassadors_sms_begin_send', { p_org: 'northline', p_actor: 'maya', p_id: uuid(1), p_revision: 2, p_attempt: uuid(5) }],
   ['ambassadors_sms_suppress', { p_org: 'northline', p_actor: 'maya', p_id: uuid(1), p_revision: 2, p_attempt: uuid(5) }],
   ['ambassadors_sms_settle', { p_org: 'northline', p_actor: 'maya', p_id: uuid(1), p_revision: 2, p_attempt: uuid(5), p_result: { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, p_requested_at: null }],
  ]);
 });
 it('passes only a bounded requested retry time; the SQL clamps it against its clock/TTL', async () => {
  const f = fixture(); await f.repo().outbox.settle(claim, { kind: 'retry_safe', code: 'TWILIO_20429' }, 2000);
  expect(f.rpc.mock.calls[0][1]).toMatchObject({ p_requested_at: new Date(2000).toISOString() });
  await expect(f.repo().outbox.settle(claim, { kind: 'retry_safe', code: 'TWILIO_20429' }, Infinity)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
 });
 it('loads only current customer contact bound to the configured Twilio account/service', async () => {
  const f = fixture(); f.rpc.mockResolvedValue({ id: uuid(3), orgId: 'northline', customerId: 'maya', revision: 1, phone: '+12025550123', verified: true,
   consentId: uuid(4), purpose: 'demo_notification', expiresAtMs: 90000, revoked: false, optedOut: false });
  expect((await f.repo().loadSmsContact(f.principal))?.phone).toBe('+12025550123');
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_load_contact', { p_org: 'northline', p_actor: 'maya', p_account: scope.accountSid, p_service: scope.messagingServiceSid });
  expect(f.assertSameOrigin).not.toHaveBeenCalled(); f.rpc.mockResolvedValue(null); expect(await f.repo().loadSmsContact(f.principal)).toBeNull();
 });
 it('separates manager attestation from customer confirmation and preserves exact RPC mappings', async () => {
  const f = fixture(); const input = { customerId: 'maya', phone: '+12025550123', ...scope, evidenceId: uuid(8), verifiedUntilMs: 90000, idempotencyKey: 'repository-contact' };
  await expect(f.repo().registerVerifiedContact(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(f.rpc).not.toHaveBeenCalled();
  Object.assign(f.principal, { role: 'manager', actorId: 'manager_demo', customerId: undefined });
  f.rpc.mockResolvedValue({ id: uuid(3), customerId: 'maya', verifiedUntil: new Date(90000).toISOString() });
  await f.repo().registerVerifiedContact(input);
  expect(f.rpc).toHaveBeenCalledWith('ambassadors_sms_register_contact', { p_org: 'northline', p_actor: 'manager_demo', p_customer: 'maya', p_phone: '+12025550123', p_account: scope.accountSid, p_service: scope.messagingServiceSid, p_evidence: uuid(8), p_verified_until: new Date(90000).toISOString(), p_key: 'repository-contact' });
  await expect(f.repo().grantConsent({ contactId: uuid(3), expiresInSeconds: 600, idempotencyKey: 'repository-consent' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
 });
 it('maps explicit grant/revoke and owner-only receipt lookup', async () => {
  const f = fixture(); const r = f.repo(); f.rpc.mockResolvedValueOnce({ id: uuid(4), contactId: uuid(3), purpose: 'demo_notification', expiresAtMs: 90000 })
   .mockResolvedValueOnce({ id: uuid(4), revoked: true }).mockResolvedValueOnce(receipt);
  await r.grantConsent({ contactId: uuid(3), expiresInSeconds: 600, idempotencyKey: 'repository-consent' });
  await r.revokeConsent({ consentId: uuid(4), idempotencyKey: 'repository-revoke' }); await r.getReceipt(uuid(1));
  expect(f.rpc.mock.calls).toEqual([
   ['ambassadors_sms_grant_consent', { p_org: 'northline', p_actor: 'maya', p_contact: uuid(3), p_seconds: 600, p_key: 'repository-consent' }],
   ['ambassadors_sms_revoke_consent', { p_org: 'northline', p_actor: 'maya', p_consent: uuid(4), p_key: 'repository-revoke' }],
   ['ambassadors_sms_get_receipt', { p_org: 'northline', p_actor: 'maya', p_id: uuid(1) }],
  ]);
 });
 it('bounds manual retention by role, key and limit without creating a scheduler', async () => {
  const f = fixture(); Object.assign(f.principal, { role: 'manager', actorId: 'manager_demo', customerId: undefined });
  f.rpc.mockResolvedValue({ contactsScrubbed: 1, callbacksPurged: 2, providerIdsScrubbed: 3 });
  await f.repo().scrubExpired({ limit: 50, idempotencyKey: 'repository-retention' });
  expect(f.rpc).toHaveBeenCalledWith('ambassadors_sms_scrub_expired', { p_org: 'northline', p_actor: 'manager_demo', p_key: 'repository-retention', p_limit: 50 });
  await expect(f.repo().scrubExpired({ limit: 101, idempotencyKey: 'repository-retention' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
 });
 it.each(['tenant', 'actor', 'staff', 'expiry', 'origin'])('rejects %s mismatch before RPC', async kind => {
  const f = fixture(); if (kind === 'tenant') (f.principal as any).orgId = 'foreign'; if (kind === 'actor') f.principal.actorId = 'jordan';
  if (kind === 'staff') f.principal.role = 'operator'; if (kind === 'expiry') f.principal.expiresAt = 1000;
  if (kind === 'origin') f.assertSameOrigin.mockImplementation(() => { throw new AppError('UNAUTHORIZED', 'Origin denied.'); });
  await expect(f.repo().outbox.beginSend(claim, 1000)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(f.rpc).not.toHaveBeenCalled();
 });
 it('rejects foreign or malformed claims/results and sanitizes unknown DB errors', async () => {
  const f = fixture(); await expect(f.repo().outbox.beginSend({ ...claim, customerId: 'jordan' }, 1000)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(f.repo().outbox.beginSend({ ...claim, revision: NaN }, 1000)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  f.rpc.mockRejectedValue(new Error('sensitive provider/SQL detail')); await expect(f.repo().getReceipt(uuid(1))).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'The SMS database action could not be completed.' });
 });
 it('checks returned receipt ownership and returns canonical claim/replay conflicts', async () => {
  const f = fixture(); f.rpc.mockResolvedValue({ ...receipt, id: uuid(99) }); await expect(f.repo().getReceipt(uuid(1))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  f.rpc.mockRejectedValue(new AppError('CONFLICT', 'Canonical conflict.')); await expect(f.repo().outbox.claim(f.principal, uuid(1), 'repository-replay', 1000)).rejects.toMatchObject({ code: 'CONFLICT' });
 });
});

describe('signature-verified provider store mappings: contract tests only', () => {
 it('recomputes dedup in SQL and binds callback scope rather than trusting the caller digest', async () => {
  const f = fixture(); const store = createSmsWebhookRepository({ enabled: true, rpc: f.rpc, ...scope })!;
  await store.applyStatus({ orgId: 'northline', notificationId: uuid(1), attemptId: uuid(5), accountSid: scope.accountSid, messageSid: 'SM'+'c'.repeat(32), status: 'delivered', errorCode: null, fingerprint: 'a'.repeat(64) });
  expect(f.rpc).toHaveBeenCalledWith('ambassadors_sms_apply_status', { p_org: 'northline', p_id: uuid(1), p_attempt: uuid(5), p_account: scope.accountSid, p_service: scope.messagingServiceSid, p_sid: 'SM'+'c'.repeat(32), p_status: 'delivered', p_error: null });
  expect(f.rpc.mock.calls[0][1]).not.toHaveProperty('fingerprint');
  await store.suppressContact({ orgId: 'northline', ...scope, from: '+12025550123', inboundSid: 'SM'+'d'.repeat(32) });
  expect(f.rpc).toHaveBeenCalledWith('ambassadors_sms_opt_out', { p_org: 'northline', p_account: scope.accountSid, p_service: scope.messagingServiceSid, p_phone: '+12025550123', p_inbound_sid: 'SM'+'d'.repeat(32) });
 });
 it('refuses wrong account/service before touching storage', async () => {
  const f = fixture(); const store = createSmsWebhookRepository({ enabled: true, rpc: f.rpc, ...scope })!;
  await expect(store.suppressContact({ orgId: 'northline', ...scope, messagingServiceSid: 'MG'+'f'.repeat(32), from: '+12025550123', inboundSid: 'SM'+'d'.repeat(32) })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(f.rpc).not.toHaveBeenCalled();
 });
});
