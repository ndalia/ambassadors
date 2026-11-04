import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), principal: vi.fn() }));

vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: mocks.rpc }));
vi.mock('../../src/server/auth', async original => ({ ...await original<typeof import('../../src/server/auth')>(), resolvePrincipal: mocks.principal }));

import { GET as getPreferences } from '../../src/app/api/v1/customer-agent/sms/preferences/route';
import { POST as grantConsent } from '../../src/app/api/v1/customer-agent/sms/consents/route';
import { POST as revokeConsent } from '../../src/app/api/v1/customer-agent/sms/consents/[id]/revoke/route';
import { GET as getReceipt } from '../../src/app/api/v1/customer-agent/sms/receipts/[id]/route';

const contactId = '70000000-0000-4000-8000-000000000001';
const consentId = '70000000-0000-4000-8000-000000000002';
const notificationId = '70000000-0000-4000-8000-000000000003';
const taskId = '70000000-0000-4000-8000-000000000004';
const customer = { actorId: 'maya', role: 'customer' as const, customerId: 'maya', orgId: 'northline' as const, expiresAt: Date.now() + 60_000 };
const staff = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60_000 };
const receipt = { id: notificationId, taskId, channel: 'sms' as const, state: 'ready' as const };
const preferences = {
  asOf: '2026-11-04T16:00:00.000Z',
  canGrant: true,
  contact: { id: contactId, maskedPhone: '••••0123', verifiedUntil: '2026-11-04T17:00:00.000Z', optedOut: false },
  consent: { id: consentId, contactId, expiresAt: '2026-11-04T16:30:00.000Z', revoked: false, used: false },
  latestReceipt: receipt,
};

function request(path: string, init: RequestInit = {}) {
  return new Request(`http://127.0.0.1:3000${path}`, { ...init, headers: { origin: 'http://127.0.0.1:3000', ...(init.headers ?? {}) } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
  vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC' + 'a'.repeat(32));
  vi.stubEnv('TWILIO_AUTH_TOKEN', 'server-only-auth-token');
  vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', 'MG' + 'b'.repeat(32));
  vi.stubEnv('AMBASSADORS_SMS_CALLBACK_ORIGIN', 'https://app.example.com');
  vi.stubEnv('AMBASSADORS_SMS_INBOUND_NUMBERS', '+12025550100');
  mocks.principal.mockResolvedValue(customer);
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'ambassadors_sms_preferences') return structuredClone(preferences);
    if (name === 'ambassadors_sms_preferences_scoped') return structuredClone(preferences);
    if (name === 'ambassadors_sms_grant_consent') return { id: consentId, contactId, purpose: 'demo_notification', expiresAtMs: Date.parse('2026-11-04T16:30:00.000Z') };
    if (name === 'ambassadors_sms_revoke_consent') return { id: consentId, revoked: true };
    if (name === 'ambassadors_sms_get_receipt') return structuredClone(receipt);
    throw new Error(`Unexpected RPC ${name}`);
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('customer SMS preference and consent routes', () => {
  it('returns masked status, current consent and one redacted receipt without provider access', async () => {
    const response = await getPreferences(request('/api/v1/customer-agent/sms/preferences', { headers: {} }));
    expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data).toEqual({ ...preferences, configuration: 'server_configured' });
    expect(JSON.stringify(data)).not.toContain('+12025550123');
    expect(JSON.stringify(data)).not.toMatch(/provider|sid|body/i);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_preferences_scoped', {
      p_org: 'northline', p_actor: 'maya', p_account: 'AC' + 'a'.repeat(32), p_service: 'MG' + 'b'.repeat(32),
    });
  });

  it('keeps GET available with an explicit disabled configuration and no provider call', async () => {
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'false');
    const response = await getPreferences(request('/api/v1/customer-agent/sms/preferences', { headers: {} }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ configuration: 'disabled', canGrant: false });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_preferences', { p_org: 'northline', p_actor: 'maya' });
  });

  it('keeps GET available with incomplete configuration and no provider call', async () => {
    vi.stubEnv('TWILIO_AUTH_TOKEN', '');
    const response = await getPreferences(request('/api/v1/customer-agent/sms/preferences', { headers: {} }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ configuration: 'configuration_incomplete', canGrant: false });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_preferences', { p_org: 'northline', p_actor: 'maya' });
  });

  it('grants one bounded demo notification consent with a reviewed contact fence', async () => {
    const response = await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-001' }),
    }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: consentId, contactId, purpose: 'demo_notification', expiresAtMs: Date.parse('2026-11-04T16:30:00.000Z') });
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'ambassadors_sms_preferences_scoped', {
      p_org: 'northline', p_actor: 'maya', p_account: 'AC' + 'a'.repeat(32), p_service: 'MG' + 'b'.repeat(32),
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'ambassadors_sms_grant_consent', {
      p_org: 'northline', p_actor: 'maya', p_contact: contactId, p_seconds: 600, p_key: 'sms-grant-001',
    });
  });

  it('rejects disabled or malformed grant requests before the consent RPC', async () => {
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'false');
    expect((await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-002' }),
    }))).status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalled();
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
    expect((await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contactId, expiresInSeconds: 59, idempotencyKey: 'short' }),
    }))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('requires a current customer and same-origin mutation for grant/revoke', async () => {
    mocks.principal.mockResolvedValueOnce(staff);
    expect((await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-003' }),
    }))).status).toBe(403);
    const crossOrigin = new Request('http://127.0.0.1:3000/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://attacker.example' },
      body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-004' }),
    });
    expect((await grantConsent(crossOrigin)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('revokes by path identity and returns the existing idempotent receipt', async () => {
    const response = await revokeConsent(request(`/api/v1/customer-agent/sms/consents/${consentId}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'sms-revoke-001' }),
    }), { params: Promise.resolve({ id: consentId }) });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: consentId, revoked: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_revoke_consent', {
      p_org: 'northline', p_actor: 'maya', p_consent: consentId, p_key: 'sms-revoke-001',
    });
  });

  it('keeps revocation available when the provider configuration is disabled', async () => {
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'false');
    const response = await revokeConsent(request(`/api/v1/customer-agent/sms/consents/${consentId}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'sms-revoke-002' }),
    }), { params: Promise.resolve({ id: consentId }) });
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_revoke_consent', {
      p_org: 'northline', p_actor: 'maya', p_consent: consentId, p_key: 'sms-revoke-002',
    });
  });

  it('keeps revocation available when the provider configuration is incomplete', async () => {
    vi.stubEnv('TWILIO_AUTH_TOKEN', '');
    const response = await revokeConsent(request(`/api/v1/customer-agent/sms/consents/${consentId}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'sms-revoke-003' }),
    }), { params: Promise.resolve({ id: consentId }) });
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_revoke_consent', {
      p_org: 'northline', p_actor: 'maya', p_consent: consentId, p_key: 'sms-revoke-003',
    });
  });

  it('does not grant when the reviewed contact belongs to another configured provider scope', async () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC' + 'c'.repeat(32));
    vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', 'MG' + 'd'.repeat(32));
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'ambassadors_sms_preferences_scoped') return { ...structuredClone(preferences), canGrant: false };
      throw new Error(`Unexpected RPC ${name}`);
    });
    const response = await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-scope-001' }),
    }));
    expect(response.status).toBe(403);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_preferences_scoped', {
      p_org: 'northline', p_actor: 'maya', p_account: 'AC' + 'c'.repeat(32), p_service: 'MG' + 'd'.repeat(32),
    });
  });

  it('rejects persisted receipts that do not bind to the requested contact or consent', async () => {
    const otherContact = '70000000-0000-4000-8000-000000000011';
    mocks.rpc.mockResolvedValueOnce(structuredClone(preferences)).mockResolvedValueOnce({
      id: consentId, contactId: otherContact, purpose: 'demo_notification', expiresAtMs: Date.parse('2026-11-04T16:30:00.000Z'),
    });
    const grant = await grantConsent(request('/api/v1/customer-agent/sms/consents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contactId, expiresInSeconds: 600, idempotencyKey: 'sms-grant-bind-001' }),
    }));
    expect(grant.status).toBe(500);

    vi.clearAllMocks();
    mocks.rpc.mockResolvedValueOnce({ id: otherContact, revoked: true });
    const revoke = await revokeConsent(request(`/api/v1/customer-agent/sms/consents/${consentId}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'sms-revoke-bind-001' }),
    }), { params: Promise.resolve({ id: consentId }) });
    expect(revoke.status).toBe(500);
  });

  it('rejects an unmasked persisted contact at the repository boundary', async () => {
    mocks.rpc.mockResolvedValueOnce({ ...structuredClone(preferences), contact: { ...preferences.contact, maskedPhone: '+12025550123' } });
    const response = await getPreferences(request('/api/v1/customer-agent/sms/preferences', { headers: {} }));
    expect(response.status).toBe(500);
  });

  it('returns only the owner-scoped redacted receipt and preserves database NOT_FOUND', async () => {
    const response = await getReceipt(request(`/api/v1/customer-agent/sms/receipts/${notificationId}`, { headers: {} }), { params: Promise.resolve({ id: notificationId }) });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data).toEqual(receipt);
    mocks.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'The notification is unavailable.'));
    const missing = await getReceipt(request(`/api/v1/customer-agent/sms/receipts/${notificationId}`, { headers: {} }), { params: Promise.resolve({ id: notificationId }) });
    expect(missing.status).toBe(404);
    expect(JSON.stringify(payload)).not.toMatch(/phone|provider|sid|body/i);
  });
});
