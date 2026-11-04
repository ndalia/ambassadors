import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
import { issueSession } from '../../src/server/auth';

const m = vi.hoisted(() => ({ dbConfigured: true, hosted: false, assertStaffRequest: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.dbConfigured }));
vi.mock('../../src/server/runtime', () => ({
  assertOperationalStaffRequest: m.assertStaffRequest,
  hostedPilotEnabled: () => m.hosted,
}));

import { getIntegrationSetup } from '../../src/server/integrations/setup';
import { GET } from '../../src/app/api/v1/integrations/setup/route';

const origin = 'http://127.0.0.1:3000';
const token = 'setup-zapier-secret-' + 'a'.repeat(40);
const staff = (role: 'operator' | 'manager' = 'operator') => ({ actorId: role === 'manager' ? 'manager_demo' : 'operator_demo', role, orgId: 'northline' as const, expiresAt: Date.now() + 60_000 });

function setLocal() {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54329/'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'server-only');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'integration-setup-test-secret-at-least-32-characters');
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token);
  for (const flag of ['CUSTOMER_UPDATES', 'ORDER_EVENTS', 'SHIPMENT_DELAYS', 'CATALOG_UPDATES', 'STOCK_ADJUSTMENTS']) vi.stubEnv(`AMBASSADORS_ZAPIER_${flag}_ENABLED`, 'true');
  vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'false');
}

beforeEach(() => { vi.clearAllMocks(); m.dbConfigured = true; m.hosted = false; setLocal(); });
afterEach(() => vi.unstubAllEnvs());

describe('staff integration setup status', () => {
  it('returns all five configured local Zapier capabilities and no operator templates', () => {
    const result = getIntegrationSetup(staff());
    expect(result.workspaceMode).toBe('local_demo');
    expect(result.zapier.capabilities).toHaveLength(5);
    expect(result.zapier.capabilities.map(item => item.id)).toEqual(['customer_updates', 'order_events', 'shipment_delays', 'catalog_updates', 'stock_adjustments']);
    expect(result.zapier.capabilities.every(item => item.state === 'server_configured')).toBe(true);
    expect(result.zapier.capabilities.every(item => !('endpointTemplate' in item))).toBe(true);
    expect(result.sms).toMatchObject({ state: 'disabled', providerCapability: 'not_checked', senderRegistration: 'not_checked', deliveryEvidence: 'not_checked' });
  });

  it('gives only Managers relative endpoint templates', () => {
    const result = getIntegrationSetup(staff('manager'));
    expect(result.zapier.capabilities.every(item => item.endpointTemplate?.startsWith('/api/integrations/zapier/'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|TWILIO_AUTH_TOKEN|accountSid|serviceSid|phone/i);
  });

  it('distinguishes disabled, incomplete local constraints, and hosted-unavailable states', () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'false');
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', 'short');
    const local = getIntegrationSetup(staff());
    expect(local.zapier.capabilities.find(item => item.id === 'order_events')?.state).toBe('disabled');
    expect(local.zapier.capabilities.find(item => item.id === 'customer_updates')?.state).toBe('local_constraints_incomplete');
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true'); m.hosted = true;
    const hosted = getIntegrationSetup(staff('manager'));
    expect(hosted.workspaceMode).toBe('hosted');
    expect(hosted.zapier.capabilities.find(item => item.id === 'order_events')?.state).toBe('disabled');
    expect(hosted.zapier.capabilities.filter(item => item.id !== 'order_events').every(item => item.state === 'hosted_unavailable')).toBe(true);
  });

  it.each([`${origin}/`, 'HTTP://127.0.0.1:3000', 'http://127.0.0.1:80'])('requires the raw app origin to match its canonical origin (%s)', (configuredOrigin) => {
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', configuredOrigin);
    const result = getIntegrationSetup(staff());
    expect(result.workspaceMode).toBe('local_demo');
    expect(result.zapier.capabilities.every(item => item.state === 'local_constraints_incomplete')).toBe(true);
  });

  it('does not report local readiness for whitespace or case-variant auth modes', () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', ' LOCAL ');
    const result = getIntegrationSetup(staff());
    expect(result.workspaceMode).toBe('unavailable');
    expect(result.zapier.capabilities.every(item => item.state === 'local_constraints_incomplete')).toBe(true);
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'LOCAL');
    expect(getIntegrationSetup(staff()).workspaceMode).toBe('unavailable');
  });

  it('reports only pure SMS configuration state and never probes a provider', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
    expect(getIntegrationSetup(staff()).sms.state).toBe('configuration_incomplete');
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC' + 'a'.repeat(32)); vi.stubEnv('TWILIO_AUTH_TOKEN', 'private-auth-token');
    vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', 'MG' + 'b'.repeat(32)); vi.stubEnv('AMBASSADORS_SMS_CALLBACK_ORIGIN', 'https://app.example.com');
    vi.stubEnv('AMBASSADORS_SMS_INBOUND_NUMBERS', '+12025550123');
    const result = getIntegrationSetup(staff());
    expect(result.sms).toMatchObject({ state: 'server_configured', purpose: 'demo_notification', providerCapability: 'not_checked', senderRegistration: 'not_checked', deliveryEvidence: 'not_checked' });
    expect(JSON.stringify(result)).not.toContain('private-auth-token');
    expect(JSON.stringify(result)).not.toMatch(/ACa{32}|MGb{32}|\+12025550123/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['http://app.example.com', '+12025550123'],
    ['https://app.example.com/path', '+12025550123'],
    ['https://app.example.com', '2025550123'],
  ])('rejects non-fixed HTTPS SMS config (%s)', (callbackOrigin, inbound) => {
    vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC' + 'a'.repeat(32)); vi.stubEnv('TWILIO_AUTH_TOKEN', 'private-auth-token');
    vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', 'MG' + 'b'.repeat(32)); vi.stubEnv('AMBASSADORS_SMS_CALLBACK_ORIGIN', callbackOrigin); vi.stubEnv('AMBASSADORS_SMS_INBOUND_NUMBERS', inbound);
    expect(getIntegrationSetup(staff()).sms.state).toBe('configuration_incomplete');
  });

  it('denies foreign organizations and customers before projection', () => {
    expect(() => getIntegrationSetup({ ...staff(), orgId: 'foreign' as 'northline' })).toThrowError(AppError);
    expect(() => getIntegrationSetup({ ...staff(), role: 'customer', customerId: 'maya' })).toThrowError(AppError);
  });

  it('uses the staff route guard, rejects query parameters, and does not invoke service on invalid input', async () => {
    const response = await GET(new Request(origin + '/api/v1/integrations/setup?secret=1', { headers: { cookie: issueSession('operator_demo').cookie.split(';')[0]! } }));
    expect(response.status).toBe(400);
    expect(m.assertStaffRequest).toHaveBeenCalledOnce();
  });
});
