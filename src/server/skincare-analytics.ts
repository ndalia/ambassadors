import { z } from 'zod';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { hostedPilotEnabled, operationalRuntimeEnabled } from './runtime';
import type { Page } from '../contracts/pagination';
import type { SkincareAnalytics, SkincareAnalyticsReceipt } from '../contracts/skincare-analytics';

const timestamp = z.string().datetime({ offset: true });
const uuid = z.uuid();
const nonnegative = z.number().int().nonnegative();
const positive = z.number().int().positive();

type CursorPoint = { createdAt: string; id: string };
type AnalyticsCursor = { asOf: string; scenarioStartedAt: string; after: CursorPoint };

export type SkincareAnalyticsPageQuery = {
  limit: number;
  cursor: string | null;
  scope: string;
  after: AnalyticsCursor | null;
};

const scope = JSON.stringify([ORG_ID, 'skincare-analytics']);

const audienceSchema = z.object({
  total: nonnegative,
  vip: nonnegative,
  returning: nonnegative,
  new: nonnegative,
  eligible: nonnegative,
}).strict();

const totalsSchema = z.object({
  completedOrders: nonnegative,
  revenueCents: nonnegative,
  linkedOrders: nonnegative,
  linkedRevenueCents: nonnegative,
  otherOrders: nonnegative,
  otherRevenueCents: nonnegative,
  recoveryOrders: nonnegative,
  recoveryRevenueCents: nonnegative,
  resolvedCases: nonnegative,
  playbookReuses: nonnegative,
  seedHistoryOrders: nonnegative,
  totalAttempts: nonnegative,
  completedAttempts: nonnegative,
}).strict();

const receiptSchema = z.object({
  id: uuid,
  runId: uuid,
  productId: z.string().min(1),
  productName: z.string(),
  totalCents: positive,
  completedAt: timestamp,
  offer: z.object({ campaignId: z.string().min(1), generatedAt: timestamp }).strict().optional(),
}).strict();

const daySchema = z.object({ date: z.string(), orders: nonnegative, revenueCents: nonnegative }).strict();
const rawPointSchema = z.object({ createdAt: timestamp, id: uuid }).strict();
const rawCursorSchema = rawPointSchema;
const rawPageSchema = z.object({
  asOf: timestamp,
  scenarioStartedAt: timestamp,
  audience: audienceSchema,
  totals: totalsSchema,
  days: z.array(daySchema).length(7),
  receipts: z.object({
    items: z.array(receiptSchema).max(20),
    total: nonnegative,
    nextCursor: rawCursorSchema.nullable(),
    limit: positive,
  }).strict(),
}).strict();

function invalid(message = 'Skincare analytics page parameters are invalid.'): never {
  throw new AppError('INVALID_INPUT', message);
}

function internal(): never {
  throw new AppError('INTERNAL_ERROR', 'The skincare analytics response could not be verified.');
}

function requireStaff(principal: Principal): void {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'The skincare scenario requires the configured workspace.');
  }
  if (!hostedPilotEnabled() && process.env.AMBASSADORS_DEMO_SCENARIO !== 'skincare') {
    throw new AppError('NOT_CONFIGURED', 'Select the skincare demo scenario.');
  }
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) {
    throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  }
}

function instant(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+(?=Z|[+-]\d\d:\d\d$)/, ''))) * BigInt(1_000_000)
    + BigInt(fraction.padEnd(9, '0').slice(0, 9));
}

/** Ascending tuple comparison; descending pages require each next row to compare lower. */
function comparePoint(left: CursorPoint, right: CursorPoint): number {
  const time = instant(left.createdAt);
  const other = instant(right.createdAt);
  if (time < other) return -1;
  if (time > other) return 1;
  const id = left.id.toLowerCase();
  const otherId = right.id.toLowerCase();
  return id < otherId ? -1 : id > otherId ? 1 : 0;
}

function decodeCursor(value: string | null): AnalyticsCursor | null {
  if (value === null) return null;
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    invalid('The skincare analytics cursor is invalid.');
  }
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,asOf,scenarioStartedAt,scope,v'
      || decoded.v !== 1 || decoded.scope !== scope
      || typeof decoded.asOf !== 'string' || !timestamp.safeParse(decoded.asOf).success
      || typeof decoded.scenarioStartedAt !== 'string' || !timestamp.safeParse(decoded.scenarioStartedAt).success
      || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) throw new Error('invalid cursor');
    const after = decoded.after as Record<string, unknown>;
    if (Object.keys(after).sort().join(',') !== 'createdAt,id'
      || typeof after.createdAt !== 'string' || !timestamp.safeParse(after.createdAt).success
      || typeof after.id !== 'string' || !uuid.safeParse(after.id).success) throw new Error('invalid cursor');
    if (instant(decoded.scenarioStartedAt) > instant(decoded.asOf)
      || instant(after.createdAt) < instant(decoded.scenarioStartedAt)
      || instant(after.createdAt) > instant(decoded.asOf)) throw new Error('invalid cursor');
    return {
      asOf: decoded.asOf,
      scenarioStartedAt: decoded.scenarioStartedAt,
      after: { createdAt: after.createdAt, id: after.id },
    };
  } catch {
    invalid('The skincare analytics cursor is invalid.');
  }
}

function encodeCursor(pageScope: string, cursor: { asOf: string; scenarioStartedAt: string; after: CursorPoint } | null): string | null {
  if (cursor === null) return null;
  const value = Buffer.from(JSON.stringify({ v: 1, scope: pageScope, ...cursor }), 'utf8').toString('base64url');
  if (value.length > 1800) internal();
  return value;
}

export function parseSkincareAnalyticsPage(request: Request): SkincareAnalyticsPageQuery {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) invalid();
  const rawLimit = params.get('limit') ?? '6';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 20) {
    invalid('Skincare analytics pages accept a limit from 1 to 20.');
  }
  const cursor = params.get('cursor');
  const after = decodeCursor(cursor);
  return { limit: Number(rawLimit), cursor, scope, after };
}

type RawPage = z.infer<typeof rawPageSchema>;

function verifyDays(days: RawPage['days'], asOf: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(days[0]!.date)) return false;
  const first = Date.parse(`${days[0]!.date}T00:00:00.000Z`);
  if (!Number.isFinite(first)) return false;
  const last = new Date(Date.parse(asOf)).toISOString().slice(0, 10);
  return days.at(-1)?.date === last && days.every((day, index) => /^\d{4}-\d{2}-\d{2}$/.test(day.date)
    && Date.parse(`${day.date}T00:00:00.000Z`) === first + index * 86_400_000);
}

function verifyPage(raw: unknown, query: SkincareAnalyticsPageQuery, cursor: AnalyticsCursor | null): RawPage {
  const parsed = rawPageSchema.safeParse(raw);
  if (!parsed.success) internal();
  const page = parsed.data;
  const { totals, receipts } = page;
  if (instant(page.scenarioStartedAt) > instant(page.asOf)
    || receipts.limit !== query.limit
    || receipts.items.length > query.limit
    || receipts.total < receipts.items.length
    || receipts.total !== totals.completedOrders
    || totals.linkedOrders + totals.otherOrders !== totals.completedOrders
    || totals.linkedRevenueCents + totals.otherRevenueCents !== totals.revenueCents
    || totals.recoveryOrders > totals.completedOrders
    || totals.recoveryRevenueCents > totals.revenueCents
    || totals.completedAttempts > totals.totalAttempts
    || !verifyDays(page.days, page.asOf)
    || receipts.nextCursor !== null && receipts.items.length !== query.limit) internal();
  if (cursor && (instant(page.asOf) !== instant(cursor.asOf) || instant(page.scenarioStartedAt) !== instant(cursor.scenarioStartedAt))) internal();
  const previous = cursor?.after ?? null;
  for (const [index, item] of receipts.items.entries()) {
    const current = { createdAt: item.completedAt, id: item.id };
    if (instant(item.completedAt) < instant(page.scenarioStartedAt)
      || instant(item.completedAt) > instant(page.asOf)
      || item.offer && instant(item.offer.generatedAt) > instant(item.completedAt)
      || previous && comparePoint(current, previous) >= 0
      || index > 0 && comparePoint(current, { createdAt: receipts.items[index - 1]!.completedAt, id: receipts.items[index - 1]!.id }) >= 0) internal();
  }
  if (receipts.nextCursor) {
    const last = receipts.items.at(-1);
    if (!last || comparePoint(receipts.nextCursor, { createdAt: last.completedAt, id: last.id }) !== 0) internal();
  }
  return page;
}

export async function getSkincareAnalytics(principal: Principal, query: SkincareAnalyticsPageQuery): Promise<SkincareAnalytics> {
  requireStaff(principal);
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 20 || query.scope !== scope) invalid();
  const cursor = decodeCursor(query.cursor);
  if ((cursor === null) !== (query.after === null)
    || cursor && (query.after?.asOf !== cursor.asOf || query.after.scenarioStartedAt !== cursor.scenarioStartedAt
      || query.after.after.createdAt !== cursor.after.createdAt || query.after.after.id !== cursor.after.id)) invalid();
  const raw = verifyPage(await rpc<unknown>('ambassadors_skincare_analytics_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_limit: query.limit,
    p_as_of: cursor?.asOf ?? null,
    p_scenario_started_at: cursor?.scenarioStartedAt ?? null,
    p_after_timestamp: cursor?.after.createdAt ?? null,
    p_after_id: cursor?.after.id ?? null,
  }), query, cursor);
  const receipts: Page<SkincareAnalyticsReceipt> = {
    items: raw.receipts.items,
    total: raw.receipts.total,
    limit: query.limit,
    nextCursor: encodeCursor(scope, raw.receipts.nextCursor && {
      asOf: raw.asOf,
      scenarioStartedAt: raw.scenarioStartedAt,
      after: raw.receipts.nextCursor,
    }),
  };
  return {
    asOf: raw.asOf,
    scenarioStartedAt: raw.scenarioStartedAt,
    audience: raw.audience,
    totals: raw.totals,
    days: raw.days,
    receipts,
  };
}
