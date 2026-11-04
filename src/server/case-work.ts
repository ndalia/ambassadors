import { z } from 'zod';
import type {
  CaseWorkAction,
  CaseWorkAuditEntry,
  CaseWorkClaimInput,
  CaseWorkHandoffInput,
  CaseWorkMutation,
  CaseWorkMutationReceipt,
  CaseWorkNoteInput,
  CaseWorkSeverity,
  CaseWorkStaff,
  CaseWorkTriageInput,
  CaseWorkWorkspace,
} from '../contracts/case-work';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';

const uuid = z.uuid();
const timestamp = z.string().datetime({ offset: true });
const key = z.string().trim().min(8).max(160);
const severity = z.enum(['low', 'normal', 'high', 'urgent']);
const action = z.enum(['claim', 'handoff', 'note', 'triage']);
const staffRole = z.enum(['operator', 'manager']);

const staffSchema = z.object({ actorId: z.string().min(1).max(120), role: staffRole }).strict();
const auditSchema = z.object({
  id: uuid,
  caseId: uuid,
  revision: z.number().int().positive(),
  action,
  actorId: z.string().min(1).max(120),
  targetActorId: z.string().min(1).max(120).nullable(),
  severity: severity.nullable(),
  dueAt: timestamp.nullable(),
  note: z.string().min(1).max(2000).nullable(),
  createdAt: timestamp,
}).strict();
const rawWorkspaceSchema = z.object({
  asOf: timestamp,
  caseId: uuid,
  state: z.enum(['pending', 'in_progress', 'resolved']),
  revision: z.number().int().nonnegative(),
  severity,
  dueAt: timestamp.nullable(),
  assignee: staffSchema.nullable(),
  staff: z.array(staffSchema).min(1).max(10),
  audit: z.array(auditSchema).max(50),
  auditCount: z.number().int().nonnegative(),
  nextCursor: uuid.nullable(),
}).strict();
const receiptSchema = z.object({
  id: uuid,
  action,
  caseId: uuid,
  actorId: z.string().min(1).max(120),
  version: z.number().int().positive(),
  idempotencyKey: key,
  createdAt: timestamp,
}).strict();
const mutationSchema = z.object({ receipt: receiptSchema, workspace: rawWorkspaceSchema }).strict();

const handoffInput = z.object({
  targetActorId: z.string().trim().min(1).max(120).nullable(),
  expectedActorId: z.string().trim().min(1).max(120),
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: key,
}).strict();
const noteInput = z.object({
  note: z.string().trim().min(1).max(2000),
  expectedActorId: z.string().trim().min(1).max(120),
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: key,
}).strict();
const triageInput = z.object({
  severity,
  dueAt: timestamp.nullable(),
  expectedActorId: z.string().trim().min(1).max(120),
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: key,
}).strict();

function access(principal: Principal): void {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Configure the isolated demo database before managing case work.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) {
    throw new AppError('UNAUTHORIZED', 'A staff session is required.');
  }
}

function checked<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', message);
  return parsed.data;
}

function checkActor(principal: Principal, expectedActorId: string): void {
  if (principal.actorId !== expectedActorId) {
    throw new AppError('UNAUTHORIZED', 'The signed-in role changed. Switch back to the original role before retrying.', { reason: 'WORKSPACE_ACTOR_CHANGED' });
  }
}

function decodeCursor(value: string | null, caseId: string): string | null {
  if (value === null) return null;
  if (!value || value.length > 300 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new AppError('INVALID_INPUT', 'Use a cursor from the same case work view.');
  }
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (Object.keys(decoded).sort().join(',') !== 'auditId,caseId,v' || decoded.v !== 1
      || decoded.caseId !== caseId || typeof decoded.auditId !== 'string' || !uuid.safeParse(decoded.auditId).success) throw new Error('invalid cursor');
    return decoded.auditId;
  } catch {
    throw new AppError('INVALID_INPUT', 'Use a cursor from the same case work view.');
  }
}

function encodeCursor(caseId: string, auditId: string | null): string | null {
  return auditId === null ? null : Buffer.from(JSON.stringify({ v: 1, caseId, auditId }), 'utf8').toString('base64url');
}

function mapWorkspace(caseId: string, value: unknown): CaseWorkWorkspace {
  const workspace = checked(rawWorkspaceSchema, value, 'The case work workspace could not be verified.');
  if (workspace.caseId !== caseId || workspace.audit.some(item => item.caseId !== caseId) || workspace.auditCount < workspace.audit.length) {
    throw new AppError('INTERNAL_ERROR', 'The case work workspace did not match the requested case.');
  }
  return { ...workspace, nextCursor: encodeCursor(caseId, workspace.nextCursor) };
}

function mapMutation(principal: Principal, caseId: string, mutation: unknown, input: { action: CaseWorkAction; idempotencyKey: string }): CaseWorkMutation {
  const value = checked(mutationSchema, mutation, 'The case work receipt could not be verified.');
  const workspace = mapWorkspace(caseId, value.workspace);
  const receipt: CaseWorkMutationReceipt = value.receipt;
  if (receipt.caseId !== caseId || receipt.actorId !== principal.actorId || receipt.action !== input.action
    || receipt.idempotencyKey !== input.idempotencyKey || receipt.version !== workspace.revision) {
    throw new AppError('INTERNAL_ERROR', 'The case work receipt did not match the submitted action.');
  }
  return { receipt, workspace };
}

export function parseCaseWorkPage(request: Request): { limit: number; cursor: string | null } {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(name => !['limit', 'cursor'].includes(name) || params.getAll(name).length !== 1)) {
    throw new AppError('INVALID_INPUT', 'Case work page filters are invalid.');
  }
  const rawLimit = params.get('limit') ?? '20';
  if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) {
    throw new AppError('INVALID_INPUT', 'The case work page size is invalid.');
  }
  const cursor = params.get('cursor');
  if (cursor !== null && (!cursor || cursor.length > 300 || !/^[A-Za-z0-9_-]+$/.test(cursor))) {
    throw new AppError('INVALID_INPUT', 'The case work cursor is invalid.');
  }
  return { limit: Number(rawLimit), cursor };
}

export async function getCaseWork(principal: Principal, caseId: string, page: { limit: number; cursor: string | null }): Promise<CaseWorkWorkspace> {
  access(principal);
  if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 50 || page.cursor !== null && (typeof page.cursor !== 'string' || page.cursor.length > 300)) {
    throw new AppError('INVALID_INPUT', 'The case work page is invalid.');
  }
  const id = uuid.parse(caseId);
  const cursor = decodeCursor(page.cursor, id);
  const raw = await rpc<unknown>('ambassadors_case_work_get', {
    p_org: ORG_ID, p_actor: principal.actorId, p_case: id, p_limit: page.limit, p_cursor: cursor,
  });
  return mapWorkspace(id, raw);
}

export async function claimCaseWork(principal: Principal, caseId: string, rawInput: unknown): Promise<CaseWorkMutation> {
  access(principal);
  const id = uuid.parse(caseId);
  const input: CaseWorkClaimInput = z.object({ expectedActorId: z.string().trim().min(1).max(120), expectedVersion: z.number().int().nonnegative(), idempotencyKey: key }).strict().parse(rawInput);
  checkActor(principal, input.expectedActorId);
  const result = await rpc<unknown>('ambassadors_case_work_claim', { p_org: ORG_ID, p_actor: principal.actorId, p_case: id, p_expected_revision: input.expectedVersion, p_key: input.idempotencyKey });
  return mapMutation(principal, id, result, { action: 'claim', idempotencyKey: input.idempotencyKey });
}

export async function handoffCaseWork(principal: Principal, caseId: string, rawInput: unknown): Promise<CaseWorkMutation> {
  access(principal);
  const id = uuid.parse(caseId);
  const input: CaseWorkHandoffInput = handoffInput.parse(rawInput);
  checkActor(principal, input.expectedActorId);
  const result = await rpc<unknown>('ambassadors_case_work_handoff', { p_org: ORG_ID, p_actor: principal.actorId, p_case: id, p_target_actor: input.targetActorId, p_expected_revision: input.expectedVersion, p_key: input.idempotencyKey });
  return mapMutation(principal, id, result, { action: 'handoff', idempotencyKey: input.idempotencyKey });
}

export async function noteCaseWork(principal: Principal, caseId: string, rawInput: unknown): Promise<CaseWorkMutation> {
  access(principal);
  const id = uuid.parse(caseId);
  const input: CaseWorkNoteInput = noteInput.parse(rawInput);
  checkActor(principal, input.expectedActorId);
  const result = await rpc<unknown>('ambassadors_case_work_note', { p_org: ORG_ID, p_actor: principal.actorId, p_case: id, p_note: input.note, p_expected_revision: input.expectedVersion, p_key: input.idempotencyKey });
  return mapMutation(principal, id, result, { action: 'note', idempotencyKey: input.idempotencyKey });
}

export async function triageCaseWork(principal: Principal, caseId: string, rawInput: unknown): Promise<CaseWorkMutation> {
  access(principal);
  const id = uuid.parse(caseId);
  const input: CaseWorkTriageInput = triageInput.parse(rawInput);
  checkActor(principal, input.expectedActorId);
  const result = await rpc<unknown>('ambassadors_case_work_triage', { p_org: ORG_ID, p_actor: principal.actorId, p_case: id, p_severity: input.severity, p_due_at: input.dueAt, p_expected_revision: input.expectedVersion, p_key: input.idempotencyKey });
  return mapMutation(principal, id, result, { action: 'triage', idempotencyKey: input.idempotencyKey });
}

export type { CaseWorkAuditEntry, CaseWorkSeverity, CaseWorkStaff };
