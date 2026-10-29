import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: m.rpc }) }));
import { rpc } from '../../src/server/db';
import { handle } from '../../src/server/http';

beforeEach(() => {
  m.rpc.mockReset(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:55433'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unit-database-key');
});
afterEach(() => vi.unstubAllEnvs());
describe('database error translation', () => {
  it('preserves a private RPC feature-disabled denial as HTTP 503', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'NOT_CONFIGURED', details: 'FEATURE_DISABLED' } });
    const response = await handle(new Request('http://127.0.0.1:3000/unit'), () => rpc('ambassadors_local_reply_context_apply', { p_enabled: false }), { public: true });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'FEATURE_DISABLED' } });
  });

  it('keeps unknown database failures generic and hides private error details', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'private constraint failure', details: 'private customer data' } });
    const response = await handle(new Request('http://127.0.0.1:3000/unit'), () => rpc('ambassadors_local_reply_context_apply', {}), { public: true });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private');
  });
});
