import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireExternalAgent } from '../../src/server/policies/external-agent';

const token = 'external-demo-token-only-at-least-32-characters';
const request = (authorization = `Bearer ${token}`, extra: Record<string, string> = {}) => new Request('http://localhost:3007/api/mcp', { headers: { authorization, ...extra } });
beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AGENT_TOKEN', token);
  vi.stubEnv('AMBASSADORS_AGENT_CUSTOMER_ID', 'maya');
  vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() + 60000).toISOString());
  vi.stubEnv('AMBASSADORS_AGENT_ALLOW_PURCHASES', 'false');
});
afterEach(() => vi.unstubAllEnvs());

describe('external demo delegation', () => {
  it('derives customer identity and read scope only from server configuration', () => {
    expect(requireExternalAgent(request())).toEqual({ actorId: 'personal_agent_demo', customerId: 'maya', orgId: 'northline', allowPurchases: false });
    vi.stubEnv('AMBASSADORS_AGENT_ALLOW_PURCHASES', 'true');
    expect(requireExternalAgent(request()).allowPurchases).toBe(true);
  });
  it('rejects forged, expired, missing and cross-origin credentials', () => {
    expect(() => requireExternalAgent(request('Bearer forged'))).toThrow('delegation');
    expect(() => requireExternalAgent(request(''))).toThrow('delegation');
    expect(() => requireExternalAgent(request(undefined, { origin: 'https://external.example' }))).toThrow('Cross-origin');
    vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() - 1).toISOString());
    expect(() => requireExternalAgent(request())).toThrow('delegation');
  });
  it('fails closed when any required server delegation field is absent', () => {
    vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', '');
    expect(() => requireExternalAgent(request())).toThrow('not configured');
    vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() + 60000).toISOString());
    vi.stubEnv('AMBASSADORS_AGENT_CUSTOMER_ID', '');
    expect(() => requireExternalAgent(request())).toThrow('not configured');
  });
});
