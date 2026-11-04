import type { Customer, HumanCase, Playbook } from '../../contracts';
import type { Page } from '../../contracts/pagination';
import { customers, sampleCases, samplePlaybooks } from '../../fixtures/demo-data';
import { getDb, isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { mapCase, mapCustomer, mapPlaybook } from './reads';

type Collection = 'customers' | 'cases' | 'playbooks';
type Filters = { q: string; status: string; customerId: string; id: string; sourceCaseId: string };
export type ParsedPage = Filters & { limit: number; after: string | null; scope: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (): never => { throw new AppError('INVALID_INPUT', 'Use valid page filters and a cursor from the same search.'); };

export function parsePage(request: Request, collection: Collection): ParsedPage {
  const params = new URL(request.url).searchParams;
  const allowed = ['limit', 'cursor', ...(collection === 'customers' ? ['q'] : collection === 'cases' ? ['q', 'status', 'customerId', 'id'] : ['status', 'sourceCaseId'])];
  if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)) invalid();
  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) invalid();
  const filters: Filters = { q: (params.get('q') ?? '').trim(), status: params.get('status') ?? '', customerId: params.get('customerId') ?? '', id: params.get('id') ?? '', sourceCaseId: params.get('sourceCaseId') ?? '' };
  if (filters.q.length > 80 || /[\u0000-\u001f*]/.test(filters.q)) invalid();
  if (filters.status && !(collection === 'cases' ? ['pending', 'in_progress', 'resolved', 'open'] : ['proposed', 'approved', 'rejected']).includes(filters.status)) invalid();
  if (filters.customerId && (!/^[\w-]+$/.test(filters.customerId) || filters.customerId.length > 200)) invalid();
  for (const id of [filters.id, filters.sourceCaseId]) if (id && (id.length > 200 || (isDbConfigured() && !uuid.test(id)))) invalid();
  const scope = JSON.stringify([ORG_ID, collection, filters]);
  let after: string | null = null;
  const cursor = params.get('cursor');
  if (cursor !== null) {
    if (!cursor || cursor.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalid();
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1 || decoded.scope !== scope || typeof decoded.after !== 'string' || !decoded.after || decoded.after.length > 200 || (collection !== 'customers' && isDbConfigured() && !uuid.test(decoded.after))) invalid();
      after = decoded.after;
    } catch { invalid(); }
  }
  return { ...filters, limit: Number(rawLimit), scope, after };
}

type Query = ReturnType<ReturnType<ReturnType<typeof getDb>['from']>['select']>;
const escapedLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');
function filtered(query: Query, collection: Collection, page: ParsedPage): Query {
  let result = query.eq('org_id', ORG_ID);
  if (collection === 'customers' && page.q) result = result.ilike('name', escapedLike(page.q) + '%');
  if (collection === 'cases') {
    if (page.status === 'open') result = result.in('state', ['pending', 'in_progress']);
    else if (page.status) result = result.eq('state', page.status);
    if (page.customerId) result = result.eq('customer_id', page.customerId);
    if (page.id) result = result.eq('id', page.id);
    if (page.q) {
      const literal = ('%' + escapedLike(page.q) + '%').replace(/[\\"]/g, '\\$&');
      result = result.or(`summary.ilike."${literal}",failure_code.ilike."${literal}"${uuid.test(page.q) ? ',id.eq.' + page.q : ''}`);
    }
  }
  if (collection === 'playbooks') {
    if (page.status) result = result.eq('status', page.status);
    if (page.sourceCaseId) result = result.eq('source_case_id', page.sourceCaseId);
  }
  return result;
}

async function readPage<T extends { id: string }>(collection: Collection, page: ParsedPage, fixtures: T[], map: (row: Record<string, unknown>) => T, matches: (item: T) => boolean): Promise<Page<T>> {
  let rows: T[];
  let total: number;
  if (!isDbConfigured()) {
    const matching = fixtures.filter(matches).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    total = matching.length;
    rows = matching.filter(item => page.after === null || item.id > page.after).slice(0, page.limit + 1);
  } else {
    const table = collection === 'cases' ? 'human_cases' : collection;
    let query = filtered(getDb().from(table).select('*'), collection, page).order('id');
    if (page.after !== null) query = query.gt('id', page.after);
    const [result, countResult] = await Promise.all([
      query.limit(page.limit + 1),
      filtered(getDb().from(table).select('id', { count: 'exact', head: true }), collection, page),
    ]);
    if (result.error || countResult.error || countResult.count === null) throw new AppError('INTERNAL_ERROR', 'Could not load this page.');
    rows = (result.data ?? []).map(row => map(row as Record<string, unknown>));
    total = countResult.count;
  }
  const items = rows.slice(0, page.limit);
  const nextCursor = rows.length > page.limit ? Buffer.from(JSON.stringify({ v: 1, scope: page.scope, after: items[items.length - 1].id })).toString('base64url') : null;
  return { items, total, nextCursor, limit: page.limit };
}

type CustomerPageRaw = {
  items: Record<string, unknown>[];
  total: number;
  nextCursor: string | null;
  limit: number;
};

const customerPageFailure = (): never => { throw new AppError('INTERNAL_ERROR', 'Could not load this page.'); };

function checkedCustomerPage(raw: unknown, page: ParsedPage): CustomerPageRaw {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return customerPageFailure();
  const value = raw as Record<string, unknown>;
  const items = value.items;
  const total = value.total;
  const nextCursor = value.nextCursor;
  if (!Array.isArray(items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || value.limit !== page.limit
    || (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 200))) {
    return customerPageFailure();
  }
  if (items.length > page.limit || total < items.length) return customerPageFailure();
  const rows = items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id || row.id.length > 200) return null;
    return row;
  });
  if (rows.some(row => row === null)) return customerPageFailure();
  const checkedRows = rows as Record<string, unknown>[];
  for (let index = 1; index < checkedRows.length; index += 1) {
    if (String(checkedRows[index - 1].id) >= String(checkedRows[index].id)) return customerPageFailure();
  }
  if (nextCursor !== null && (checkedRows.length !== page.limit || nextCursor !== checkedRows[checkedRows.length - 1]?.id)) return customerPageFailure();
  return { items: checkedRows, total, nextCursor, limit: page.limit };
}

async function readCustomerPage(page: ParsedPage): Promise<Page<Customer>> {
  if (!isDbConfigured()) {
    return readPage('customers', page, customers, mapCustomer, item => item.name.toLowerCase().startsWith(page.q.toLowerCase()));
  }
  const raw = await rpc<unknown>('ambassadors_local_customer_page', {
    p_org: ORG_ID,
    p_limit: page.limit,
    ...(page.q ? { p_q: page.q } : {}),
    ...(page.after === null ? {} : { p_after: page.after }),
  }, { get: true });
  const result = checkedCustomerPage(raw, page);
  const items = result.items.map(row => mapCustomer(row));
  const nextCursor = result.nextCursor === null
    ? null
    : Buffer.from(JSON.stringify({ v: 1, scope: page.scope, after: result.nextCursor }), 'utf8').toString('base64url');
  return { items, total: result.total, nextCursor, limit: result.limit };
}

export const getCustomerPage = (page: ParsedPage): Promise<Page<Customer>> => readCustomerPage(page);
export const getCasePage = (page: ParsedPage): Promise<Page<HumanCase>> => readPage('cases', page, sampleCases, mapCase, item => (!page.status || (page.status === 'open' ? item.state !== 'resolved' : item.state === page.status)) && (!page.customerId || item.customerId === page.customerId) && (!page.id || item.id === page.id) && (!page.q || [item.id, item.summary, item.failureCode].some(value => value.toLowerCase().includes(page.q.toLowerCase()))));
export const getPlaybookPage = (page: ParsedPage): Promise<Page<Playbook>> => readPage('playbooks', page, samplePlaybooks, mapPlaybook, item => (!page.status || item.status === page.status) && (!page.sourceCaseId || item.sourceCaseId === page.sourceCaseId));
