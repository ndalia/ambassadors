import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({
  applyStatus: vi.fn(async () => {}),
  suppressContact: vi.fn(async () => {}),
  validateRequest: vi.fn(() => true),
  createSmsWebhookRepository: vi.fn(),
}));

vi.mock('../../src/server/notifications/official-sdk', () => ({ officialTwilioSdk: {
  createClient: vi.fn(), validateRequest: mocks.validateRequest,
} }));
vi.mock('../../src/server/notifications/repository', () => ({ createSmsWebhookRepository: mocks.createSmsWebhookRepository }));
vi.mock('../../src/server/notifications/customer-task', () => ({ createTaskNotificationHandler: vi.fn(() => vi.fn()) }));
vi.mock('../../src/server/db', () => ({ rpc: vi.fn() }));

import { createConfiguredTaskNotificationHandler, createConfiguredTwilioWebhooks, smsRouteError } from '../../src/server/notifications/runtime';

const account = 'AC' + 'a'.repeat(32);
const service = 'MG' + 'b'.repeat(32);
const message = 'SM' + 'c'.repeat(32);
const notification = '40000000-0000-4000-8000-000000000001';
const attempt = '40000000-0000-4000-8000-000000000002';

afterEach(() => {
  vi.unstubAllEnvs();
  mocks.createSmsWebhookRepository.mockReset();
  mocks.validateRequest.mockReset().mockReturnValue(true);
});

function configure() {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true');
  vi.stubEnv('TWILIO_ACCOUNT_SID', account);
  vi.stubEnv('TWILIO_AUTH_TOKEN', 'server-only-auth-token');
  vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', service);
  vi.stubEnv('AMBASSADORS_SMS_CALLBACK_ORIGIN', 'https://app.example.com');
  vi.stubEnv('AMBASSADORS_SMS_INBOUND_NUMBERS', '+12025550100');
}

describe('production Twilio composition', () => {
  it('maps admission conflicts to HTTP 409', async () => {
    const response = smsRouteError(new AppError('CONFLICT', 'Changed notification replay.'));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('CONFLICT');
  });

  it('stays disabled without the explicit server flag', () => {
    expect(createConfiguredTwilioWebhooks()).toBeNull();
    expect(createConfiguredTaskNotificationHandler()).toBeTypeOf('function');
  });

  it('binds production webhooks to the official verifier and private repository', async () => {
    configure();
    mocks.createSmsWebhookRepository.mockReturnValue({ applyStatus: mocks.applyStatus, suppressContact: mocks.suppressContact });
    const hooks = createConfiguredTwilioWebhooks();
    expect(hooks).not.toBeNull();
    const request = new Request(`http://127.0.0.1:3000/api/v1/notifications/twilio/status?notificationId=${notification}&attemptId=${attempt}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'signature', 'host': 'attacker.example' },
      body: new URLSearchParams({ AccountSid: account, MessagingServiceSid: service, MessageSid: message, MessageStatus: 'delivered', ErrorCode: '' }),
    });
    const response = await hooks!.status(request);
    expect(response.status).toBe(200);
    expect(mocks.validateRequest).toHaveBeenCalledWith('server-only-auth-token', 'signature', `https://app.example.com/api/v1/notifications/twilio/status?notificationId=${notification}&attemptId=${attempt}`, expect.any(Object));
    expect(mocks.applyStatus).toHaveBeenCalledWith(expect.objectContaining({ notificationId: notification, attemptId: attempt, accountSid: account, messageSid: message, status: 'delivered' }));
  });

  it('does not install a repository when configuration is incomplete', () => {
    configure();
    vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', '');
    expect(() => createConfiguredTwilioWebhooks()).toThrow(/configuration is incomplete/);
    expect(mocks.createSmsWebhookRepository).not.toHaveBeenCalled();
  });
});
