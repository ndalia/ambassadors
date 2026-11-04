import type { CaseTriageItem, CaseTriageQuery } from '../../contracts/case-triage';
import type { Page } from '../../contracts/pagination';
import { request } from '../api-client';

export const CASE_TRIAGE_PAGE_SIZE = 20;
export const CASE_TRIAGE_SAVED_VIEW_LIMIT = 10;
export const CASE_TRIAGE_SAVED_VIEW_NAME_LIMIT = 60;
export const CASE_TRIAGE_SAVED_VIEW_MAX_BYTES = 32_000;
export const CASE_TRIAGE_STORAGE_PREFIX = 'ambassadors.case-triage.saved-views';

export type CaseTriageStatusFilter = 'all' | 'pending' | 'in_progress' | 'resolved' | 'open';
export type CaseTriageOwnerFilter = 'all' | 'unassigned' | 'operator_demo' | 'manager_demo';
export type CaseTriageSeverityFilter = 'all' | 'low' | 'normal' | 'high' | 'urgent';
export type CaseTriageDueFilter = 'all' | 'overdue' | 'scheduled' | 'none';

export type CaseTriageFilterState = {
  q: string;
  status: CaseTriageStatusFilter;
  customerId: string;
  ownerId: CaseTriageOwnerFilter;
  severity: CaseTriageSeverityFilter;
  due: CaseTriageDueFilter;
};

export type SavedCaseTriageView = {
  id: string;
  name: string;
  filters: CaseTriageFilterState;
};

export const defaultCaseTriageFilters: CaseTriageFilterState = {
  q: '',
  status: 'open',
  customerId: '',
  ownerId: 'all',
  severity: 'all',
  due: 'all',
};

const statuses = new Set<CaseTriageStatusFilter>(['all', 'pending', 'in_progress', 'resolved', 'open']);
const owners = new Set<CaseTriageOwnerFilter>(['all', 'unassigned', 'operator_demo', 'manager_demo']);
const severities = new Set<CaseTriageSeverityFilter>(['all', 'low', 'normal', 'high', 'urgent']);
const dueFilters = new Set<CaseTriageDueFilter>(['all', 'overdue', 'scheduled', 'none']);

/** Read one bounded page. The shared request keeps local/hosted session handling in one place. */
export function getCaseTriagePage(input: CaseTriageQuery = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  if (input.q) query.set('q', input.q);
  if (input.status) query.set('status', input.status);
  if (input.customerId) query.set('customerId', input.customerId);
  if (input.ownerId) query.set('ownerId', input.ownerId);
  if (input.severity) query.set('severity', input.severity);
  if (input.due) query.set('due', input.due);
  if (input.cursor) query.set('cursor', input.cursor);
  query.set('limit', String(input.limit ?? CASE_TRIAGE_PAGE_SIZE));
  return request<Page<CaseTriageItem>>('/cases/triage/page?' + query.toString(), undefined, undefined, signal);
}

export function caseTriageStorageKey(actorId: string, role: 'operator' | 'manager'): string {
  return CASE_TRIAGE_STORAGE_PREFIX + '.northline.' + encodeURIComponent(actorId) + '.' + role;
}

function stringValue(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length <= maxLength ? value.trim() : null;
}

function savedViewName(value: unknown): string | null {
  const name = stringValue(value, CASE_TRIAGE_SAVED_VIEW_NAME_LIMIT);
  return name && !/[\u0000-\u001f]/.test(name) ? name : null;
}

/** Validate the small, non-sensitive filter object kept in browser storage. */
export function normalizeCaseTriageFilters(value: unknown): CaseTriageFilterState | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const q = input.q === undefined ? '' : stringValue(input.q, 80);
  const customerId = input.customerId === undefined ? '' : stringValue(input.customerId, 200);
  const status = input.status === undefined ? defaultCaseTriageFilters.status : input.status;
  const ownerId = input.ownerId === undefined ? defaultCaseTriageFilters.ownerId : input.ownerId;
  const severity = input.severity === undefined ? defaultCaseTriageFilters.severity : input.severity;
  const due = input.due === undefined ? defaultCaseTriageFilters.due : input.due;
  if (q === null || customerId === null || q.includes('*') || /[\u0000-\u001f]/.test(q)
    || (customerId !== '' && !/^[\w-]+$/.test(customerId))
    || typeof status !== 'string' || !statuses.has(status as CaseTriageStatusFilter)
    || typeof ownerId !== 'string' || !owners.has(ownerId as CaseTriageOwnerFilter)
    || typeof severity !== 'string' || !severities.has(severity as CaseTriageSeverityFilter)
    || typeof due !== 'string' || !dueFilters.has(due as CaseTriageDueFilter)) return null;
  return {
    q,
    status: status as CaseTriageStatusFilter,
    customerId,
    ownerId: ownerId as CaseTriageOwnerFilter,
    severity: severity as CaseTriageSeverityFilter,
    due: due as CaseTriageDueFilter,
  };
}

export function parseSavedCaseTriageViews(raw: string | null): SavedCaseTriageView[] {
  if (!raw || raw.length > CASE_TRIAGE_SAVED_VIEW_MAX_BYTES) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const entries = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { views?: unknown }).views)
        ? (parsed as { views: unknown[] }).views
        : [];
    const views: SavedCaseTriageView[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const id = stringValue(item.id, 120);
      const name = savedViewName(item.name);
      const filters = normalizeCaseTriageFilters(item.filters ?? item.query);
      if (!id || !name || !filters || views.some(view => view.id === id)) continue;
      views.push({ id, name, filters });
      if (views.length === CASE_TRIAGE_SAVED_VIEW_LIMIT) break;
    }
    return views;
  } catch {
    return [];
  }
}

export function serializeSavedCaseTriageViews(views: SavedCaseTriageView[]): string | null {
  const safe = views.slice(0, CASE_TRIAGE_SAVED_VIEW_LIMIT).flatMap(view => {
    const id = stringValue(view.id, 120);
    const name = savedViewName(view.name);
    const filters = normalizeCaseTriageFilters(view.filters);
    return id && name && filters ? [{ id, name, filters }] : [];
  });
  const serialized = JSON.stringify({ version: 1, views: safe });
  return serialized.length <= CASE_TRIAGE_SAVED_VIEW_MAX_BYTES ? serialized : null;
}
