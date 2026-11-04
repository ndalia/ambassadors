import type { AgentEvent } from '../../contracts';
import type { RunEventPage, RunSummary } from '../../contracts/run-history';
import { mapEvent } from './reads';
import type { Principal } from '../auth';
import { getDb, isDbConfigured, ORG_ID } from '../db';
import { AppError } from '../errors';
import { z } from 'zod';

export type RunEventPageQuery = { limit: number; after: RunEventCursor | null; scope: string };
export type RunEventCursor = { createdAt: string; id: string };

const timestampText = z.string().datetime({ offset: true });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidCursor(): never {
  throw new AppError('INVALID_INPUT', 'Use a valid run event page cursor.');
}

function mapSummary(row: Record<string, unknown>): RunSummary {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    state: row.state as RunSummary['state'],
    task: String(row.task),
    ...(row.receipt_id ? { receiptId: String(row.receipt_id) } : {}),
  };
}

function customerVisible(event: AgentEvent): AgentEvent {
  if (!event.metadata || !Object.prototype.hasOwnProperty.call(event.metadata, 'reviewEvidence')) return event;
  const metadata = { ...event.metadata };
  delete metadata.reviewEvidence;
  if (Object.keys(metadata).length) return { ...event, metadata };
  const projected = { ...event };
  delete projected.metadata;
  return projected;
}

function assertPrincipal(principal: Principal): void {
  if (!principal || principal.orgId !== ORG_ID || !['customer', 'operator', 'manager'].includes(principal.role)
    || principal.role === 'customer' && !principal.customerId
  ) {
    throw new AppError('UNAUTHORIZED', 'This run history is outside your workspace.');
  }
}

function assertReadAccess(principal: Principal, customerId: string): void {
  assertPrincipal(principal);
  if (principal.role === 'customer' && principal.customerId !== customerId) throw new AppError('UNAUTHORIZED', 'This run history is outside your workspace.');
}

export function validateRunId(id: string): void {
  if (isDbConfigured() && !uuid.test(id)) throw new AppError('INVALID_INPUT', 'The run ID must be a UUID.');
}

function runScope(runId: string): string {
  return JSON.stringify([ORG_ID, 'run-events', runId]);
}

function encodeCursor(scope: string, after: RunEventCursor): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, after })).toString('base64url');
}

function decodeCursor(value: string, scope: string): RunEventCursor {
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) invalidCursor();
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1 || decoded.scope !== scope || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) invalidCursor();
    const after = decoded.after as Record<string, unknown>;
    if (Object.keys(after).sort().join(',') !== 'createdAt,id' || typeof after.createdAt !== 'string' || !timestampText.safeParse(after.createdAt).success
      || typeof after.id !== 'string' || isDbConfigured() && !uuid.test(after.id)) invalidCursor();
    return { createdAt: after.createdAt, id: after.id };
  } catch {
    invalidCursor();
  }
}

export function parseRunEventPage(request: Request, runId: string): RunEventPageQuery {
  validateRunId(runId);
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) invalidCursor();
  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) throw new AppError('INVALID_INPUT', 'Run event pages accept a limit from 1 to 50.');
  const scope = runScope(runId);
  const cursor = params.get('cursor');
  return { limit: Number(rawLimit), scope, after: cursor === null ? null : decodeCursor(cursor, scope) };
}

export function parseRunSummaryRequest(request: Request): void {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].length) throw new AppError('INVALID_INPUT', 'Run summaries accept no query parameters.');
}

async function readSummary(id: string): Promise<RunSummary | null> {
  const { data, error } = await getDb().from('agent_runs').select('*').eq('org_id', ORG_ID).eq('id', id).maybeSingle();
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load the run summary.');
  return data ? mapSummary(data as Record<string, unknown>) : null;
}

export async function getRunSummary(principal: Principal, id: string): Promise<RunSummary | null> {
  if (!isDbConfigured()) return null;
  assertPrincipal(principal);
  validateRunId(id);
  const summary = await readSummary(id);
  if (summary) assertReadAccess(principal, summary.customerId);
  return summary;
}

export async function getRunEventPage(principal: Principal, id: string, page: RunEventPageQuery): Promise<RunEventPage | null> {
  if (!isDbConfigured()) return null;
  assertPrincipal(principal);
  validateRunId(id);
  const summary = await readSummary(id);
  if (!summary) return null;
  assertReadAccess(principal, summary.customerId);

  const db = getDb();
  let query = db.from('agent_events').select('*').eq('org_id', ORG_ID).eq('run_id', id).order('created_at').order('id');
  if (page.after) query = query.or(`created_at.gt.${page.after.createdAt},and(created_at.eq.${page.after.createdAt},id.gt.${page.after.id})`);
  const countQuery = db.from('agent_events').select('id', { count: 'exact', head: true }).eq('org_id', ORG_ID).eq('run_id', id);
  const [rowsResult, countResult] = await Promise.all([query.limit(page.limit + 1), countQuery]);
  if (rowsResult.error || countResult.error || countResult.count === null) throw new AppError('INTERNAL_ERROR', 'Could not load run events.');

  const rows = (rowsResult.data ?? []) as Record<string, unknown>[];
  const mapped = rows.slice(0, page.limit).map(mapEvent);
  const items = principal.role === 'customer' ? mapped.map(customerVisible) : mapped;
  const last = mapped.at(-1);
  const nextCursor = rows.length > page.limit && last ? encodeCursor(page.scope, { createdAt: last.timestamp, id: last.id }) : null;
  return { items, total: countResult.count, nextCursor, limit: page.limit };
}
