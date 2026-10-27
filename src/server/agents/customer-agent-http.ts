import { z } from 'zod';
import type { Principal } from '../auth';
import { isDbConfigured } from '../db';
import { AppError } from '../errors';
import { handle } from '../http';
import { getCustomer } from '../repositories/reads';
import { idempotencyKey } from '../validation';
import * as agents from './customer-agent';

export const keyInput = z.object({ idempotencyKey }).strict();
export const memoryConsentInput = z.object({ purpose: z.literal('recommendations'),
  expiresInSeconds: z.number().int().min(60).max(2_592_000), idempotencyKey }).strict();
export const memoryInput = z.object({ consentId: z.uuid(), key: z.enum(['preferred_styles', 'preferred_colors']),
  value: z.array(z.string().trim().min(1).max(32)).max(8), supersedesId: z.uuid().optional(), idempotencyKey }).strict();
export const taskInput = z.object({ kind: z.literal('prepare_recommendations'), idempotencyKey }).strict();
export const transitionInput = z.object({ expectedVersion: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();
export type TaskRouteContext = { params: Promise<{ id: string }> };

export async function routeId(context: TaskRouteContext): Promise<string> {
  return z.uuid().parse((await context.params).id);
}

export function customerAgentRequest<T>(request: Request, action: (principal: Principal) => Promise<T>, mutation = false) {
  return handle(request, async principal => {
    if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Customer agents require the configured demo database.');
    return action(principal);
  }, { role: 'customer', mutation });
}

export function agentView(agent: agents.CustomerAgent) {
  if (agent.status !== 'active') throw new AppError('UNAUTHORIZED', 'This customer agent is unavailable.');
  return { id: agent.id, customerId: agent.customerId, status: 'active' as const, createdAt: agent.createdAt };
}

export function memoryView(memory: agents.CustomerAgentMemory | agents.CustomerAgentMemoryReceipt) {
  return {
    id: memory.id, agentId: memory.agentId, key: memory.key, value: memory.value,
    revision: memory.revision, consentId: memory.consentId, provenance: memory.provenance,
    ...(memory.supersedesId ? { supersedesId: memory.supersedesId } : {}), createdAt: memory.createdAt,
  };
}

export function consentView(consent: agents.CustomerAgentMemoryConsent | agents.CustomerAgentMemoryRevocation) {
  return { id: consent.id, agentId: consent.agentId, purpose: consent.purpose, expiresAt: consent.expiresAt,
    ...('revokedAt' in consent ? { revokedAt: consent.revokedAt } : {}) };
}

export function taskView(task: agents.CustomerAgentTask) {
  if (!task.checkpoint) throw new AppError('INTERNAL_ERROR', 'The stored task checkpoint is unavailable.');
  return {
    id: task.id, agentId: task.agentId, customerId: task.customerId, kind: task.kind,
    state: task.state, version: task.version,
    checkpoint: { step: task.checkpoint.step, brainRevision: task.checkpoint.brainRevision,
      ...(task.checkpoint.proposals ? { proposals: task.checkpoint.proposals } : {}) },
    createdAt: task.createdAt, updatedAt: task.updatedAt,
  };
}

export async function brainView(principal: Principal) {
  const brain = await agents.getBrain(principal);
  const profile = await getCustomer(brain.agent.customerId);
  if (!profile?.consented) throw new AppError('UNAUTHORIZED', 'The customer profile is unavailable.');
  return { agent: agentView(brain.agent), profile,
    memories: brain.memories.map(memoryView), revision: brain.agent.brainRevision };
}
