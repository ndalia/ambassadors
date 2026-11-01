import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { body } from '../http';
import { getCustomer } from '../repositories/reads';
import { isSupabaseAuthMode } from '../auth';
import * as agents from './customer-agent';
import { agentView, brainView, keyInput, taskInput, taskView, transitionInput } from './customer-agent-http';
import { getCustomerOutreach } from './customer-outreach';
import { generateTaskReasoning, getTaskReasoning } from './task-reasoning';
import { buildTaskSurface, taskActionInput, validateTaskAction } from '../protocols/a2ui/task-surface';
import { createLocalOutreachTelegramService } from '../notifications/local-outreach-telegram';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function staffCustomerPrincipal(staff: Principal, customerId: string): Promise<Principal> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Staff agent actions require the demo database.');
  if (!staff || staff.orgId !== ORG_ID || !['operator', 'manager'].includes(staff.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required.');
  const customer = await getCustomer(customerId);
  if (!customer?.consented) throw new AppError('NOT_FOUND', 'The selected customer profile is unavailable.');
  return { actorId: customer.id, customerId: customer.id, role: 'customer', orgId: ORG_ID, expiresAt: staff.expiresAt };
}

async function audit(staff: Principal, customer: Principal, path: string[], input: { idempotencyKey: string }, taskId?: string) {
  const normalized = JSON.parse(JSON.stringify(input));
  if (path.at(-1) === 'actions' && normalized.message?.action) delete normalized.message.action.timestamp;
  await rpc('ambassadors_local_staff_agent_audit', { p_org: ORG_ID, p_staff: staff.actorId, p_customer: customer.customerId,
    p_task: taskId ?? null, p_action: path.join('/'), p_key: digest(`${staff.actorId}:${customer.customerId}:${path.join('/')}:${input.idempotencyKey}`), p_request: normalized });
}

export async function staffAgentRequest(request: Request, staff: Principal, customerId: string, path: string[]) {
  if (isSupabaseAuthMode()) throw new AppError('NOT_CONFIGURED', 'The trusted local staff-agent proxy is disabled in the hosted workspace. Use the source-grounded relationship workspace.');
  const principal = await staffCustomerPrincipal(staff, customerId);
  const suffix = path.join('/');
  if (request.method === 'GET') {
    if (suffix === 'brain') return brainView(principal);
    const taskId = z.uuid().parse(path[1]);
    if (path[0] !== 'tasks') throw new AppError('NOT_FOUND', 'Agent endpoint not found.');
    if (path.length === 2) return taskView(await agents.getTask(principal, taskId));
    if (suffix.endsWith('/surface') && path.length === 3) return buildTaskSurface(await agents.getTask(principal, taskId));
    if (suffix.endsWith('/reasoning') && path.length === 3) return getTaskReasoning(principal, taskId);
    if (suffix.endsWith('/outreach') && path.length === 3) return getCustomerOutreach(principal, taskId);
    if (path[2] === 'outreach' && path[3] === 'telegram' && path.length === 5) {
      const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal });
      if (path[4] === 'preview') return telegram.getPreview(request, taskId);
      if (path[4] === 'delivery') {
        const query = new URL(request.url).searchParams;
        if (query.size !== 1 || query.getAll('receiptId').length !== 1) throw new AppError('INVALID_INPUT', 'One message receipt ID is required.');
        return telegram.pollReceipt(request, taskId, z.uuid().parse(query.get('receiptId')));
      }
    }
  }
  if (request.method === 'POST') {
    if (suffix === 'run') {
      const input = await body(request, keyInput);
      await audit(staff, principal, path, input);
      const key = digest(`${staff.actorId}:${customerId}:${input.idempotencyKey}`);
      await agents.bootstrap(principal, `staff-bootstrap-${key}`);
      let task = await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: `staff-task-${key}` });
      for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
        task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `staff-advance-${step}-${key}` });
      }
      await audit(staff, principal, ['run_result'], input, task.id);
      return taskView(task);
    }
    if (suffix === 'bootstrap') {
      const input = await body(request, keyInput); await audit(staff, principal, path, input);
      return agentView(await agents.bootstrap(principal, input.idempotencyKey));
    }
    if (suffix === 'tasks') {
      const input = await body(request, taskInput); await audit(staff, principal, path, input);
      return taskView(await agents.createTask(principal, input));
    }
    const taskId = z.uuid().parse(path[1]);
    if (path[0] !== 'tasks') throw new AppError('NOT_FOUND', 'Agent endpoint not found.');
    if (['advance', 'cancel', 'reasoning'].includes(path[2]) && path.length === 3) {
      const input = await body(request, transitionInput); await audit(staff, principal, path, input, taskId);
      if (path[2] === 'reasoning') return generateTaskReasoning(principal, taskId, input);
      return taskView(await (path[2] === 'advance' ? agents.advanceTask : agents.cancelTask)(principal, taskId, input));
    }
    if (path[2] === 'actions' && path.length === 3) {
      const input = await body(request, taskActionInput); await audit(staff, principal, path, input, taskId);
      const action = validateTaskAction(input, await agents.getTask(principal, taskId)).message.action;
      return taskView(await (action.name === 'resume_task' ? agents.advanceTask : agents.cancelTask)(principal, taskId,
        { expectedVersion: action.context.expectedVersion, idempotencyKey: input.idempotencyKey }));
    }
    if (path[2] === 'outreach' && path[3] === 'telegram' && path[4] === 'send' && path.length === 5) {
      const input = await body(request, transitionInput); await audit(staff, principal, path, input, taskId);
      const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal });
      return telegram.send(request, taskId, input);
    }
  }
  throw new AppError('NOT_FOUND', 'Agent endpoint not found.');
}
