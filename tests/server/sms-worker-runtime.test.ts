import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const m = vi.hoisted(() => ({
  settings: null as null | { config: { accountSid: string; authToken: string; messagingServiceSid: string; callbackOrigin: string }; inboundNumbers: string[] },
  provider: vi.fn(), repository: vi.fn(), worker: vi.fn(),
}));

vi.mock('../../src/server/notifications/runtime', () => ({ getConfiguredSmsSettings: () => m.settings }));
vi.mock('../../src/server/notifications/official-sdk', () => ({ officialTwilioSdk: { createClient: vi.fn(), validateRequest: vi.fn() } }));
vi.mock('../../src/server/notifications/twilio', () => ({ createTwilioProvider: (...args: unknown[]) => m.provider(...args) }));
vi.mock('../../src/server/notifications/worker-repository', () => ({ createSmsWorkerRepository: (...args: unknown[]) => m.repository(...args) }));
vi.mock('../../src/server/notifications/worker', () => ({ createSmsWorker: (...args: unknown[]) => m.worker(...args) }));
vi.mock('../../src/server/db', () => ({ rpc: vi.fn() }));

import { assertSmsWorkerRequest, createConfiguredSmsWorker } from '../../src/server/notifications/worker-runtime';

const origin = 'http://127.0.0.1:3008';
const token = 'sms-worker-runtime-fixture-token';
const config = { accountSid: `AC${'a'.repeat(32)}`, authToken: 'private-fixture-token', messagingServiceSid: `MG${'b'.repeat(32)}`, callbackOrigin: 'https://demo.example/' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SMS_WORKER_TOKEN', token);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  m.settings = null;
  m.provider.mockReturnValue({ assertCustomSmsCapability: vi.fn(), send: vi.fn() });
  m.repository.mockReturnValue({});
  m.worker.mockReturnValue({ runOnce: vi.fn() });
});
afterEach(() => vi.unstubAllEnvs());

function request(method = 'POST', headers: Record<string, string> = {}, url = `${origin}/api/internal/sms/run`) {
  return new Request(url, { method, headers: { authorization: `Bearer ${token}`, ...headers } });
}

describe('SMS worker runtime boundary', () => {
  it('accepts only the fixed loopback POST credential without a browser cookie', () => {
    expect(() => assertSmsWorkerRequest(request())).not.toThrow();
    expect(() => assertSmsWorkerRequest(request('POST', { cookie: 'session=browser' }))).toThrowError(AppError);
  });

  it.each([
    ['GET', request('GET')],
    ['foreign origin', request('POST', {}, 'http://evil.example/api/internal/sms/run')],
    ['wrong token', request('POST', { authorization: 'Bearer wrong-token' })],
    ['forwarded host', request('POST', { 'x-forwarded-host': 'evil.example' })],
    ['forwarded address', request('POST', { 'x-forwarded-for': '198.51.100.10' })],
    ['forwarded protocol', request('POST', { 'x-forwarded-proto': 'https' })],
  ])('rejects %s before provider composition', (_label, value) => {
    expect(() => assertSmsWorkerRequest(value)).toThrowError(AppError);
  });

  it('keeps disabled composition inert and does not construct the official provider', () => {
    expect(createConfiguredSmsWorker()).toBeNull();
    expect(m.provider).not.toHaveBeenCalled(); expect(m.repository).not.toHaveBeenCalled(); expect(m.worker).not.toHaveBeenCalled();
  });

  it('composes the official provider and scoped worker store only with complete settings', () => {
    m.settings = { config, inboundNumbers: ['+12025550123'] };
    const result = createConfiguredSmsWorker();
    expect(result).toBeTruthy();
    expect(m.provider).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, config }));
    expect(m.repository).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, deliveryScope: { accountSid: config.accountSid, messagingServiceSid: config.messagingServiceSid } }));
    expect(m.worker).toHaveBeenCalledWith(expect.objectContaining({ appOrigin: config.callbackOrigin, store: expect.anything(), provider: expect.anything() }));
  });
});
