import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ assert: vi.fn(), worker: vi.fn(), wake: vi.fn() }));
vi.mock('../../src/server/notifications/worker-runtime', () => ({
  assertSmsWorkerRequest: m.assert,
  createConfiguredSmsWorker: () => m.worker(),
}));
vi.mock('../../src/server/hosted-worker-wake', () => ({ consumeHostedWorkerWake: m.wake }));

import { GET, POST } from '../../src/app/api/internal/sms/run/route';

const origin = 'http://127.0.0.1:3008';
const token = 'sms-worker-route-fixture-token';
const receipt = { id: '62000000-0000-4000-8000-000000000001', taskId: '62000000-0000-4000-8000-000000000002', channel: 'sms', state: 'accepted' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_SMS_WORKER_TOKEN', token);
  m.worker.mockReturnValue({ runOnce: vi.fn(async () => ({ idle: false, processed: true, receipt })) });
  m.wake.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

function request(body: unknown, suffix = '') {
  return new Request(`${origin}/api/internal/sms/run${suffix}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

function wakeRequest() {
  return new Request('https://ambassadors-mvp.vercel.app/api/internal/sms/run', {
    method: 'GET',
    headers: {
      'x-ambassadors-wake-id': '10000000-0000-4000-8000-000000000001',
      'x-ambassadors-wake-token': 'n'.repeat(43),
    },
  });
}

describe('internal SMS worker route', () => {
  it('accepts only the strict key body and returns redacted persisted status', async () => {
    const worker = { runOnce: vi.fn(async () => ({ idle: false, processed: true, receipt })) };
    m.worker.mockReturnValue(worker);
    const response = await POST(request({ key: 'sms-worker-route-key' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { idle: false, processed: true, receipt } });
    expect(m.assert).toHaveBeenCalledOnce(); expect(worker.runOnce).toHaveBeenCalledExactlyOnceWith('sms-worker-route-key');
  });

  it.each([
    ['extra body field', { key: 'sms-worker-route-key', customerId: 'maya' }, ''],
    ['query selector', { key: 'sms-worker-route-key' }, '?customerId=maya'],
  ])('rejects %s before worker execution', async (_label, body, suffix) => {
    const response = await POST(request(body, suffix));
    expect(response.status).toBe(400);
    expect(m.worker).not.toHaveBeenCalled();
  });

  it('fails closed when runtime composition is disabled', async () => {
    m.worker.mockReturnValue(null);
    const response = await POST(request({ key: 'sms-worker-route-key' }));
    expect(response.status).toBe(503);
  });

  it('runs a consumed hosted wake with the dispatch id as its stable run key', async () => {
    m.wake.mockResolvedValue(true);
    const worker = { runOnce: vi.fn(async () => ({ idle: false, processed: true, receipt })) };
    m.worker.mockReturnValue(worker);
    const response = await GET(wakeRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { processed: true, receipt } });
    expect(m.wake).toHaveBeenCalledExactlyOnceWith(expect.any(Request), 'sms');
    expect(worker.runOnce).toHaveBeenCalledExactlyOnceWith('10000000-0000-4000-8000-000000000001');
  });

  it('does no worker work for an already consumed wake and rejects manual GETs', async () => {
    m.wake.mockResolvedValue(false);
    const replay = await GET(wakeRequest());
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ ok: true, data: { idle: true, processed: false, receipt: null } });
    expect(m.worker).not.toHaveBeenCalled();

    m.wake.mockResolvedValue(null);
    const manual = await GET(new Request('https://ambassadors-mvp.vercel.app/api/internal/sms/run', { method: 'GET' }));
    expect(manual.status).toBe(403);
    expect(m.worker).not.toHaveBeenCalled();
  });

  it('fails closed when a valid wake has no configured worker', async () => {
    m.wake.mockResolvedValue(true);
    m.worker.mockReturnValue(null);
    expect((await GET(wakeRequest())).status).toBe(503);
  });
});
