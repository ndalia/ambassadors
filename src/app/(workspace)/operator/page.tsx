'use client';

import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, ClipboardCheck, Pencil } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { ApiError, createIdempotencyKey, errorMessage, getCasePurchaseApproval, getCatalog, getCases, getCasesPage, getCustomer, getCustomers, getPlaybooks, getPlaybooksPage, isStaffPersona, notifyWorkflowChanged, resolveCase, type DataMode } from '@/lib/api-client';
import { getRunEventsPage, getRunSummary } from '@/lib/client/run-history';
import { filterCases, type CaseFilter } from '@/lib/client/operator-view';
import { formatCode } from '@/lib/client/dashboard-format';
import { fulfillmentBlockedReason } from '@/lib/client/fulfillment-approval';
import type { AgentEvent, Customer, FulfillmentApproval, HumanCase, Playbook, Product } from '@/contracts';
import type { RunSummary } from '@/contracts/run-history';
import { RunEventTimeline } from '@/components/RunEventTimeline';
import { CaseWorkPanel } from '@/components/CaseWorkPanel';

function CasePurchaseApproval({ caseId, customerId, onReady, onClosed }: { caseId: string; customerId: string; onReady: (caseId: string, ready: boolean) => void; onClosed: (caseId: string) => void }) {
  const { authMode } = useDemoSession();
  const [approval, setApproval] = useState<FulfillmentApproval | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const active = useRef(false);
  const sequence = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const refresh = useCallback(async (explicit = false) => {
    if (!active.current || document.hidden || inFlight.current && !explicit) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const request = ++sequence.current;
    setLoading(true);
    if (explicit) { setApproval(null); onReady(caseId, false); }
    try {
      const result = await getCasePurchaseApproval(caseId, controller.signal);
      if (!active.current || request !== sequence.current || controller.signal.aborted) return;
      if (result.data.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The approval status does not match this customer.');
      setApproval(result.data); setError(null); setNow(Date.now());
      if (result.data.blockedReason === 'CASE_NOT_PENDING') onClosed(caseId);
    } catch (reason) { if (active.current && request === sequence.current && !controller.signal.aborted) { setApproval(null); onReady(caseId, false); setError(errorMessage(reason)); } }
    finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (active.current && request === sequence.current) setLoading(false);
    }
  }, [caseId, customerId, onReady, onClosed]);
  useEffect(() => {
    active.current = true; setApproval(null); onReady(caseId, false); void refresh();
    const interval = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      active.current = false; sequence.current++; inFlight.current?.abort(); inFlight.current = null;
      window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); onReady(caseId, false);
    };
  }, [caseId, onReady, refresh]);
  const expiry = approval?.expiresAt ? Date.parse(approval.expiresAt) : NaN;
  const activeGrant = approval?.approvalStatus === 'active' && Number.isFinite(expiry) && expiry > now;
  const ready = Boolean(activeGrant && (approval?.blockedReason === null || approval?.blockedReason === 'ACTIVE_APPROVAL'));
  useEffect(() => { onReady(caseId, ready); }, [caseId, ready, onReady]);
  return <div className="trace-panel" aria-label="Customer purchase approval" aria-busy={loading}><div className="trace-head"><h3>Customer purchase approval</h3><button className="button button-tertiary" type="button" onClick={() => void refresh(true)}>Refresh approval status</button></div><p>{!approval ? 'Approval status is not confirmed.' : activeGrant ? ready ? 'Active until ' + new Date(approval.expiresAt!).toLocaleString() : 'Approval remains active; fulfillment is blocked.' : approval.approvalStatus === 'expired' || Number.isFinite(expiry) && expiry <= now ? 'The customer approval has expired.' : approval.approvalStatus === 'missing' ? 'This request has no current customer approval.' : 'Approval status is not confirmed.'}</p>{approval?.blockedReason && approval.blockedReason !== 'ACTIVE_APPROVAL' && <p>{fulfillmentBlockedReason(approval.blockedReason)}</p>}{error && <p className="error-text" role="alert">{error}</p>}{authMode !== 'supabase' && <a className="inline-link" href={'/shop/' + encodeURIComponent(customerId) + '#fulfillment-' + encodeURIComponent(caseId)} target="_blank" rel="noreferrer">Open customer approval view <ArrowRight size={14} /></a>}<p className="muted-small">Only the customer can approve the existing item, quantity and total. Approval does not complete fulfillment.</p></div>;
}

export default function Operator() {
  return <Suspense fallback={<p className="loading-state" role="status">Opening exception inbox…</p>}><OperatorEntry /></Suspense>;
}

function OperatorEntry() {
  const { persona } = useDemoSession();
  const query = useSearchParams();
  const router = useRouter();
  const caseId = query?.get('caseId') ?? '';
  if (query?.has('caseId') && (query.getAll('caseId').length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(caseId))) return <div className="notice" role="status"><p>This fulfillment case link is invalid. Open the exception inbox and choose a case.</p><button className="button button-secondary" type="button" onClick={() => router.replace('/operator')}>Open exception inbox</button></div>;
  return <OperatorQueue key={(persona ?? 'loading') + ':' + caseId} requestedCaseId={caseId || undefined} />;
}

function OperatorQueue({ requestedCaseId }: { requestedCaseId?: string }) {
  const { persona, authMode } = useDemoSession();
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [runSummary, setRunSummary] = useState<RunSummary | null>(null);
  const [runEvents, setRunEvents] = useState<AgentEvent[]>([]);
  const [runEventTotal, setRunEventTotal] = useState(0);
  const [runEventNextCursor, setRunEventNextCursor] = useState<string | null>(null);
  const [runEventsLoading, setRunEventsLoading] = useState(false);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resolution, setResolution] = useState('');
  const [evidence, setEvidence] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CaseFilter>('open');
  const [search, setSearch] = useState('');
  const [casePage, setCasePage] = useState(0);
  const [caseCursor, setCaseCursor] = useState<string | undefined>();
  const [caseCursorStack, setCaseCursorStack] = useState<(string | undefined)[]>([]);
  const [caseNextCursor, setCaseNextCursor] = useState<string | null>(null);
  const [openTotal, setOpenTotal] = useState(0);
  const [resolvedTotal, setResolvedTotal] = useState(0);
  const [allTotal, setAllTotal] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [targetNotice, setTargetNotice] = useState<string | null>(null);
  const [approvalReadiness, setApprovalReadiness] = useState<{ caseId: string; ready: boolean } | null>(null);
  const selectedCaseRef = useRef(selectedCaseId); selectedCaseRef.current = selectedCaseId;
  const approvalChanged = useCallback((caseId: string, ready: boolean) => { if (selectedCaseRef.current === caseId) setApprovalReadiness({ caseId, ready }); }, []);
  const requestedHandled = useRef(false);
  const requestedTarget = useRef<HumanCase | null>(null);
  const activeQueue = useRef(false);
  const queueSequence = useRef(0);
  const runHistorySequence = useRef(0);
  const runHistoryController = useRef<AbortController | null>(null);
  const resolutionKeys = useRef(new Map<string, { signature: string; key: string }>());

  const refreshQueue = useCallback(async () => {
    if (!isStaffPersona(persona)) {
      setCases([]);
      setCustomers([]);
      setProducts([]);
      setPlaybooks([]);
      setRunSummary(null);
      setRunEvents([]);
      setRunEventTotal(0);
      setRunEventNextCursor(null);
      setRunEventsLoading(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const request = ++queueSequence.current;
    try {
      if (authMode === 'supabase') {
        const status = filter === 'all' ? undefined : filter === 'resolved' ? 'resolved' as const : 'open' as const;
        const pageResultPromise = getCasesPage({ q: search.trim() || undefined, status, cursor: caseCursor, limit: 20 });
        const countsPromise = Promise.all([
          getCasesPage({ q: search.trim() || undefined, status: 'pending', limit: 1 }),
          getCasesPage({ q: search.trim() || undefined, status: 'in_progress', limit: 1 }),
          getCasesPage({ q: search.trim() || undefined, status: 'resolved', limit: 1 }),
          getCasesPage({ q: search.trim() || undefined, limit: 1 }),
        ]);
        const preserveTarget = Boolean(requestedCaseId && (!requestedHandled.current || requestedTarget.current));
        const exactPromise = preserveTarget && requestedCaseId ? getCasesPage({ id: requestedCaseId, limit: 1 }) : Promise.resolve(null);
        const [caseResult, counts, exact, productResult] = await Promise.all([pageResultPromise, countsPromise, exactPromise, getCatalog()]);
        if (!activeQueue.current || request !== queueSequence.current) return;
        const target = exact?.data.items[0];
        const pageItems = target && !caseResult.data.items.some(item => item.id === target.id) ? [target, ...caseResult.data.items] : caseResult.data.items;
        const customerResults = await Promise.all([...new Set(pageItems.map(item => item.customerId))].map(id => getCustomer(id).catch(() => null)));
        if (!activeQueue.current || request !== queueSequence.current) return;
        if (preserveTarget) requestedTarget.current = target ?? null;
        setCases(pageItems);
        setCustomers(customerResults.flatMap(result => result ? [result.data] : []));
        setProducts(productResult.data);
        setPlaybooks([]);
        setDataMode(caseResult.dataMode);
        setCaseNextCursor(caseResult.data.nextCursor);
        setOpenTotal(counts[0].data.total + counts[1].data.total);
        setResolvedTotal(counts[2].data.total);
        setAllTotal(counts[3].data.total);
        if (target && requestedCaseId && !requestedHandled.current) {
          requestedHandled.current = true;
          requestedTarget.current = target;
          setSelectedCaseId(target.id);
          setFilter(target.state === 'resolved' ? 'resolved' : 'open');
          setTargetNotice(null);
        } else if (requestedCaseId && !requestedHandled.current) {
          requestedHandled.current = true;
          setSelectedCaseId(null);
          setTargetNotice('That fulfillment case was not found. Choose a case from the inbox.');
        } else if (preserveTarget && !target) {
          setSelectedCaseId(null);
          setTargetNotice('That fulfillment case is no longer available. Choose a case from the inbox.');
        } else {
          if (preserveTarget && target?.state === 'resolved' && filter === 'open') setFilter('resolved');
          const preservedTarget = requestedTarget.current;
          const shouldPreserveTarget = Boolean(preservedTarget && requestedCaseId && !caseCursor && !search.trim()
            && !pageItems.some(item => item.id === preservedTarget.id));
          const visibleItems = shouldPreserveTarget ? [preservedTarget!, ...pageItems] : pageItems;
          if (shouldPreserveTarget) setCases(visibleItems);
          setSelectedCaseId(current => current && visibleItems.some(item => item.id === current) ? current : requestedCaseId && current === null ? null : (visibleItems[0]?.id ?? null));
        }
        return;
      }
      const [caseResult, customerResult, productResult, playbookResult] = await Promise.all([
        getCases(), getCustomers(), getCatalog(), getPlaybooks(),
      ]);
      if (!activeQueue.current || request !== queueSequence.current) return;
      setCases(caseResult.data);
      setCustomers(customerResult.data);
      setProducts(productResult.data);
      setPlaybooks(playbookResult.data);
      setDataMode(caseResult.dataMode);
      if (requestedCaseId && !requestedHandled.current) {
        requestedHandled.current = true;
        const target = caseResult.data.find((item) => item.id === requestedCaseId);
        setSelectedCaseId(target?.id ?? null);
        if (target) { setFilter(target.state === 'resolved' ? 'resolved' : 'open'); setTargetNotice(null); }
        else setTargetNotice('That fulfillment case was not found. Choose a case from the inbox.');
      } else setSelectedCaseId((current) => current && caseResult.data.some((item) => item.id === current)
        ? current
        : requestedCaseId ? null : (caseResult.data.find((item) => item.state !== 'resolved') ?? caseResult.data[0])?.id ?? null);
    } catch (reason) {
      if (activeQueue.current && request === queueSequence.current) setError(errorMessage(reason));
    } finally {
      if (activeQueue.current && request === queueSequence.current) setLoading(false);
    }
  }, [authMode, caseCursor, filter, persona, requestedCaseId, search]);
  const approvalCaseClosed = useCallback((caseId: string) => { if (activeQueue.current && selectedCaseRef.current === caseId) void refreshQueue(); }, [refreshQueue]);

  useEffect(() => {
    activeQueue.current = true; void refreshQueue();
    window.addEventListener('ambassadors:workflow-updated', refreshQueue);
    return () => { activeQueue.current = false; queueSequence.current++; window.removeEventListener('ambassadors:workflow-updated', refreshQueue); };
  }, [refreshQueue]);

  const selectedCase = cases.find((item) => item.id === selectedCaseId) ?? null;
  const customer = selectedCase ? customers.find((item) => item.id === selectedCase.customerId) : undefined;
  const product = selectedCase ? products.find((item) => item.id === selectedCase.productId) : undefined;
  const casePlaybooks = selectedCase ? playbooks.filter((item) => item.sourceCaseId === selectedCase.id) : [];

  useEffect(() => {
    if (authMode !== 'supabase' || !selectedCase) return;
    const controller = new AbortController();
    let active = true;
    const selectedId = selectedCase.id;
    getCustomer(selectedCase.customerId).then(result => {
      if (active && activeQueue.current && selectedCaseRef.current === selectedId) setCustomers(current => current.some(item => item.id === result.data.id) ? current : [...current, result.data]);
    }).catch(() => {});
    getPlaybooksPage({ sourceCaseId: selectedCase.id, limit: 20 }, controller.signal).then(result => {
      if (active && activeQueue.current && selectedCaseRef.current === selectedId && !controller.signal.aborted) setPlaybooks(result.data.items);
    }).catch(() => {});
    return () => { active = false; controller.abort(); };
  }, [authMode, selectedCase?.customerId, selectedCase?.id]);

  const loadRunHistory = useCallback(async (caseId: string, runId: string, customerId: string, cursor?: string) => {
    runHistoryController.current?.abort();
    const controller = new AbortController();
    runHistoryController.current = controller;
    const request = ++runHistorySequence.current;
    const append = Boolean(cursor);
    if (append) setRunEventsLoading(true);
    else {
      setDetailLoading(true);
      setDetailError(null);
      setRunSummary(null);
      setRunEvents([]);
      setRunEventTotal(0);
      setRunEventNextCursor(null);
    }
    const current = () => activeQueue.current && selectedCaseRef.current === caseId && request === runHistorySequence.current && !controller.signal.aborted;
    try {
      if (append) {
        const page = await getRunEventsPage(runId, { cursor, limit: 20 }, controller.signal);
        if (!current()) return;
        setRunEvents(events => [...events, ...page.data.items]);
        setRunEventTotal(page.data.total);
        setRunEventNextCursor(page.data.nextCursor);
      } else {
        const [summary, page] = await Promise.all([getRunSummary(runId, controller.signal), getRunEventsPage(runId, { limit: 20 }, controller.signal)]);
        if (summary.data.customerId !== customerId) throw new ApiError('INVALID_RESPONSE', 'The run summary did not match this customer.');
        if (!current()) return;
        setRunSummary(summary.data);
        setRunEvents(page.data.items);
        setRunEventTotal(page.data.total);
        setRunEventNextCursor(page.data.nextCursor);
      }
      if (current()) setDetailError(null);
    } catch (reason) {
      if (current()) setDetailError(errorMessage(reason));
    } finally {
      if (runHistoryController.current === controller) runHistoryController.current = null;
      if (current()) {
        if (append) setRunEventsLoading(false);
        else setDetailLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setResolution('');
    setEvidence('');
    setReviewing(false);
    setDetailError(null);
    runHistoryController.current?.abort();
    runHistorySequence.current++;
    setRunSummary(null);
    setRunEvents([]);
    setRunEventTotal(0);
    setRunEventNextCursor(null);
    setRunEventsLoading(false);
    if (!selectedCase || dataMode !== 'live_demo') {
      setDetailLoading(false);
      return;
    }
    void loadRunHistory(selectedCase.id, selectedCase.runId, selectedCase.customerId);
    return () => { runHistoryController.current?.abort(); runHistorySequence.current++; };
  }, [dataMode, loadRunHistory, selectedCase?.id, selectedCase?.runId, selectedCase?.state]);

  const loadMoreRunHistory = useCallback(() => {
    if (!selectedCase || !runSummary || !runEventNextCursor || runEventsLoading) return;
    void loadRunHistory(selectedCase.id, runSummary.id, selectedCase.customerId, runEventNextCursor);
  }, [loadRunHistory, runEventNextCursor, runEventsLoading, runSummary, selectedCase]);

  async function submitResolution(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCase || submitting || !resolution.trim() || !evidence.trim() || dataMode !== 'live_demo') return;
    if (!reviewing) {
      setReviewing(true);
      return;
    }
    if (!approvalReadiness?.ready || approvalReadiness.caseId !== selectedCase.id) return;
    const signature = resolution.trim() + '\n' + evidence.trim();
    const previous = resolutionKeys.current.get(selectedCase.id);
    const idempotencyKey = previous?.signature === signature ? previous.key : createIdempotencyKey('case-resolve');
    resolutionKeys.current.set(selectedCase.id, { signature, key: idempotencyKey });
    const resolvingCaseId = selectedCase.id;
    setSubmitting(true);
    setError(null);
    try {
      const response = await resolveCase(selectedCase.id, {
        operatorId: 'operator_demo',
        resolution: resolution.trim(),
        storeId: 'SF-STORE',
        evidence: evidence.trim(),
        idempotencyKey,
      });
      if (!activeQueue.current) return;
      setCases((current) => current.map((item) => item.id === response.data.id ? response.data : item));
      if (selectedCaseRef.current !== resolvingCaseId) { notifyWorkflowChanged(); return; }
      const playbookResult = authMode === 'supabase'
        ? await getPlaybooksPage({ sourceCaseId: resolvingCaseId, limit: 20 })
        : await getPlaybooks();
      if (!activeQueue.current) return;
      if (selectedCaseRef.current !== resolvingCaseId) { notifyWorkflowChanged(); return; }
      await loadRunHistory(resolvingCaseId, response.data.runId, selectedCase.customerId);
      if (!activeQueue.current || selectedCaseRef.current !== resolvingCaseId) { notifyWorkflowChanged(); return; }
      setPlaybooks('items' in playbookResult.data ? playbookResult.data.items : playbookResult.data);
      setReviewing(false);
      setFilter('all');
      notifyWorkflowChanged();
    } catch (reason) {
      if (activeQueue.current && selectedCaseRef.current === resolvingCaseId) setError(errorMessage(reason));
      if (activeQueue.current && (!(reason instanceof ApiError) || ['NETWORK_ERROR', 'INVALID_RESPONSE', 'HTTP_ERROR'].includes(reason.code))) void refreshQueue();
    } finally {
      if (activeQueue.current) setSubmitting(false);
    }
  }

  const customerNames = new Map(customers.map(item => [item.id, item.name]));
  const productNames = new Map(products.map(item => [item.id, item.name]));
  const matchingCases = authMode === 'supabase' ? cases : filterCases(cases, filter).filter(item => [item.id, item.summary, item.failureCode, customerNames.get(item.customerId) ?? item.customerId].join(' ').toLowerCase().includes(search.toLowerCase()));
  const page = authMode === 'supabase' ? caseCursorStack.length : Math.min(casePage, Math.max(0, Math.ceil(matchingCases.length / 20) - 1));
  const visibleCases = authMode === 'supabase' ? matchingCases : matchingCases.slice(page * 20, page * 20 + 20);
  const openCount = authMode === 'supabase' ? openTotal : cases.filter((item) => item.state !== 'resolved').length;
  const resolvedCount = authMode === 'supabase' ? resolvedTotal : cases.length - openCount;
  const displayedTotal = authMode === 'supabase' ? (filter === 'all' ? allTotal : filter === 'resolved' ? resolvedTotal : openTotal) : matchingCases.length;
  const attempted = runEvents.filter((event) => event.type === 'tool_called' || event.type === 'tool_failed');
  const canResolve = dataMode === 'live_demo';
  const canComplete = canResolve && approvalReadiness?.caseId === selectedCase?.id && approvalReadiness?.ready === true;

  return (
    <>
      <PageTitle
        eyebrow="CUSTOMER OPERATIONS"
        title="Exception inbox"
        description="Review blocked orders, complete fulfillment, and save evidence for manager review."
      />
      {!persona && <div className="notice" role="status">Choose Operator or Manager under Role to load the case queue.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {targetNotice && <p className="notice" role="status">{targetNotice}</p>}
      {isStaffPersona(persona) && (
        <>
          <div className="operations-path" aria-label="Exception resolution process"><span>01 · Investigate</span><ArrowRight size={13} /><span>02 · Record evidence</span><ArrowRight size={13} /><Link href="/approvals">03 · Approve procedure</Link><ArrowRight size={13} /><Link href="/intelligence">04 · Inspect reuse</Link></div>
          <div className="data-toolbar">
            <button type="button" className="button button-secondary" disabled={loading || submitting} onClick={() => void refreshQueue()}>Refresh inbox</button>
            <span className={canResolve ? 'source-badge live' : 'source-badge'}>
              {canResolve ? persona === 'manager_demo' ? 'Manager review queue' : 'Operator queue' : dataMode === 'seeded' ? 'Seeded sample queue · resolution disabled' : 'Data source not reported'}
            </span>
          </div>
          {loading && !cases.length ? <div className="panel loading-state" role="status">Loading cases and customer context…</div> : !cases.length ? (
            <div className="panel empty-state">No human cases are recorded. Complete a customer request that needs operator help to create one.</div>
          ) : (
            <div className="operator-layout">
              <section className="panel case-list-panel" aria-labelledby="inbox-title">
                <div className="eyebrow">Cases</div>
                <h2 id="inbox-title">Operator inbox</h2>
                <div className="segmented" role="group" aria-label="Filter cases">
                  {([['open', `Open · ${openCount}`], ['resolved', `Resolved · ${resolvedCount}`], ['all', `All · ${authMode === 'supabase' ? allTotal : cases.length}`]] as const).map(([value, label]) => (
                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => { requestedTarget.current = null; setFilter(value); setCasePage(0); setCaseCursor(undefined); setCaseCursorStack([]); setCaseNextCursor(null); }}>{label}</button>
                  ))}
                </div>
                <label className="queue-search">Search cases<input type="search" value={search} placeholder={authMode === 'supabase' ? 'Issue or case ID' : 'Customer, issue, or case ID'} onChange={event => { requestedTarget.current = null; setSearch(event.target.value); setCasePage(0); setCaseCursor(undefined); setCaseCursorStack([]); setCaseNextCursor(null); }} /></label>
                <div className="queue-pagination"><span>{displayedTotal} matching cases</span><button type="button" disabled={loading || submitting || page === 0} onClick={() => { requestedTarget.current = null; if (authMode === 'supabase') { const previous = caseCursorStack.at(-1); setCaseCursorStack(caseCursorStack.slice(0, -1)); setCaseCursor(previous); } else setCasePage(page - 1); }}>Previous</button><span>{page + 1} / {authMode === 'supabase' ? (caseNextCursor ? '…' : Math.max(1, page + 1)) : Math.max(1, Math.ceil(matchingCases.length / 20))}</span><button type="button" disabled={loading || submitting || (authMode === 'supabase' ? !caseNextCursor : (page + 1) * 20 >= matchingCases.length)} onClick={() => { requestedTarget.current = null; if (authMode === 'supabase' && caseNextCursor) { setCaseCursorStack([...caseCursorStack, caseCursor]); setCaseCursor(caseNextCursor); } else setCasePage(page + 1); }}>Next</button></div>
                {visibleCases.length ? (
                  <div className="case-list">
                    {visibleCases.map((item) => (
                      <button
                        className="case-select"
                        type="button"
                        key={item.id}
                        aria-pressed={selectedCaseId === item.id}
                        onClick={() => { requestedHandled.current = true; requestedTarget.current = null; setTargetNotice(null); setSelectedCaseId(item.id); }}
                      >
                        <span className={`case-dot case-dot-${item.state}`} aria-hidden="true" />
                        <span>
                          <strong>{formatCode(item.failureCode)}</strong>
                          <small>{customerNames.get(item.customerId) ?? item.customerId} · {productNames.get(item.productId) ?? item.productId}</small>
                          <span className={`status-tag status-${item.state}`}>{item.state.replace('_', ' ')}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                ) : <p className="empty-state">{filter === 'open' ? 'No open cases. Everything in the queue is resolved.' : 'No cases match this filter.'}</p>}
              </section>
              {selectedCase && (
                <section className="panel case-detail" aria-labelledby="case-title">
                  <div className="case-detail-head">
                    <div className="eyebrow">Case context</div>
                    <span className={`status-tag status-${selectedCase.state}`}>{selectedCase.state.replace('_', ' ')}</span>
                  </div>
                  <h2 id="case-title">{product?.beauty && selectedCase.failureCode === 'STORE_FULFILLMENT_RULE_MISSING' ? selectedCase.state === 'resolved' ? 'Reserve fulfillment completed' : 'Reserve fulfillment needs review' : selectedCase.summary}</h2>
                  <details className="operator-case-details"><summary>Case details</summary><p>{selectedCase.summary}</p><div className="workflow-ids"><span>Case <code>{selectedCase.id}</code></span><span>Run <code>{selectedCase.runId}</code></span><span>Failure <code>{selectedCase.failureCode}</code></span></div></details>
                  <div className="case-context-grid case-context-grid-4">
                    <div><small>Customer</small><strong>{customer?.name ?? selectedCase.customerId}</strong>{customer && <em>{customer.beauty ? customer.beauty.routineInterests.join(' · ') + (customer.beauty.vipEarlyAccess ? ' · VIP' : '') : customer.segment.replace('_', ' ') + ' · size ' + customer.size}</em>}</div>
                    <div><small>Product</small><strong>{product?.name ?? selectedCase.productId}</strong>{product && <em>{'$' + (product.priceCents / 100).toFixed(2)} · {product.beauty ? product.beauty.benefits.join(' · ') : product.color}</em>}</div>
                    <div><small>Budget check</small><strong>{customer && product ? (product.priceCents <= customer.budgetCents ? 'Within budget' : 'Over budget') : 'Unknown'}</strong>{customer && <em>Budget {'$' + (customer.budgetCents / 100).toFixed(0)}</em>}</div>
                    <div><small>Suggested location</small><strong>{product?.beauty && selectedCase.locationSuggestion === 'SF-STORE' ? 'Reserve location' : selectedCase.locationSuggestion ?? 'Not provided'}</strong><em>{product?.beauty && selectedCase.locationSuggestion === 'SF-STORE' ? 'SF-STORE · server recommendation' : 'Suggested by the server'}</em></div>
                  </div>
                  {selectedCase.state !== 'resolved' && <CasePurchaseApproval key={selectedCase.id} caseId={selectedCase.id} customerId={selectedCase.customerId} onReady={approvalChanged} onClosed={approvalCaseClosed} />}
                  <CaseWorkPanel key={'work-' + selectedCase.id + ':' + selectedCase.state} caseId={selectedCase.id} caseState={selectedCase.state} />
                  {detailLoading && <p className="muted-small" role="status">Loading persisted run trace…</p>}
                  {detailError && !runSummary && <p className="error-text" role="alert">{detailError}</p>}
                  {dataMode === 'seeded' && <div className="notice">This case is sample data. It has no persisted run or resolution, and write actions are disabled.</div>}
                  {runSummary && <RunEventTimeline className="trace-panel operator-action-history" title={'Action history · ' + attempted.length + ' loaded tool attempts'} runId={runSummary.id} events={runEvents} total={runEventTotal} nextCursor={runEventNextCursor} loading={runEventsLoading} error={detailError ?? undefined} onLoadMore={runEventNextCursor ? loadMoreRunHistory : undefined} />}
                  {selectedCase.state === 'resolved' ? (
                    <div className="success-panel" role="status">
                      <strong>Fulfillment completed.</strong>
                      <p>{selectedCase.resolution}</p>
                      <p>Evidence: {selectedCase.evidence}</p>
                      {runSummary?.receiptId && <p>Receipt ID: <code>{runSummary.receiptId}</code></p>}
                      {selectedCase.operatorMinutes !== undefined && <small className="muted-small">Database RPC elapsed estimate: {selectedCase.operatorMinutes} minute(s); this is not measured operator UI time.</small>}
                    </div>
                  ) : persona === 'operator_demo' ? (
                    <form className="resolution-form" onSubmit={submitResolution}>
                      <div className="eyebrow">Complete fulfillment</div>
                      {!reviewing && <button className="button button-secondary" type="button" onClick={() => {
                        setResolution('Fulfill the consented order from SF-STORE under ' + (customers.find(customer => customer.id === selectedCase.customerId)?.beauty ? 'Dew Edit' : 'Northline') + ' standing policy for orders up to $100.');
                        setEvidence('Policy review: SF-STORE fulfillment only, order value at most $100, and existing product-scoped customer consent required. The server validates stock and consent before creating the receipt.');
                      }}>Use resolution notes</button>}
                      {!reviewing ? (
                        <>
                          <label>{product?.beauty ? 'Fulfillment location' : 'Store location'}
                            <select value="SF-STORE" disabled>
                              <option value="SF-STORE">{product?.beauty ? 'Reserve location · SF-STORE' : 'SF-STORE · fulfillment location'}</option>
                            </select>
                          </label>
                          <label>Resolution
                            <textarea value={resolution} onChange={(event) => setResolution(event.target.value)} minLength={10} maxLength={2000} required placeholder="Describe how the consented order was completed under existing policy." aria-describedby="resolution-count" />
                            <small className="field-hint" id="resolution-count">{resolution.trim().length}/2000 · at least 10 characters</small>
                          </label>
                          <label>Evidence from operator
                            <textarea value={evidence} onChange={(event) => setEvidence(event.target.value)} minLength={10} maxLength={2000} required placeholder="Record what you confirmed about stock, the linked customer consent, and policy limits." aria-describedby="evidence-count" />
                            <small className="field-hint" id="evidence-count">{evidence.trim().length}/2000 · at least 10 characters</small>
                          </label>
                          <button className="button button-secondary" type="submit" disabled={!canResolve || resolution.trim().length < 10 || evidence.trim().length < 10}>
                            <ClipboardCheck size={15} aria-hidden="true" /> Review resolution
                          </button>
                          {!canResolve && <small className="muted-small">Resolution requires the isolated persisted demo database.</small>}
                        </>
                      ) : (
                        <div className="review-panel" aria-live="polite">
                          <strong>Review before submitting</strong>
                          <p>Submitting persists this resolution and its evidence to the case, completes the simulated store fulfillment, and proposes a playbook. The playbook stays inactive until a manager approves it separately.</p>
                          <dl className="scope-list">
                            <div><dt>Case</dt><dd>{selectedCase.id}</dd></div>
                            <div><dt>Operator</dt><dd title="Actor: operator_demo">Operator</dd></div>
                            <div><dt>Store</dt><dd>SF-STORE</dd></div>
                          </dl>
                          <div className="review-text"><small>Resolution</small><p>{resolution.trim()}</p></div>
                          <div className="review-text"><small>Evidence</small><p>{evidence.trim()}</p></div>
                          <div className="modal-actions review-actions">
                            <button className="button button-secondary" type="button" onClick={() => setReviewing(false)} disabled={submitting}><Pencil size={14} aria-hidden="true" /> Edit</button>
                            <button className="button button-primary" type="submit" disabled={!canComplete || submitting}>
                              {submitting ? 'Saving resolution…' : !canComplete ? 'Waiting for customer approval' : 'Complete resolution and propose playbook'}
                            </button>
                          </div>
                        </div>
                      )}
                    </form>
                  ) : (
                    <div className="notice" role="status">Fulfillment resolution is available to Operators. Use Case work to assign, triage, or record internal notes.</div>
                  )}
                  {casePlaybooks.map((item) => (
                    <div className="playbook-summary" key={item.id}>
                      <div className="case-detail-head">
                        <div className="eyebrow">Proposed learning</div>
                        <span className={`status-tag status-${item.status}`}>{item.status}{item.status === 'approved' ? (item.enabled ? ' · enabled' : ' · disabled') : ' · not active'}</span>
                      </div>
                      <strong>{formatCode(item.code)}</strong>
                      <p>{item.description}</p>
                      <dl className="scope-list">
                        <div><dt>Max order value</dt><dd>{'$' + (item.constraints.maxOrderValueCents / 100).toFixed(2)}</dd></div>
                        <div><dt>Store stock at least</dt><dd>{item.constraints.storeStockGte}</dd></div>
                        <div><dt>Customer consent</dt><dd>{item.constraints.customerConsentRequired ? 'Required' : 'Not required'}</dd></div>
                      </dl>
                      {item.status === 'proposed' && <p className="muted-small">A manager must review this proposal in Approvals before it can be reused.</p>}
                      <Link className="inline-link" href="/approvals">Review procedure in Approvals <ArrowRight size={14} aria-hidden="true" /></Link>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
