import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({ rpc: mocks.rpc })),
}));

import { rpc } from '../../src/server/db';

beforeEach(() => {
  mocks.rpc.mockReset();
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:55433');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unit-database-key');
});

afterEach(() => vi.unstubAllEnvs());

describe('database RPC transport options', () => {
  it('preserves the existing two-argument SDK call for default POST RPCs', async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });

    await expect(rpc('ambassadors_mutation', { p_key: 'mutation-key' })).resolves.toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_mutation', { p_key: 'mutation-key' });
  });

  it('forwards the explicit read-only SDK option without changing arguments', async () => {
    mocks.rpc.mockResolvedValue({ data: { total: 0 }, error: null });
    const args = { p_org: 'northline', p_after: null };

    await expect(rpc('ambassadors_local_customer_page', args, { get: true })).resolves.toEqual({ total: 0 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_customer_page', args, { get: true });
  });

  it('keeps unknown read-RPC failures generic', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private failure', details: 'private details' } });

    await expect(rpc('ambassadors_local_customer_page', { p_org: 'northline' }, { get: true }))
      .rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'The database could not complete this action. Check migration and database connectivity.' });
  });
});
