import { z } from 'zod';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { id, idempotencyKey } from './validation';
import { operationalRuntimeEnabled } from './runtime';
import type { Page } from '../contracts/pagination';
import type {
  ActivePlaybookVersion,
  PlaybookEvaluation,
  PlaybookRollbackTarget,
  PlaybookRollbackTargetsPage,
  PlaybookRollout,
  PlaybookRolloutAudit,
  PlaybookRolloutInput,
  PlaybookRolloutReceipt,
  PlaybookVersionDetail,
} from '../contracts/playbook-rollout';

const uuid = z.uuid();
const timestamp = z.string().datetime({ offset: true });
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const postgresPositive = z.number().int().positive().max(2_147_483_647);
const nonnegative = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const rolloutState = z.enum(['staged', 'active', 'paused', 'rolled_back']);

type AuditCursor = { createdAt: string; id: string };
type TargetCursor = { revision: number; id: string };

export type PlaybookVersionPageQuery = {
  limit: number;
  cursor: string | null;
  scope: string;
  after: AuditCursor | null;
};

export type PlaybookRollbackTargetsPageQuery = {
  limit: number;
  cursor: string | null;
  scope: string;
  after: TargetCursor | null;
};

const playbookSchema = z.object({
  id: uuid,
  code: id,
  status: z.enum(['proposed', 'approved', 'rejected']),
  description: z.string(),
  constraints: z.object({
    maxOrderValueCents: nonnegative,
    storeStockGte: nonnegative,
    customerConsentRequired: z.boolean(),
  }).strict(),
  approvedBy: id.nullable().optional(),
  sourceCaseId: z.string().max(120),
  enabled: z.boolean(),
}).strict();

const evaluationSchema = z.object({
  id: uuid,
  policyDigest: digest,
  vectorSet: z.literal('store-transfer-v1'),
  status: z.enum(['passed', 'failed']),
  vectors: z.array(z.object({
    name: id,
    expectedAllowed: z.boolean(),
    actualAllowed: z.boolean(),
    passed: z.boolean(),
  }).strict()).length(6),
  evaluatedBy: id,
  createdAt: timestamp,
}).strict();

const rolloutSchema = z.object({
  id: uuid,
  playbookId: uuid,
  playbookRevision: postgresPositive,
  version: postgresPositive,
  state: rolloutState,
  evaluationId: uuid,
  policyDigest: digest,
  updatedAt: timestamp,
  updatedBy: id,
}).strict();

const activeVersionSchema = z.object({ playbookId: uuid, revision: postgresPositive, rolloutId: uuid }).strict();
const auditSchema = z.object({
  id: uuid,
  action: z.enum(['stage', 'activate', 'pause', 'rollback']),
  actorId: id,
  rolloutVersion: postgresPositive,
  fromState: rolloutState.nullable(),
  toState: rolloutState,
  targetPlaybookId: uuid.nullable(),
  createdAt: timestamp,
}).strict();
const rawAuditCursorSchema = z.object({ createdAt: timestamp, id: uuid }).strict().nullable();
const rawTargetCursorSchema = z.object({ revision: postgresPositive, id: uuid }).strict().nullable();
const rawPageSchema = z.object({
  asOf: timestamp,
  playbook: playbookSchema,
  revision: postgresPositive,
  policyDigest: digest,
  evaluation: evaluationSchema.nullable(),
  rollout: rolloutSchema.nullable(),
  activeVersion: activeVersionSchema.nullable(),
  audit: z.object({ items: z.array(auditSchema).max(50), total: nonnegative, nextCursor: rawAuditCursorSchema, limit: positive }).strict(),
}).strict();
const targetSchema = z.object({ playbookId: uuid, revision: postgresPositive, rolloutVersion: postgresPositive, policyDigest: digest }).strict();
const rawTargetsSchema = z.object({
  asOf: timestamp,
  playbookId: uuid,
  targets: z.object({ items: z.array(targetSchema).max(50), total: nonnegative, nextCursor: rawTargetCursorSchema, limit: positive }).strict(),
}).strict();

const commonInput = {
  expectedActorId: id,
  expectedVersion: postgresPositive,
  policyDigest: digest,
  idempotencyKey,
};
export const playbookRolloutInput = z.discriminatedUnion('action', [
  z.object({ ...commonInput, action: z.literal('activate'), targetPlaybookId: z.never().optional() }).strict(),
  z.object({ ...commonInput, action: z.literal('pause'), targetPlaybookId: z.never().optional() }).strict(),
  z.object({ ...commonInput, action: z.literal('rollback'), targetPlaybookId: uuid }).strict(),
]);

function unavailable(): never {
  throw new AppError('NOT_CONFIGURED', 'Playbook rollout requires the configured database.');
}

function staff(principal: Principal, manager = false): void {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) unavailable();
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)
    || manager && principal.role !== 'manager') {
    throw new AppError('UNAUTHORIZED', manager ? 'A manager session is required.' : 'A staff session is required.');
  }
}

function invalid(message = 'Playbook rollout page parameters are invalid.'): never {
  throw new AppError('INVALID_INPUT', message);
}

function internal(): never {
  throw new AppError('INTERNAL_ERROR', 'The playbook rollout response could not be verified.');
}

function versionScope(playbookId: string): string {
  return JSON.stringify([ORG_ID, 'playbook-version', playbookId]);
}

function targetScope(playbookId: string): string {
  return JSON.stringify([ORG_ID, 'playbook-rollback-targets', playbookId]);
}

function decodeCursor(value: string | null, scope: string, kind: 'audit' | 'target'): AuditCursor | TargetCursor | null {
  if (value === null) return null;
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) invalid('The playbook rollout cursor is invalid.');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1 || decoded.scope !== scope
      || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) throw new Error('invalid cursor');
    const after = decoded.after as Record<string, unknown>;
    if (kind === 'audit') {
      if (Object.keys(after).sort().join(',') !== 'createdAt,id' || typeof after.createdAt !== 'string'
        || !timestamp.safeParse(after.createdAt).success || typeof after.id !== 'string' || !uuid.safeParse(after.id).success) throw new Error('invalid cursor');
      return { createdAt: after.createdAt, id: after.id };
    }
    if (Object.keys(after).sort().join(',') !== 'id,revision' || !Number.isSafeInteger(after.revision) || Number(after.revision) < 1 || Number(after.revision) > 2_147_483_647
      || typeof after.id !== 'string' || !uuid.safeParse(after.id).success) throw new Error('invalid cursor');
    return { revision: Number(after.revision), id: after.id };
  } catch {
    invalid('The playbook rollout cursor is invalid.');
  }
}

function encodeCursor(scope: string, after: AuditCursor | TargetCursor | null): string | null {
  return after === null ? null : Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}

function parseLimit(request: Request, message: string): number {
  const raw = new URL(request.url).searchParams.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(raw) || Number(raw) > 50) invalid(message);
  return Number(raw);
}

function parseQueryBase(request: Request, playbookId: string, kind: 'audit' | 'target') {
  if (!uuid.safeParse(playbookId).success) invalid('The playbook ID is invalid.');
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) invalid();
  const limit = parseLimit(request, kind === 'audit' ? 'Playbook version pages accept a limit from 1 to 50.' : 'Rollback target pages accept a limit from 1 to 50.');
  const scope = kind === 'audit' ? versionScope(playbookId) : targetScope(playbookId);
  const cursor = params.get('cursor');
  const after = decodeCursor(cursor, scope, kind);
  return { limit, cursor, scope, after };
}

export function parsePlaybookVersionPage(request: Request, playbookId: string): PlaybookVersionPageQuery {
  return parseQueryBase(request, playbookId, 'audit') as PlaybookVersionPageQuery;
}

export function parsePlaybookRollbackTargetsPage(request: Request, playbookId: string): PlaybookRollbackTargetsPageQuery {
  return parseQueryBase(request, playbookId, 'target') as PlaybookRollbackTargetsPageQuery;
}

function sameCursor(left: AuditCursor | TargetCursor | null, right: AuditCursor | TargetCursor | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function checkedQuery(query: PlaybookVersionPageQuery | PlaybookRollbackTargetsPageQuery, playbookId: string, kind: 'audit' | 'target') {
  if (!query || !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50 || typeof query.scope !== 'string'
    || query.cursor !== null && typeof query.cursor !== 'string') invalid();
  const parsed = parseQueryBase(new Request(`http://localhost/?limit=${query.limit}${query.cursor === null ? '' : `&cursor=${encodeURIComponent(query.cursor)}`}`), playbookId, kind);
  if (query.scope !== parsed.scope || !sameCursor(query.after, parsed.after)) invalid('The playbook rollout page scope is invalid.');
  return parsed;
}

// PostgreSQL timestamps retain microseconds; comparison must not round through Date.
function instant(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+(?=Z|[+-]\d\d:\d\d$)/, ''))) * BigInt(1_000_000)
    + BigInt(fraction.padEnd(9, '0').slice(0, 9));
}

function compareAudit(left: AuditCursor, right: AuditCursor): number {
  const time = instant(left.createdAt); const other = instant(right.createdAt);
  return time < other ? -1 : time > other ? 1 : left.id.toLowerCase() < right.id.toLowerCase() ? -1 : left.id.toLowerCase() > right.id.toLowerCase() ? 1 : 0;
}

function compareTarget(left: TargetCursor, right: TargetCursor): number {
  return left.revision < right.revision ? -1 : left.revision > right.revision ? 1
    : left.id.toLowerCase() < right.id.toLowerCase() ? -1 : left.id.toLowerCase() > right.id.toLowerCase() ? 1 : 0;
}

function verifyAuditPage(raw: unknown, playbookId: string, query: PlaybookVersionPageQuery): z.infer<typeof rawPageSchema> {
  const parsed = rawPageSchema.safeParse(raw);
  if (!parsed.success || parsed.data.playbook.id !== playbookId || parsed.data.audit.limit !== query.limit
    || parsed.data.audit.items.length > query.limit || parsed.data.audit.total < parsed.data.audit.items.length
    || !query.after && parsed.data.audit.items.length !== Math.min(parsed.data.audit.total, query.limit)
    || parsed.data.audit.nextCursor && parsed.data.audit.items.length !== query.limit) internal();
  const page = parsed.data;
  if (page.evaluation && page.evaluation.policyDigest !== page.policyDigest) internal();
  if (page.rollout && (page.rollout.playbookId !== playbookId || page.rollout.playbookRevision !== page.revision
    || page.rollout.policyDigest !== page.policyDigest || !page.evaluation || page.rollout.evaluationId !== page.evaluation.id
    || page.rollout.state === 'active' && page.evaluation.status !== 'passed'
    || instant(page.rollout.updatedAt) > instant(page.asOf))) internal();
  if (page.evaluation && instant(page.evaluation.createdAt) > instant(page.asOf)) internal();
  const previous = query.after;
  for (const [index, item] of page.audit.items.entries()) {
    const current = { createdAt: item.createdAt, id: item.id };
    if (instant(item.createdAt) > instant(page.asOf) || previous && compareAudit(current, previous) >= 0
      || index > 0 && compareAudit(current, { createdAt: page.audit.items[index - 1]!.createdAt, id: page.audit.items[index - 1]!.id }) >= 0) internal();
    const expectedState = item.action === 'stage' ? 'staged' : item.action === 'activate' ? 'active' : item.action === 'pause' ? 'paused' : null;
    const validRollback = item.action === 'rollback'
      && ((item.toState === 'rolled_back' && item.targetPlaybookId !== null && item.targetPlaybookId !== playbookId)
        || (item.toState === 'active' && item.targetPlaybookId === playbookId));
    if (item.action === 'rollback' ? !validRollback : item.toState !== expectedState || item.action === 'stage' && item.fromState !== null) internal();
  }
  if (page.audit.nextCursor) {
    const last = page.audit.items.at(-1);
    if (!last || compareAudit(page.audit.nextCursor, { createdAt: last.createdAt, id: last.id }) !== 0) internal();
  }
  return page;
}

function verifyTargetsPage(raw: unknown, playbookId: string, query: PlaybookRollbackTargetsPageQuery): z.infer<typeof rawTargetsSchema> {
  const parsed = rawTargetsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.playbookId !== playbookId || parsed.data.targets.limit !== query.limit
    || parsed.data.targets.items.length > query.limit || parsed.data.targets.total < parsed.data.targets.items.length
    || !query.after && parsed.data.targets.items.length !== Math.min(parsed.data.targets.total, query.limit)
    || parsed.data.targets.nextCursor && parsed.data.targets.items.length !== query.limit) internal();
  const page = parsed.data; const previous = query.after;
  for (const [index, item] of page.targets.items.entries()) {
    const current = { revision: item.revision, id: item.playbookId };
    if (previous && compareTarget(current, previous) >= 0
      || index > 0 && compareTarget(current, { revision: page.targets.items[index - 1]!.revision, id: page.targets.items[index - 1]!.playbookId }) >= 0) internal();
  }
  if (page.targets.nextCursor) {
    const last = page.targets.items.at(-1);
    if (!last || compareTarget(page.targets.nextCursor, { revision: last.revision, id: last.playbookId }) !== 0) internal();
  }
  return page;
}

function normalizePlaybook(value: z.infer<typeof playbookSchema>): PlaybookVersionDetail['playbook'] {
  const { approvedBy, ...rest } = value;
  return approvedBy ? { ...rest, approvedBy } : rest;
}

function normalizeDetail(raw: z.infer<typeof rawPageSchema>): PlaybookVersionDetail {
  return {
    asOf: raw.asOf,
    playbook: normalizePlaybook(raw.playbook),
    revision: raw.revision,
    policyDigest: raw.policyDigest,
    evaluation: raw.evaluation as PlaybookEvaluation | null,
    rollout: raw.rollout as PlaybookRollout | null,
    activeVersion: raw.activeVersion as ActivePlaybookVersion | null,
    audit: {
      items: raw.audit.items as PlaybookRolloutAudit[],
      total: raw.audit.total,
      nextCursor: encodeCursor(versionScope(raw.playbook.id), raw.audit.nextCursor),
      limit: raw.audit.limit,
    },
  };
}

export async function getPlaybookVersionPage(principal: Principal, playbookId: string, query: PlaybookVersionPageQuery): Promise<PlaybookVersionDetail> {
  staff(principal);
  const parsedId = uuid.safeParse(playbookId);
  if (!parsedId.success) invalid('The playbook ID is invalid.');
  const id = parsedId.data;
  const page = checkedQuery(query, id, 'audit') as PlaybookVersionPageQuery;
  const after = page.after;
  const raw = verifyAuditPage(await rpc<unknown>('ambassadors_playbook_version_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_playbook: id,
    p_limit: page.limit,
    p_after_at: after?.createdAt ?? null,
    p_after_id: after?.id ?? null,
  }), id, page);
  return normalizeDetail(raw);
}

export async function getPlaybookRollbackTargetsPage(principal: Principal, playbookId: string, query: PlaybookRollbackTargetsPageQuery): Promise<PlaybookRollbackTargetsPage> {
  staff(principal);
  const parsedId = uuid.safeParse(playbookId);
  if (!parsedId.success) invalid('The playbook ID is invalid.');
  const id = parsedId.data;
  const page = checkedQuery(query, id, 'target') as PlaybookRollbackTargetsPageQuery;
  const after = page.after;
  const raw = verifyTargetsPage(await rpc<unknown>('ambassadors_playbook_rollback_targets_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_playbook: id,
    p_limit: page.limit,
    p_after_revision: after?.revision ?? null,
    p_after_id: after?.id ?? null,
  }), id, page);
  return {
    asOf: raw.asOf,
    playbookId: raw.playbookId,
    targets: {
      items: raw.targets.items as PlaybookRollbackTarget[],
      total: raw.targets.total,
      nextCursor: encodeCursor(targetScope(id), raw.targets.nextCursor),
      limit: raw.targets.limit,
    },
  };
}

const receiptSchema = z.object({
  id: uuid,
  playbookId: uuid,
  action: z.enum(['activate', 'pause', 'rollback']),
  rollout: rolloutSchema,
  activeVersion: activeVersionSchema.nullable(),
  createdAt: timestamp,
}).strict();

function verifyReceipt(raw: unknown, playbookId: string, input: PlaybookRolloutInput): PlaybookRolloutReceipt {
  const parsed = receiptSchema.safeParse(raw);
  if (!parsed.success || parsed.data.playbookId !== playbookId || parsed.data.action !== input.action
    || parsed.data.rollout.playbookId !== playbookId || parsed.data.rollout.policyDigest.length !== 64) internal();
  const expectedState = input.action === 'activate' ? 'active' : input.action === 'pause' ? 'paused' : 'rolled_back';
  if (parsed.data.rollout.state !== expectedState || parsed.data.rollout.policyDigest !== input.policyDigest
    || parsed.data.rollout.version !== input.expectedVersion + 1 || parsed.data.rollout.updatedBy !== input.expectedActorId) internal();
  if (input.action === 'activate' && (parsed.data.activeVersion?.playbookId !== playbookId
    || parsed.data.activeVersion.revision !== parsed.data.rollout.playbookRevision
    || parsed.data.activeVersion.rolloutId !== parsed.data.rollout.id)) internal();
  if (input.action === 'pause' && parsed.data.activeVersion !== null) internal();
  if (input.action === 'rollback' && parsed.data.activeVersion?.playbookId !== input.targetPlaybookId) internal();
  return parsed.data as PlaybookRolloutReceipt;
}

export async function applyPlaybookRollout(principal: Principal, playbookId: string, input: PlaybookRolloutInput): Promise<PlaybookRolloutReceipt> {
  staff(principal, true);
  const parsedId = uuid.safeParse(playbookId);
  if (!parsedId.success) invalid('The playbook ID is invalid.');
  const id = parsedId.data;
  const parsed = playbookRolloutInput.safeParse(input);
  if (!parsed.success) invalid('The playbook rollout command is invalid.');
  if (parsed.data.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The expected actor must match the manager session.');
  const raw = await rpc<unknown>('ambassadors_playbook_rollout', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_playbook_id: id,
    p_payload: parsed.data,
  });
  return verifyReceipt(raw, id, parsed.data as PlaybookRolloutInput);
}

export const rolloutPlaybook = applyPlaybookRollout;
