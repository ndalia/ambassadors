import { z } from 'zod';
import { AppError } from '../errors';
import { createPersistedLocalMemoryQueueFlow, type LocalMemoryPersistenceAdapters } from './local-memory-persistence';
import type { LocalMemoryOperation } from './local-memory-queue';

const readInput = z.object({ taskId: z.string().min(1).max(200), expectedVersion: z.number().int().nonnegative().safe() }).strict();

/** Unregistered backend handler. The operation comes from trusted server context, never the body. */
export function createLocalMemoryProjectionHandler(options: {
  enabled?: boolean; now: () => number; adapters: LocalMemoryPersistenceAdapters;
}) {
  if (process.env.NODE_ENV !== 'test' || options.enabled !== true) return null;
  return async (request: Request, operation: LocalMemoryOperation, input: unknown) => {
    const principal = await options.adapters.resolvePrincipal(request);
    if (principal.role !== 'customer' || principal.orgId !== 'northline' || principal.actorId !== principal.customerId
      || principal.customerId !== operation.principal.customerId || !Number.isSafeInteger(principal.expiresAt)
      || principal.expiresAt <= options.now()) throw new AppError('UNAUTHORIZED', 'A current matching customer session is required.');
    const parsed = readInput.safeParse(input);
    if (!parsed.success) throw new AppError('INVALID_INPUT', 'A bounded task projection request is required.');
    if (parsed.data.taskId !== operation.taskId) throw new AppError('UNAUTHORIZED', 'This task is outside the current operation.');
    const flow = createPersistedLocalMemoryQueueFlow({ ...options, request, enabled: true })!;
    const projection = await flow.project(operation);
    if (projection.version !== parsed.data.expectedVersion) throw new AppError('CONFLICT', 'The task version changed; refresh the current task.');
    return projection;
  };
}
