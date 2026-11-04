import { z } from 'zod';
import type { CaseTriageItem, CaseTriageQuery } from '../contracts/case-triage';
import type { HumanCase } from '../contracts';
import type { Page } from '../contracts/pagination';
import { sampleCases } from '../fixtures/demo-data';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const severity = z.enum(['low', 'normal', 'high', 'urgent']);
const status = z.enum(['pending', 'in_progress', 'resolved', 'open']);
const owner = z.enum(['unassigned', 'operator_demo', 'manager_demo']);
const due = z.enum(['overdue', 'scheduled', 'none']);
const timestamp = z.string().datetime({ offset: true });

type ParsedCaseTriagePage = {
  limit: number;
  after: string | null;
  scope: string;
  q: string;
  status: CaseTriageQuery['status'] | '';
  customerId: string;
  ownerId: CaseTriageQuery['ownerId'] | '';
  severity: CaseTriageQuery['severity'] | '';
  due: CaseTriageQuery['due'] | '';
};

const staff = (principal: Principal | undefined): void => {
  if (principal && principal.orgId === ORG_ID && (principal.role === 'operator' || principal.role === 'manager')) return;
  // Existing seeded read adapters are intentionally usable without a database.
  // When a database is configured, handle() has resolved the signed principal.
  if (!isDbConfigured() && !principal) return;
  throw new AppError('UNAUTHORIZED', 'A staff session is required.');
};

function invalid(): never {
  throw new AppError('INVALID_INPUT', 'Use valid case triage filters and a cursor from the same search.');
}

function scopeFor(filters: Omit<ParsedCaseTriagePage, 'after' | 'scope' | 'limit'>): string {
  return JSON.stringify([
    ORG_ID,
    {
      q: filters.q,
      status: filters.status,
      customerId: filters.customerId,
      ownerId: filters.ownerId,
      severity: filters.severity,
      due: filters.due,
    },
  ]);
}

export function parseCaseTriagePage(request: Request): ParsedCaseTriagePage {
  const params = new URL(request.url).searchParams;
  const allowed = ['q', 'status', 'customerId', 'ownerId', 'severity', 'due', 'cursor', 'limit'];
  if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)) invalid();

  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) invalid();

  const filters = {
    q: (params.get('q') ?? '').trim(),
    status: (params.get('status') ?? '') as ParsedCaseTriagePage['status'],
    customerId: (params.get('customerId') ?? '').trim(),
    ownerId: (params.get('ownerId') ?? '') as ParsedCaseTriagePage['ownerId'],
    severity: (params.get('severity') ?? '') as ParsedCaseTriagePage['severity'],
    due: (params.get('due') ?? '') as ParsedCaseTriagePage['due'],
  };
  if (filters.q.length > 80 || /[\u0000-\u001f*]/.test(filters.q)) invalid();
  if (filters.status && !status.safeParse(filters.status).success) invalid();
  if (filters.customerId && (!/^[\w-]+$/.test(filters.customerId) || filters.customerId.length > 200)) invalid();
  if (filters.ownerId && !owner.safeParse(filters.ownerId).success) invalid();
  if (filters.severity && !severity.safeParse(filters.severity).success) invalid();
  if (filters.due && !due.safeParse(filters.due).success) invalid();

  const scope = scopeFor(filters);
  let after: string | null = null;
  const cursor = params.get('cursor');
  if (cursor !== null) {
    if (!cursor || cursor.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalid();
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1
        || decoded.scope !== scope || typeof decoded.after !== 'string' || !decoded.after || decoded.after.length > 200
        || (isDbConfigured() && !uuid.test(decoded.after))) invalid();
      after = decoded.after;
    } catch { invalid(); }
  }
  return { ...filters, limit: Number(rawLimit), after, scope };
}

const humanCaseSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  customerId: z.string().min(1),
  failureCode: z.string().min(1),
  state: z.enum(['pending', 'in_progress', 'resolved']),
  productId: z.string().min(1),
  summary: z.string(),
  locationSuggestion: z.string().nullable().optional(),
  operatorMinutes: z.number().nullable().optional(),
  resolution: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
}).strict();
const staffSchema = z.object({ actorId: z.string().min(1).max(120), role: z.enum(['operator', 'manager']) }).strict();
const itemSchema = z.object({
  case: humanCaseSchema,
  revision: z.number().int().nonnegative(),
  severity,
  dueAt: timestamp.nullable(),
  assignee: staffSchema.nullable(),
}).strict();
const pageSchema = z.object({ items: z.array(itemSchema).max(50), total: z.number().int().nonnegative(), nextCursor: z.string().nullable(), limit: z.number().int().min(1).max(50) }).strict();

function checkedPage(raw: unknown, requestedLimit: number): Page<CaseTriageItem> {
  const parsed = pageSchema.safeParse(raw);
  if (!parsed.success || parsed.data.limit !== requestedLimit || parsed.data.items.length > requestedLimit) {
    throw new AppError('INTERNAL_ERROR', 'The case triage page could not be verified.');
  }
  return {
    items: parsed.data.items.map(item => ({
      ...item,
      case: {
        ...item.case,
        locationSuggestion: item.case.locationSuggestion ?? undefined,
        operatorMinutes: item.case.operatorMinutes ?? undefined,
        resolution: item.case.resolution ?? undefined,
        evidence: item.case.evidence ?? undefined,
      },
    })),
    total: parsed.data.total,
    nextCursor: parsed.data.nextCursor,
    limit: parsed.data.limit,
  };
}

function encodeCursor(scope: string, after: string | null): string | null {
  return after === null ? null : Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}

function fixtureItem(item: HumanCase): CaseTriageItem {
  return { case: item, revision: 0, severity: 'normal', dueAt: null, assignee: null };
}

function fixtureMatches(item: CaseTriageItem, page: ParsedCaseTriagePage): boolean {
  const value = page.q.toLowerCase();
  const current = item.case;
  return (!page.status || (page.status === 'open' ? current.state !== 'resolved' : current.state === page.status))
    && (!page.customerId || current.customerId === page.customerId)
    && (!page.ownerId || (page.ownerId === 'unassigned' ? item.assignee === null : item.assignee?.actorId === page.ownerId))
    && (!page.severity || item.severity === page.severity)
    && (!page.due || (page.due === 'none' ? item.dueAt === null : false))
    && (!value || [current.id, current.summary, current.failureCode].some(part => part.toLowerCase().includes(value)));
}

async function fixturePage(page: ParsedCaseTriagePage): Promise<Page<CaseTriageItem>> {
  const matching = sampleCases.map(fixtureItem).filter(item => fixtureMatches(item, page)).sort((a, b) => a.case.id.localeCompare(b.case.id));
  const rows = matching.filter(item => page.after === null || item.case.id > page.after);
  const items = rows.slice(0, page.limit);
  return { items, total: matching.length, nextCursor: encodeCursor(page.scope, rows.length > page.limit ? items[items.length - 1]!.case.id : null), limit: page.limit };
}

export async function getCaseTriagePage(principal: Principal | undefined, page: ParsedCaseTriagePage): Promise<Page<CaseTriageItem>> {
  staff(principal);
  if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 50 || typeof page.scope !== 'string') invalid();
  if (!isDbConfigured()) return fixturePage(page);

  const raw = await rpc<unknown>('ambassadors_case_triage_page', {
    p_org: ORG_ID,
    p_actor: principal!.actorId,
    p_limit: page.limit,
    ...(page.q ? { p_q: page.q } : {}),
    ...(page.status ? { p_status: page.status } : {}),
    ...(page.customerId ? { p_customer_id: page.customerId } : {}),
    ...(page.ownerId ? { p_owner_id: page.ownerId } : {}),
    ...(page.severity ? { p_severity: page.severity } : {}),
    ...(page.due ? { p_due: page.due } : {}),
    ...(page.after === null ? {} : { p_after: page.after }),
  }, { get: true });
  const result = checkedPage(raw, page.limit);
  return { ...result, nextCursor: encodeCursor(page.scope, result.nextCursor) };
}

export type { ParsedCaseTriagePage };
