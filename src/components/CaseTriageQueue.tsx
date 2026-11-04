'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { errorMessage, getBrowserSessionRevision, isStaffPersona } from '@/lib/api-client';
import {
  CASE_TRIAGE_PAGE_SIZE,
  CASE_TRIAGE_SAVED_VIEW_LIMIT,
  CASE_TRIAGE_SAVED_VIEW_NAME_LIMIT,
  caseTriageStorageKey,
  defaultCaseTriageFilters,
  getCaseTriagePage,
  normalizeCaseTriageFilters,
  parseSavedCaseTriageViews,
  serializeSavedCaseTriageViews,
} from '@/lib/client/case-triage';
import type {
  CaseTriageDueFilter,
  CaseTriageFilterState,
  CaseTriageOwnerFilter,
  CaseTriageSeverityFilter,
  CaseTriageStatusFilter,
  SavedCaseTriageView,
} from '@/lib/client/case-triage';
import type { CaseTriageItem } from '@/contracts/case-triage';
import type { Page } from '@/contracts/pagination';
import styles from './CaseTriageQueue.module.css';

const statusOptions: Array<[CaseTriageStatusFilter, string]> = [
  ['open', 'Open'],
  ['pending', 'Pending'],
  ['in_progress', 'In progress'],
  ['resolved', 'Resolved'],
  ['all', 'All states'],
];
const ownerOptions: Array<[CaseTriageOwnerFilter, string]> = [
  ['all', 'All owners'],
  ['unassigned', 'Unassigned'],
  ['operator_demo', 'Operator'],
  ['manager_demo', 'Manager'],
];
const severityOptions: Array<[CaseTriageSeverityFilter, string]> = [
  ['all', 'All severities'],
  ['urgent', 'Urgent'],
  ['high', 'High'],
  ['normal', 'Normal'],
  ['low', 'Low'],
];
const dueOptions: Array<[CaseTriageDueFilter, string]> = [
  ['all', 'Any due date'],
  ['overdue', 'Overdue'],
  ['scheduled', 'Scheduled'],
  ['none', 'No due date'],
];
const severities = new Set(['low', 'normal', 'high', 'urgent']);
const staffRoles = new Set(['operator', 'manager']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function isValidTriageItem(value: unknown): value is CaseTriageItem {
  if (!isRecord(value) || !isRecord(value.case)) return false;
  const item = value as Record<string, unknown>;
  const caseValue = value.case as Record<string, unknown>;
  const assignee = item.assignee;
  return typeof caseValue.id === 'string' && Boolean(caseValue.id)
    && typeof caseValue.runId === 'string' && Boolean(caseValue.runId)
    && typeof caseValue.customerId === 'string' && Boolean(caseValue.customerId)
    && typeof caseValue.summary === 'string'
    && typeof caseValue.state === 'string' && (caseValue.state === 'pending' || caseValue.state === 'in_progress' || caseValue.state === 'resolved')
    && Number.isSafeInteger(item.revision) && (item.revision as number) >= 0
    && typeof item.severity === 'string' && severities.has(item.severity)
    && (item.dueAt === null || typeof item.dueAt === 'string' && Number.isFinite(Date.parse(item.dueAt)))
    && (assignee === null || isRecord(assignee) && typeof assignee.actorId === 'string' && typeof assignee.role === 'string' && staffRoles.has(assignee.role));
}

function isValidTriagePage(value: unknown): value is Page<CaseTriageItem> {
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(isValidTriageItem)) return false;
  return Number.isSafeInteger(value.total) && (value.total as number) >= value.items.length
    && Number.isSafeInteger(value.limit) && (value.limit as number) > 0 && (value.limit as number) <= 50
    && value.items.length <= (value.limit as number)
    && new Set(value.items.map(item => item.case.id)).size === value.items.length
    && (value.nextCursor === null || typeof value.nextCursor === 'string' && value.nextCursor.length > 0 && value.nextCursor.length <= 1800);
}

function queryForFilters(filters: CaseTriageFilterState, cursor?: string) {
  const query: {
    q?: string;
    status?: Exclude<CaseTriageStatusFilter, 'all'>;
    customerId?: string;
    ownerId?: Exclude<CaseTriageOwnerFilter, 'all'>;
    severity?: Exclude<CaseTriageSeverityFilter, 'all'>;
    due?: Exclude<CaseTriageDueFilter, 'all'>;
    cursor?: string;
    limit: number;
  } = { limit: CASE_TRIAGE_PAGE_SIZE };
  if (filters.q) query.q = filters.q;
  if (filters.status !== 'all') query.status = filters.status;
  if (filters.customerId) query.customerId = filters.customerId;
  if (filters.ownerId !== 'all') query.ownerId = filters.ownerId;
  if (filters.severity !== 'all') query.severity = filters.severity;
  if (filters.due !== 'all') query.due = filters.due;
  if (cursor) query.cursor = cursor;
  return query;
}

function caseStateLabel(state: CaseTriageItem['case']['state']): string {
  return state === 'in_progress' ? 'In progress' : state[0].toUpperCase() + state.slice(1);
}

function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unknown time';
}

function dueLabel(value: string | null): { state: string; detail: string | null; overdue: boolean } {
  if (!value) return { state: 'No due date', detail: null, overdue: false };
  const overdue = Date.parse(value) <= Date.now();
  return { state: overdue ? 'Overdue' : 'Scheduled', detail: dateLabel(value), overdue };
}

function viewId(): string {
  const generated = globalThis.crypto?.randomUUID?.();
  return generated ?? 'view-' + Date.now() + '-' + Math.random().toString(36).slice(2);
}

export function CaseTriageQueue() {
  const { authMode, hostedSession, persona, workspaceRole, customers, busy, restoring } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const staff = isStaffPersona(persona) && (workspaceRole === 'operator' || workspaceRole === 'manager');
  const sessionIdentity = hostedSession ? String(hostedSession.expiresAt) : persona ?? '';
  const scope = staff ? (authMode ?? 'local-demo') + ':northline:' + actorId + ':' + workspaceRole + ':' + sessionIdentity + ':' + getBrowserSessionRevision() : 'none';
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [filters, setFilters] = useState<CaseTriageFilterState>(defaultCaseTriageFilters);
  const [filterScope, setFilterScope] = useState(scope);
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([]);
  const [page, setPage] = useState<Page<CaseTriageItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [savedViews, setSavedViews] = useState<SavedCaseTriageView[]>([]);
  const [viewName, setViewName] = useState('');
  const [storageIssue, setStorageIssue] = useState<string | null>(null);
  const sequence = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const customersById = useMemo(() => new Map(customers.map(customer => [customer.id, customer.name])), [customers]);
  const query = useMemo(() => queryForFilters(filters, cursor), [cursor, filters]);
  const currentStorageKey = staff ? caseTriageStorageKey(actorId, workspaceRole) : '';

  useEffect(() => {
    sequence.current++;
    inFlight.current?.abort();
    inFlight.current = null;
    setFilterScope(scope);
    setFilters(defaultCaseTriageFilters);
    setCursor(undefined);
    setCursorStack([]);
    setPage(null);
    setError(null);
    setLoading(false);
    setViewName('');
    setStorageIssue(null);
    if (!staff || typeof window === 'undefined') {
      setSavedViews([]);
      return;
    }
    try {
      const raw = window.localStorage.getItem(currentStorageKey);
      const parsed = parseSavedCaseTriageViews(raw);
      setSavedViews(parsed);
      const sanitized = serializeSavedCaseTriageViews(parsed);
      if (raw && sanitized && raw !== sanitized) window.localStorage.setItem(currentStorageKey, sanitized);
    } catch {
      setSavedViews([]);
      setStorageIssue('Browser-only saved views are unavailable in this browser.');
    }
  }, [currentStorageKey, scope, staff]);

  useEffect(() => {
    if (!staff || filterScope !== scope || busy || restoring) {
      setLoading(false);
      return;
    }
    const requestId = ++sequence.current;
    const controller = new AbortController();
    inFlight.current?.abort();
    inFlight.current = controller;
    setPage(null);
    setError(null);
    setLoading(true);
    void getCaseTriagePage(query, controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== sequence.current || scopeRef.current !== scope) return;
      if (!isValidTriagePage(result.data)) throw new Error('The triage queue returned an unreadable page.');
      setPage(result.data);
    }).catch(reason => {
      if (!controller.signal.aborted && requestId === sequence.current && scopeRef.current === scope) setError(errorMessage(reason));
    }).finally(() => {
      if (inFlight.current === controller) inFlight.current = null;
      if (!controller.signal.aborted && requestId === sequence.current && scopeRef.current === scope) setLoading(false);
    });
    return () => {
      controller.abort();
      if (inFlight.current === controller) inFlight.current = null;
    };
  }, [busy, filterScope, filters, query, refreshNonce, restoring, scope, staff]);

  function updateFilter<K extends keyof CaseTriageFilterState>(key: K, value: CaseTriageFilterState[K]) {
    setFilters(current => ({ ...current, [key]: value }));
    setCursor(undefined);
    setCursorStack([]);
  }

  function persistViews(next: SavedCaseTriageView[]): boolean {
    if (!staff || scopeRef.current !== scope || typeof window === 'undefined') return false;
    const serialized = serializeSavedCaseTriageViews(next);
    if (!serialized) {
      setStorageIssue('This saved-view list is too large to keep in browser storage.');
      return false;
    }
    try {
      window.localStorage.setItem(currentStorageKey, serialized);
      setSavedViews(next);
      setStorageIssue(null);
      return true;
    } catch {
      setStorageIssue('Browser-only saved views are unavailable in this browser.');
      return false;
    }
  }

  function saveView() {
    const name = viewName.trim();
    if (!name) {
      setStorageIssue('Give this browser-only view a name first.');
      return;
    }
    if (name.length > CASE_TRIAGE_SAVED_VIEW_NAME_LIMIT) {
      setStorageIssue('Saved-view names are limited to 60 characters.');
      return;
    }
    if (savedViews.length >= CASE_TRIAGE_SAVED_VIEW_LIMIT) {
      setStorageIssue('You can keep up to 10 browser-only views for this staff identity.');
      return;
    }
    if (persistViews([...savedViews, { id: viewId(), name, filters: normalizeCaseTriageFilters(filters)! }])) setViewName('');
  }

  function applyView(view: SavedCaseTriageView) {
    if (scopeRef.current !== scope) return;
    const next = normalizeCaseTriageFilters(view.filters);
    if (!next) return;
    setFilters(next);
    setCursor(undefined);
    setCursorStack([]);
    setError(null);
  }

  function deleteView(id: string) {
    if (scopeRef.current !== scope) return;
    persistViews(savedViews.filter(view => view.id !== id));
  }

  const pageNumber = cursorStack.length + 1;
  const hasPrevious = cursorStack.length > 0;
  const hasNext = Boolean(page?.nextCursor);

  return <>
    <PageTitle eyebrow="CUSTOMER OPERATIONS" title="Triage queue" description="Organization-wide case work for Operators and Managers. Cases are ordered by case ID, not ranked by urgency." />
    {!staff ? <p className="notice" role="status">Choose Operator or Manager under Role to load the triage queue.</p> : <>
      <div className={styles.toolbar}>
        <span className={styles.scopeNote}>Organization-wide · selected customer does not limit this queue</span>
        <button className="button button-secondary" type="button" disabled={loading || busy || restoring} onClick={() => setRefreshNonce(value => value + 1)}> {loading ? 'Refreshing queue…' : 'Refresh queue'} </button>
      </div>
      <section className={styles.filterPanel} aria-labelledby="triage-filters-title">
        <div className={styles.panelHeading}><div><div className="eyebrow">FILTERS</div><h2 id="triage-filters-title">Find case work</h2></div><span className={styles.orderNote}>ID ascending · 20 per page</span></div>
        <div className={styles.filters} role="group" aria-label="Triage filters">
          <label className={styles.searchField} htmlFor="triage-search">Search cases<input id="triage-search" type="search" value={filters.q} maxLength={80} placeholder="Case ID, failure code, or summary" onChange={event => updateFilter('q', event.target.value)} /></label>
          <label htmlFor="triage-status">Case status<select id="triage-status" value={filters.status} onChange={event => updateFilter('status', event.target.value as CaseTriageStatusFilter)}>{statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label htmlFor="triage-customer">Customer<select id="triage-customer" value={filters.customerId} onChange={event => updateFilter('customerId', event.target.value)}><option value="">All customers</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
          <label htmlFor="triage-owner">Owner<select id="triage-owner" value={filters.ownerId} onChange={event => updateFilter('ownerId', event.target.value as CaseTriageOwnerFilter)}>{ownerOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label htmlFor="triage-severity">Severity<select id="triage-severity" value={filters.severity} onChange={event => updateFilter('severity', event.target.value as CaseTriageSeverityFilter)}>{severityOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label htmlFor="triage-due">Due date<select id="triage-due" value={filters.due} onChange={event => updateFilter('due', event.target.value as CaseTriageDueFilter)}>{dueOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </div>
      </section>
      <section className={styles.savedPanel} aria-labelledby="saved-views-title">
        <div className={styles.panelHeading}><div><div className="eyebrow">BROWSER ONLY</div><h2 id="saved-views-title">Saved views</h2></div><span className={styles.orderNote}>{savedViews.length}/{CASE_TRIAGE_SAVED_VIEW_LIMIT}</span></div>
        <p className={styles.help}>Saved on this browser for this staff identity only. Filters are stored; customer records, case payloads, and notes are never stored here.</p>
        <div className={styles.saveRow}><label htmlFor="triage-view-name">View name<input id="triage-view-name" value={viewName} maxLength={CASE_TRIAGE_SAVED_VIEW_NAME_LIMIT} placeholder="e.g. Urgent unassigned" onChange={event => setViewName(event.target.value)} /></label><button className="button button-secondary" type="button" disabled={!viewName.trim() || savedViews.length >= CASE_TRIAGE_SAVED_VIEW_LIMIT} onClick={saveView}>Save current view</button></div>
        {storageIssue && <p className="error-text" role="alert">{storageIssue}</p>}
        {savedViews.length > 0 && <ul className={styles.savedList}>{savedViews.map(view => <li key={view.id}><strong>{view.name}</strong><span>{view.filters.status === 'all' ? 'All states' : view.filters.status.replace('_', ' ')}{view.filters.ownerId !== 'all' ? ' · ' + view.filters.ownerId.replace('_demo', '') : ''}{view.filters.severity !== 'all' ? ' · ' + view.filters.severity : ''}{view.filters.due !== 'all' ? ' · ' + view.filters.due : ''}</span><div><button type="button" className="button button-tertiary" onClick={() => applyView(view)}>Apply</button><button type="button" className="button button-tertiary" onClick={() => deleteView(view.id)}>Delete</button></div></li>)}</ul>}
        {!savedViews.length && <p className={styles.emptySaved}>No browser-only views saved yet.</p>}
      </section>
      {error && <div className="error-banner" role="alert">{error}<button className="button button-tertiary" type="button" onClick={() => setRefreshNonce(value => value + 1)}>Try again</button></div>}
      {loading && !page && <p className="panel loading-state" role="status">Loading organization-wide triage cases…</p>}
      {!page && !error && <p className="panel loading-state" role="status">{loading || busy || restoring ? 'Loading organization-wide triage cases…' : 'Preparing the triage queue…'}</p>}
      {page && <section className={styles.results} aria-labelledby="triage-results-title"><div className={styles.resultsHeading}><div><div className="eyebrow">CASE WORK</div><h2 id="triage-results-title">Matching cases</h2></div><span className={styles.count} role="status">Showing {page.items.length} of {page.total} matching cases · page {pageNumber}</span></div>{page.items.length ? <ul className={styles.list}>{page.items.map(item => { const due = dueLabel(item.dueAt); return <li key={item.case.id} className={styles.row}><div className={styles.rowTop}><span className={`${styles.state} ${styles['state-' + item.case.state]}`}>{caseStateLabel(item.case.state)}</span><span className={`${styles.severity} ${styles['severity-' + item.severity]}`}>{item.severity}</span><span className={styles.caseId}>Case {item.case.id}</span></div><div className={styles.rowBody}><div><h3>{item.case.summary}</h3><dl className={styles.meta}><div><dt>Customer</dt><dd>{customersById.get(item.case.customerId) ?? item.case.customerId}</dd></div><div><dt>Owner</dt><dd>{item.assignee ? item.assignee.actorId : 'Unassigned'}</dd></div><div><dt>Due</dt><dd className={due.overdue ? styles.overdue : undefined}>{due.state}{due.detail && <small>{due.detail}</small>}</dd></div></dl></div><Link className="inline-link" href={'/operator?caseId=' + encodeURIComponent(item.case.id)}>Open case <span aria-hidden="true">→</span></Link></div></li>; })}</ul> : <p className={styles.emptyResults} role="status">No cases match these filters.</p>}<div className={styles.pagination}><span>Cases are returned in ascending case ID order.</span><div><button className="button button-secondary" type="button" disabled={!hasPrevious || loading} onClick={() => { const previous = cursorStack.at(-1); setCursorStack(stack => stack.slice(0, -1)); setCursor(previous); }}>Previous</button><button className="button button-secondary" type="button" disabled={!hasNext || loading} onClick={() => { if (!page?.nextCursor) return; setCursorStack(stack => [...stack, cursor]); setCursor(page.nextCursor!); }}>Next</button></div></div></section>}
    </>}
  </>;
}
