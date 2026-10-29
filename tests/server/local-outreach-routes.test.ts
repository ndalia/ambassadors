import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ status: vi.fn(), send: vi.fn(), poll: vi.fn() }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true, ORG_ID: 'northline', getDb: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({
  getLocalTelegramStatus: mocks.status, sendLocalOutreachTelegram: mocks.send, pollLocalOutreachTelegram: mocks.poll,
}));
import { issueSession } from '../../src/server/auth';
import { GET as status } from '../../src/app/api/v1/notifications/telegram/status/route';
import { POST as send } from '../../src/app/api/v1/customer-agent/tasks/[id]/outreach/telegram/send/route';
import { GET as delivery } from '../../src/app/api/v1/customer-agent/tasks/[id]/outreach/telegram/delivery/route';

const origin = 'http://127.0.0.1:3000';
const taskId = 'decefd59-cc45-4e27-9175-d0f43339b9f3';
const receiptId = '6a55ec13-33db-427b-b39f-611ed9368669';
const context = () => ({ params: Promise.resolve({ id: taskId }) });
function request(path: string, payload?: unknown, persona: string | null = 'maya', requestOrigin = origin) {
  return new Request(`${origin}/api/v1/${path}`, { method: payload === undefined ? 'GET' : 'POST',
    headers: { origin: requestOrigin, ...(persona ? { cookie: issueSession(persona).cookie.split(';')[0] } : {}),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'local-route-test-secret-of-at-least-thirty-two-characters');
  mocks.status.mockReturnValue({ configured: false, enabled: false, recipientMasked: null, missing: ['TELEGRAM_BOT_TOKEN'], provider: 'telegram', mode: 'local_only' });
  mocks.send.mockResolvedValue({ id: receiptId, status: 'accepted' });
  mocks.poll.mockResolvedValue({ id: receiptId, status: 'accepted' });
});
afterEach(() => vi.unstubAllEnvs());

describe('explicit local Telegram HTTP routes', () => {
  it('returns connection field names without sending', async () => {
    const response = await status(request('notifications/telegram/status'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ configured: false, missing: ['TELEGRAM_BOT_TOKEN'] });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('requires current customer auth and same-origin explicit send', async () => {
    const payload = { expectedVersion: 2, idempotencyKey: 'explicit-send-001' };
    for (const [persona, requestOrigin] of [[null, origin], ['operator_demo', origin], ['maya', 'https://evil.invalid']] as const) {
      expect((await send(request('send', payload, persona, requestOrigin), context())).status).toBe(403);
    }
    expect(mocks.send).not.toHaveBeenCalled();
    expect((await send(request('send', payload), context())).status).toBe(200);
    expect(mocks.send).toHaveBeenCalledWith(expect.any(Request), taskId, payload);
  });
  it('rejects arbitrary phone/body fields and missing task version before provider I/O', async () => {
    for (const payload of [{ idempotencyKey: 'explicit-send-001' }, { expectedVersion: 2, idempotencyKey: 'explicit-send-001', to: '+12025550123' },
      { expectedVersion: 2, idempotencyKey: 'explicit-send-001', body: 'arbitrary' }]) {
      expect((await send(request('send', payload), context())).status).toBe(400);
    }
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('polls only a single explicitly named receipt and never creates a message', async () => {
    expect((await delivery(request(`delivery?receiptId=${receiptId}`), context())).status).toBe(200);
    expect(mocks.poll).toHaveBeenCalledWith(expect.any(Request), taskId, receiptId);
    expect((await delivery(request(`delivery?receiptId=${receiptId}&receiptId=${receiptId}`), context())).status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
