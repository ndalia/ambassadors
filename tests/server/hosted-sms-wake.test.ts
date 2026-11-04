import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  origin: vi.fn(),
  hostedPilot: vi.fn(),
  ready: vi.fn(),
  rpc: vi.fn(),
  readBody: vi.fn(),
}));
vi.mock('../../src/server/hosted-auth', () => ({ getHostedAppOrigin: m.origin }));
vi.mock('../../src/server/runtime', () => ({ assertHostedRuntimeReady: m.ready, hostedPilotEnabled: m.hostedPilot }));
vi.mock('../../src/server/db', () => ({ rpc: m.rpc }));
vi.mock('../../src/server/http', () => ({ readBodyText: m.readBody }));

import { consumeHostedWorkerWake } from '../../src/server/hosted-worker-wake';

const origin = 'https://ambassadors-mvp.vercel.app';
const dispatch = '10000000-0000-4000-8000-000000000001';
const token = 'n'.repeat(43);

function request(headers: Record<string, string> = {}, options: { url?: string; method?: string } = {}) {
  return new Request(options.url ?? origin + '/api/internal/sms/run', {
    method: options.method ?? 'GET',
    headers: { 'x-ambassadors-wake-id': dispatch, 'x-ambassadors-wake-token': token, ...headers },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_HOSTED_SMS_ENABLED', 'true');
  m.origin.mockReturnValue(origin);
  m.hostedPilot.mockReturnValue(true);
  m.ready.mockResolvedValue(undefined);
  m.rpc.mockResolvedValue(true);
});

afterEach(() => vi.unstubAllEnvs());

describe('hosted SMS one-shot wake boundary', () => {
  it('consumes the fixed SMS queue and returns the durable boolean result', async () => {
    expect(await consumeHostedWorkerWake(request(), 'sms')).toBe(true);
    expect(m.ready).toHaveBeenCalledOnce();
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_hosted_http_scheduler_consume', {
      p_queue: 'sms', p_dispatch: dispatch, p_token: token,
    });
  });

  it('returns false for a replay without doing any route work', async () => {
    m.rpc.mockResolvedValue(false);
    expect(await consumeHostedWorkerWake(request(), 'sms')).toBe(false);
    expect(m.ready).toHaveBeenCalledOnce();
    expect(m.rpc).toHaveBeenCalledOnce();
  });

  it('rejects browser, proxy, method, path and malformed wake authority before SQL', async () => {
    const cases: Array<{ headers?: Record<string, string>; options?: { url?: string; method?: string } }> = [
      { headers: { authorization: 'Bearer private-token' } },
      { headers: { cookie: 'session=fixture' } },
      { headers: { origin } },
      { headers: { 'x-forwarded-host': 'foreign.example' } },
      { headers: { 'x-forwarded-proto': 'http' } },
      { headers: { host: 'foreign.example' } },
      { options: { method: 'POST' } },
      { options: { url: origin + '/api/internal/telegram/run' } },
      { options: { url: origin + '/api/internal/sms/run?customerId=maya' } },
      { headers: { 'x-ambassadors-wake-id': 'not-a-uuid' } },
      { headers: { 'x-ambassadors-wake-token': 'short' } },
    ];
    for (const item of cases) {
      await expect(consumeHostedWorkerWake(request(item.headers, item.options), 'sms')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect(m.ready).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('fails closed when the separate hosted SMS flag is not enabled', async () => {
    vi.stubEnv('AMBASSADORS_HOSTED_SMS_ENABLED', 'false');
    await expect(consumeHostedWorkerWake(request(), 'sms')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.ready).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('keeps manual requests outside the wake authority', async () => {
    const manual = new Request(origin + '/api/internal/sms/run', { method: 'GET' });
    expect(await consumeHostedWorkerWake(manual, 'sms')).toBeNull();
    expect(m.ready).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
