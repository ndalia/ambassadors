import type { Principal } from '../auth';
import { assertSameOrigin, resolvePrincipal } from '../auth';
import { rpc } from '../db';
import { getCustomer } from '../repositories/reads';
import { AppError } from '../errors';
import * as agents from '../agents/customer-agent';
import { body } from '../http';
import { customerAgentRequest, routeId, type TaskRouteContext } from '../agents/customer-agent-http';
import { enqueueSmsInput } from './contracts';
import { createSmsEnqueueReplayRepository, createSmsRepository } from './repository';
import { createSmsOutbox } from './outbox';

type NotificationOptions = {
  // Explicit trusted server binding only. No provider, credentials, or mock is selected by default.
  provider?: Parameters<typeof createSmsOutbox>[0]['provider'];
  deliveryScope?: { accountSid: string; messagingServiceSid: string };
  appOrigin?: string;
};

/** Enqueue and manual dispatch only; no timer, scheduler or public dispatch route. */
export function createTaskNotificationService(request: Request, options: NotificationOptions = {}) {
  if (process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true' || !options.provider || !options.deliveryScope || !options.appOrigin) {
    throw new AppError('NOT_CONFIGURED', 'Task notifications require an explicitly enabled, verified server binding.');
  }
  const repository = createSmsRepository({ enabled: true, request, now: Date.now, rpc, resolvePrincipal, assertSameOrigin, deliveryScope: options.deliveryScope });
  if (!repository) throw new AppError('NOT_CONFIGURED', 'The notification repository is unavailable.');
  const provider = options.provider;
  const outbox = createSmsOutbox({ enabled: true, now: Date.now, appOrigin: options.appOrigin,
    ports: { resolvePrincipal, assertSameOrigin, getCustomer,
      getTask: agents.getTask, loadSmsContact: repository.loadSmsContact }, store: repository.outbox, provider });
  if (!outbox) throw new AppError('NOT_CONFIGURED', 'The notification outbox is unavailable.');
  return {
    async enqueue(principal: Principal, taskId: string, idempotencyKey: string, expectedConsentId?: string) {
      await agents.getTask(principal, taskId); // Existing owned first-party task, never an A2A transport ID.
      let contact;
      try { contact = await repository.loadSmsContact(principal); }
      catch (error) {
        if (error instanceof AppError && ['UNAUTHORIZED', 'CONSENT_REQUIRED'].includes(error.code)) throw error;
        throw new AppError('NOT_CONFIGURED', 'The SMS migration or repository is unavailable.');
      }
      if (!contact) throw new AppError('CONSENT_REQUIRED', 'Current confirmed SMS consent is required.');
      if (expectedConsentId !== undefined && contact.consentId !== expectedConsentId) {
        throw new AppError('CONFLICT', 'The SMS consent changed; refresh before admitting this notification.');
      }
      await provider.assertCustomSmsCapability(); // Missing/trial provider fails before the first enqueue write.
      return outbox.enqueue(request, { taskId, idempotencyKey, ...(expectedConsentId !== undefined ? { expectedConsentId } : {}) });
    },
    dispatch: outbox.dispatch,
  };
}

/** Route factory accepts dependencies only from server code, never HTTP input. */
export function createTaskNotificationHandler(options: NotificationOptions = {}) {
  return (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
    const input = await body(request, enqueueSmsInput.omit({ taskId: true }).strict());
    const taskId = await routeId(context);
    let replayed;
    try {
      replayed = await createSmsEnqueueReplayRepository({ rpc }).lookup(principal, {
        taskId, idempotencyKey: input.idempotencyKey, expectedConsentId: input.expectedConsentId,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'INTERNAL_ERROR') {
        throw new AppError('NOT_CONFIGURED', 'The SMS repository is unavailable.');
      }
      throw error;
    }
    if (replayed) return replayed;
    const service = createTaskNotificationService(request, options);
    return service.enqueue(principal, taskId, input.idempotencyKey, input.expectedConsentId);
  }, true);
}
