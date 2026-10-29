import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ poll: vi.fn() }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true, getDb: vi.fn(), ORG_ID: 'northline' }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ pollLocalTelegramCallbacks: mocks.poll }));
import { POST } from '../../src/app/api/internal/telegram/poll/route';
const origin = 'http://127.0.0.1:3000';
const token = 'local-test-worker-secret-only';
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_TELEGRAM_WORKER_TOKEN', token);
  mocks.poll.mockResolvedValue({ actionsProcessed: 0, offset: 12 });
});
afterEach(() => vi.unstubAllEnvs());

describe('local Telegram polling worker boundary', () => {
  it('requires the env-only worker token and never accepts browser persona auth alone', async () => {
    for (const authorization of ['', 'Bearer invalid', `Bearer ${token}x`]) {
      const response = await POST(new Request(`${origin}/api/internal/telegram/poll`, { method: 'POST', headers: { authorization } }));
      expect(response.status).toBe(403);
    }
    expect(mocks.poll).not.toHaveBeenCalled();
  });
  it('accepts matching Next.js forwarding headers and rejects foreign forwarding claims', async () => {
    const request = new Request('http://localhost:3000/api/internal/telegram/poll', { method: 'POST', headers: { authorization: `Bearer ${token}`,
      host: '127.0.0.1:3000',
      'x-forwarded-host': '127.0.0.1:3000', 'x-forwarded-for': '127.0.0.1' } });
    expect((await POST(request)).status).toBe(200);
    expect(mocks.poll).toHaveBeenCalledOnce();
    mocks.poll.mockClear();
    const forwarded: Record<string, string>[] = [{ 'x-forwarded-for': '198.51.100.1' }, { 'x-forwarded-host': 'evil.invalid' }, { host: 'evil.invalid' }];
    for (const headers of forwarded) {
      expect((await POST(new Request(`${origin}/api/internal/telegram/poll`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers },
      }))).status).toBe(403);
    }
    expect(mocks.poll).not.toHaveBeenCalled();
  });
  it('fails closed when Telegram is disabled', async () => {
    vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'false');
    expect((await POST(new Request(`${origin}/api/internal/telegram/poll`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }))).status).toBe(403);
    expect(mocks.poll).not.toHaveBeenCalled();
  });
});
