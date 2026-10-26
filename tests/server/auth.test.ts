import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getPrincipal, issueSession, requireRole } from '../../src/server/auth';
import { consentInput, orderInput } from '../../src/server/validation';

const original = { local: process.env.AMBASSADORS_LOCAL_DEMO, secret: process.env.AMBASSADORS_SESSION_SECRET };
beforeEach(() => {
  process.env.AMBASSADORS_LOCAL_DEMO = 'true';
  process.env.AMBASSADORS_SESSION_SECRET = 'test-only-session-secret-at-least-32-characters';
});
afterEach(() => {
  if (original.local === undefined) delete process.env.AMBASSADORS_LOCAL_DEMO;
  else process.env.AMBASSADORS_LOCAL_DEMO = original.local;
  if (original.secret === undefined) delete process.env.AMBASSADORS_SESSION_SECRET;
  else process.env.AMBASSADORS_SESSION_SECRET = original.secret;
});
const request = (cookie: string, headers: Record<string, string> = {}) => new Request('http://localhost:3000/api/v1/orders', {
  method: 'POST', headers: { origin: 'http://localhost:3000', cookie, ...headers },
});

describe('local persona authorization', () => {
  it('derives identity from an intact signed session', () => {
    expect(getPrincipal(request(issueSession('maya').cookie))).toMatchObject({ actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline' });
  });
  it('rejects forged cookies and unknown personas', () => {
    const cookie = issueSession('maya').cookie.replace('ambassadors_demo_session=', 'ambassadors_demo_session=x');
    expect(() => getPrincipal(request(cookie))).toThrow('Invalid demo session');
    expect(() => issueSession('administrator')).toThrow('Unknown demo persona');
  });
  it('rejects expired sessions', () => {
    const session = issueSession('maya');
    const now = Date.now;
    Date.now = () => session.principal.expiresAt + 1;
    try { expect(() => getPrincipal(request(session.cookie))).toThrow('expired'); }
    finally { Date.now = now; }
  });
  it('blocks external agents, cross-origin actions, and disabled or hosted demo sessions', () => {
    const cookie = issueSession('maya').cookie;
    expect(() => getPrincipal(request(cookie, { authorization: 'Bearer external-agent' }))).toThrow('External transports');
    expect(() => getPrincipal(request(cookie, { origin: 'https://external.example' }))).toThrow('same-origin');
    expect(() => getPrincipal(new Request('https://demo.example/api', { headers: { cookie } }))).toThrow('disabled');
    process.env.AMBASSADORS_LOCAL_DEMO = 'false';
    expect(() => getPrincipal(request(cookie))).toThrow('disabled');
  });
  it('never promotes an operator to manager', () => {
    const operator = issueSession('operator_demo').principal;
    expect(() => requireRole(operator, 'manager')).toThrow('permission');
    expect(() => requireRole(operator, 'staff')).not.toThrow();
  });
  it('accepts Next.js local host normalization but rejects a foreign forwarded host', () => {
    const cookie = issueSession('maya').cookie;
    expect(getPrincipal(request(cookie, { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'x-forwarded-host': '127.0.0.1:3000' })).actorId).toBe('maya');
    expect(() => getPrincipal(request(cookie, { 'x-forwarded-host': 'external.example' }))).toThrow('External transports');
  });
});

describe('mutation validation', () => {
  it('strips caller prices and identities from order inputs', () => {
    const input = orderInput.parse({ customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: 'x'.repeat(64), idempotencyKey: 'order-test-01', priceCents: 1, agentId: 'manager_demo' });
    expect(input).not.toHaveProperty('priceCents');
    expect(input).not.toHaveProperty('agentId');
  });
  it('rejects fractional quantities, invalid limits and unscoped consent', () => {
    expect(orderInput.safeParse({ customerId: 'maya', productId: 'p', qty: 0.5, authorizationToken: 'x'.repeat(64), idempotencyKey: 'order-test-01' }).success).toBe(false);
    expect(consentInput.safeParse({ customerId: 'maya', maxPriceCents: -1, idempotencyKey: 'consent-test-01' }).success).toBe(false);
  });
});
