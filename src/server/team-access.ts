import { z } from 'zod';
import type { DisableTeamAccessInput, DisableTeamAccessReceipt, TeamAccessRoster } from '../contracts/team-access';
import type { Principal } from './auth';
import { isSupabaseAuthMode } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';

const actorId = z.string().trim().min(1).max(120);
const version = z.number().int().positive().max(2_147_483_647);
const idempotencyKey = z.string().trim().min(8).max(160);
const disableInput = z.object({ actorId, expectedVersion: version, idempotencyKey }).strict();
const timestamp = z.string().datetime({ offset: true });
const member = z.object({
  actorId: z.enum(['operator_demo', 'manager_demo']),
  role: z.enum(['operator', 'manager']),
  enabled: z.boolean(),
  version,
  createdAt: timestamp,
  disabledAt: timestamp.nullable(),
}).strict().superRefine((value, context) => {
  const expectedRole = value.actorId === 'operator_demo' ? 'operator' : 'manager';
  if (value.role !== expectedRole) context.addIssue({ code: 'custom', message: 'The team member role is invalid.' });
});
const roster = z.object({
  asOf: timestamp,
  items: z.array(member).max(2),
  scope: z.literal('single_workspace'),
  mode: z.literal('hosted'),
}).strict().superRefine((value, context) => {
  if (new Set(value.items.map(item => item.actorId)).size !== value.items.length) context.addIssue({ code: 'custom', message: 'The team roster contains a duplicate actor.' });
});
const receipt = z.object({
  id: z.uuid(),
  actorId: z.literal('operator_demo'),
  enabled: z.literal(false),
  version,
  disabledAt: timestamp,
  disabledBy: z.literal('manager_demo'),
  replayed: z.boolean(),
}).strict();

function requireHostedManager(principal: Principal): void {
  if (!isSupabaseAuthMode() || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Team access review requires hosted authentication and the configured database.');
  }
  if (!principal || principal.orgId !== ORG_ID || principal.actorId !== 'manager_demo' || principal.role !== 'manager' || principal.customerId) {
    throw new AppError('UNAUTHORIZED', 'Only the hosted workspace Manager may review team access.');
  }
}

function verified<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', message);
  return parsed.data;
}

export async function getTeamAccess(principal: Principal): Promise<TeamAccessRoster> {
  requireHostedManager(principal);
  return verified(roster, await rpc<unknown>('ambassadors_team_access_roster', { p_org: ORG_ID, p_actor: principal.actorId }), 'The team access roster could not be verified.');
}

export async function disableTeamAccess(principal: Principal, raw: unknown): Promise<DisableTeamAccessReceipt> {
  requireHostedManager(principal);
  const input: DisableTeamAccessInput = disableInput.parse(raw);
  const result = verified(receipt, await rpc<unknown>('ambassadors_team_access_disable', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_target_actor: input.actorId,
    p_expected_version: input.expectedVersion,
    p_key: input.idempotencyKey,
  }), 'The team access change could not be verified.');
  if (result.actorId !== input.actorId || result.disabledBy !== principal.actorId || result.version !== input.expectedVersion + 1) {
    throw new AppError('INTERNAL_ERROR', 'The team access change identity could not be verified.');
  }
  return result;
}

export { disableInput as teamAccessDisableInput };
