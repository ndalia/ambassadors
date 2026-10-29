import type { Principal } from '../auth';
import { assertSameOrigin, resolvePrincipal } from '../auth';
import { rpc } from '../db';
import { getCustomer } from '../repositories/reads';
import { AppError } from '../errors';
import * as agents from '../agents/customer-agent';
import { body, handle } from '../http';
import { customerAgentRequest, keyInput, routeId, type TaskRouteContext } from '../agents/customer-agent-http';
import { createSmsRepository } from './repository';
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
    async enqueue(principal: Principal, taskId: string, idempotencyKey: string) {
      await agents.getTask(principal, taskId); // Existing owned first-party task, never an A2A transport ID.
      let contact;
      try { contact = await repository.loadSmsContact(principal); }
      catch (error) {
        if (error instanceof AppError && ['UNAUTHORIZED', 'CONSENT_REQUIRED'].includes(error.code)) throw error;
        throw new AppError('NOT_CONFIGURED', 'The SMS migration or repository is unavailable.');
      }
      if (!contact) throw new AppError('CONSENT_REQUIRED', 'Current confirmed SMS consent is required.');
      await provider.assertCustomSmsCapability(); // Missing/trial provider fails before the first enqueue write.
      return outbox.enqueue(request, { taskId, idempotencyKey });
    },
    dispatch: outbox.dispatch,
  };
}

/** Route factory accepts dependencies only from server code, never HTTP input. */
export function createTaskNotificationHandler(options: NotificationOptions = {}) {
  return (request: Request, context: TaskRouteContext) => {
    let service: ReturnType<typeof createTaskNotificationService>;
    try { service = createTaskNotificationService(request, options); }
    catch (error) { return handle(request, async () => { throw error; }, { public: true }); }
    return customerAgentRequest(request, async principal => {
      const input = await body(request, keyInput.strict());
      return service.enqueue(principal, await routeId(context), input.idempotencyKey);
    }, true);
  };
}
