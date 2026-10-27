import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), rpc: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('SUPABASE_URL', 'https://db.example.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test-secret');
  mocks.rpc.mockReset();
  mocks.createClient.mockReset().mockImplementation(() => ({ rpc: mocks.rpc }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('credential replay error mapping', () => {
  it('exposes only allowlisted receipt metadata for a one-time credential conflict', async () => {
    const sentinel = 'credential-sentinel-must-not-escape';
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        message: 'CONFLICT',
        details: JSON.stringify({
          reason: 'CREDENTIAL_ALREADY_ISSUED',
          receipt: {
            id: 'grant-id',
            customerId: 'maya',
            allowPurchases: false,
            expiresAt: '2026-10-26T12:00:00Z',
            token: sentinel,
            nested: { authorizationToken: sentinel },
          },
          providerMessage: sentinel,
        }),
      },
    });

    const { rpc } = await import('../../src/server/db');
    let failure: { code?: string; message?: string; details?: unknown } | undefined;
    try { await rpc('ambassadors_issue_agent_delegation', {}); }
    catch (error) { failure = error as typeof failure; }

    expect(failure?.code).toBe('CONFLICT');
    expect(failure?.message).toBe('This credential was already issued. Use a new idempotency key to issue another.');
    expect(failure?.details).toEqual({
      reason: 'CREDENTIAL_ALREADY_ISSUED',
      receipt: {
        id: 'grant-id',
        customerId: 'maya',
        allowPurchases: false,
        expiresAt: '2026-10-26T12:00:00Z',
      },
    });
    expect(JSON.stringify(failure?.details).includes(sentinel)).toBe(false);
  });

  it('preserves ordinary order conflict details', async () => {
    const message = 'The idempotency key was already used for a different request.';
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'CONFLICT', details: message } });

    const { rpc } = await import('../../src/server/db');
    let failure: { code?: string; message?: string; details?: unknown } | undefined;
    try { await rpc('ambassadors_order', {}); }
    catch (error) { failure = error as typeof failure; }

    expect(failure).toMatchObject({ code: 'CONFLICT', message });
    expect(failure?.details).toBeUndefined();
  });
});
