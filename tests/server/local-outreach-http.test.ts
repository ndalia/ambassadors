import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertLocalOutreachRequest } from '../../src/server/notifications/local-outreach-http';

beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://127.0.0.1:3000');
});
afterEach(() => vi.unstubAllEnvs());

describe('local outreach request scope', () => {
  it('allows the configured loopback origin and explicit same-origin mutation', () => {
    expect(() => assertLocalOutreachRequest(new Request('http://127.0.0.1:3000/api/v1/notifications/telegram/status'))).not.toThrow();
    expect(() => assertLocalOutreachRequest(new Request('http://localhost:3000/api/v1/notifications/telegram/status', {
      headers: { host: '127.0.0.1:3000' },
    }))).not.toThrow();
    expect(() => assertLocalOutreachRequest(new Request('http://127.0.0.1:3000/api/v1/outreach', {
      method: 'POST', headers: { origin: 'http://127.0.0.1:3000' },
    }))).not.toThrow();
  });
  it('rejects another local origin, cross-origin actions, bearer transports and hosted mode', () => {
    for (const request of [new Request('http://localhost:3000/api/v1/outreach'),
      new Request('http://127.0.0.1:3001/api/v1/outreach'),
      new Request('http://127.0.0.1:3000/api/v1/outreach', { method: 'POST', headers: { origin: 'https://evil.invalid' } }),
      new Request('http://127.0.0.1:3000/api/v1/outreach', { headers: { authorization: 'Bearer invalid' } })]) {
      expect(() => assertLocalOutreachRequest(request)).toThrow();
    }
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    expect(() => assertLocalOutreachRequest(new Request('http://127.0.0.1:3000/api/v1/outreach'))).toThrow();
  });
});
