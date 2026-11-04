'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { RecoveryApprovalQueue } from '@/components/RecoveryApprovalQueue';
import { PlaybookReviewCard } from '@/components/PlaybookReviewCard';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { ApiError, errorMessage, getCases, getCasesPage, getDashboard, getPlaybooks, getPlaybooksPage, isStaffPersona, notifyWorkflowChanged, type DataMode } from '@/lib/api-client';
import { getRunEventsPage, getRunSummary } from '@/lib/client/run-history';
import { formatCode } from '@/lib/client/dashboard-format';
import { submitPlaybookReview, type ReviewDecision, type ReviewKeyStore } from '@/lib/client/playbook-review';
import type { AgentEvent, HumanCase, Playbook } from '@/contracts';
import type { RunSummary } from '@/contracts/run-history';
import styles from './approvals.module.css';

type RunTrace = { summary: RunSummary; events: AgentEvent[]; total: number; nextCursor: string | null; loading: boolean; error?: string };

export default function ApprovalsPage() {
  const { persona, customers, authMode } = useDemoSession();
  const session = useRef(persona); session.current = persona;
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [previousCursors, setPreviousCursors] = useState<(string | undefined)[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [proposalTotal, setProposalTotal] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [traces, setTraces] = useState<Record<string, RunTrace>>({});
  const [traceErrors, setTraceErrors] = useState<Record<string, string>>({});
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewed, setReviewed] = useState<Record<string, string | undefined>>({});
  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<{ id: string; decision: ReviewDecision } | null>(null);
  const busyRef = useRef(false);
  const [lastDecision, setLastDecision] = useState<Playbook | null>(null);
  const generation = useRef(0);
  const inFlight = useRef<number | null>(null);
  const keys = useRef<ReviewKeyStore>(new Map());
  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona) || session.current !== persona || document.hidden || inFlight.current === generation.current || busyRef.current) return;
    const request = ++generation.current;
    const current = () => request === generation.current && session.current === persona;
    inFlight.current = request; setRefreshing(true);
    try {
      const [proposals, metrics] = await Promise.all([authMode === 'supabase' ? getPlaybooksPage({ status: 'proposed', cursor, limit: 20 }) : getPlaybooks(), getDashboard()]);
      if (!current()) return;
      const page = 'items' in proposals.data ? proposals.data : null;
      const items = page ? page.items : proposals.data as Playbook[];
      const sourceCases = authMode === 'supabase'
        ? { data: (await Promise.all([...new Set(items.map(item => item.sourceCaseId))].map(id => getCasesPage({ id, limit: 1 })))).flatMap(result => result.data.items) }
        : await getCases();
      if (!current()) return;
      setPlaybooks(items); setNextCursor(page?.nextCursor ?? null); setProposalTotal(page?.total ?? items.filter(item => item.status === 'proposed').length); setCases(sourceCases.data); setDataMode(metrics.dataMode === 'unknown' ? metrics.data.dataMode : metrics.dataMode); setLoaded(true); setError(null); setTraces({}); setTraceErrors({});
      const runIds = [...new Set(items.filter((item) => item.status === 'proposed').flatMap((item) => { const source = sourceCases.data.find((candidate) => candidate.id === item.sourceCaseId); return source ? [source.runId] : []; }))];
      const traceResults = await Promise.allSettled(runIds.map(async id => {
        const source = sourceCases.data.find(candidate => candidate.runId === id);
        if (!source) throw new ApiError('INVALID_RESPONSE', 'The source case disappeared while loading its run history.');
        const [summary, events] = await Promise.all([getRunSummary(id), getRunEventsPage(id, { limit: 20 })]);
        if (summary.data.customerId !== source.customerId) throw new ApiError('INVALID_RESPONSE', 'The run summary did not match its source customer.');
        return { summary: summary.data, events: events.data };
      }));
      if (!current()) return;
      const nextTraces: Record<string, RunTrace> = {};
      const nextErrors: Record<string, string> = {};
      traceResults.forEach((result, index) => { if (result.status === 'fulfilled') nextTraces[runIds[index]] = { summary: result.value.summary, events: result.value.events.items, total: result.value.events.total, nextCursor: result.value.events.nextCursor, loading: false }; else nextErrors[runIds[index]] = errorMessage(result.reason); });
      setTraces(nextTraces); setTraceErrors(nextErrors);
    } catch (reason) { if (current()) setError(errorMessage(reason)); }
    finally { if (inFlight.current === request) inFlight.current = null; if (current()) setRefreshing(false); }
  }, [authMode, cursor, persona]);
  const loadMoreTrace = useCallback(async (sourceCaseId: string, runId: string) => {
    const actor = persona;
    const startedGeneration = generation.current;
    const source = cases.find(item => item.id === sourceCaseId);
    if (!source || source.runId !== runId) return;
    const trace = traces[runId];
    if (!trace?.nextCursor || trace.loading) return;
    const cursorAtStart = trace.nextCursor;
    if (session.current !== actor || generation.current !== startedGeneration) return;
    setTraces(current => current[runId] && current[runId].nextCursor === cursorAtStart ? { ...current, [runId]: { ...current[runId], loading: true, error: undefined } } : current);
    try {
      const page = await getRunEventsPage(runId, { cursor: cursorAtStart, limit: 20 });
      if (generation.current !== startedGeneration || session.current !== actor) return;
      setTraces(current => {
        const latest = current[runId];
        if (!latest || latest.summary.id !== runId || latest.nextCursor !== cursorAtStart) return current;
        return { ...current, [runId]: { ...latest, events: [...latest.events, ...page.data.items], total: page.data.total, nextCursor: page.data.nextCursor, loading: false, error: undefined } };
      });
    } catch (reason) {
      if (generation.current !== startedGeneration || session.current !== actor) return;
      setTraces(current => {
        const latest = current[runId];
        return !latest || latest.summary.id !== runId || latest.nextCursor !== cursorAtStart ? current : { ...current, [runId]: { ...latest, loading: false, error: errorMessage(reason) } };
      });
    }
  }, [cases, persona, traces]);
  useEffect(() => {
    generation.current++;
    setTraces({}); setTraceErrors({});
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('ambassadors:workflow-updated', visible);
    return () => { generation.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); window.removeEventListener('ambassadors:workflow-updated', visible); };
  }, [refresh]);
  async function decide(playbook: Playbook, decision: ReviewDecision) {
    if (busyRef.current) return;
    const actor = persona;
    busyRef.current = true; generation.current++; setBusy({ id: playbook.id, decision }); setDecisionErrors((current) => ({ ...current, [playbook.id]: '' }));
    try {
      const response = await submitPlaybookReview({ playbook, decision, notes: notes[playbook.id] ?? '', reviewedScope: reviewed[playbook.id], persona: actor, dataMode, keys: keys.current });
      if (session.current !== actor) return;
      setPlaybooks((current) => current.map((item) => item.id === response.data.id ? response.data : item));
      setLastDecision(response.data); setReviewed((current) => ({ ...current, [playbook.id]: undefined }));
      notifyWorkflowChanged();
    } catch (reason) { if (session.current === actor) setDecisionErrors((current) => ({ ...current, [playbook.id]: errorMessage(reason) })); }
    finally { busyRef.current = false; if (session.current === actor) { setBusy(null); void refresh(); } }
  }
  const pending = playbooks.filter((item) => item.status === 'proposed');
  const canDecide = persona === 'manager_demo' && dataMode === 'live_demo';
  return <>
    <PageTitle eyebrow="MANAGER REVIEW" title="Decide what can run next." description="Review operator evidence and the exact scope of proposed playbooks and goodwill offers before approval." />
    <RecoveryApprovalQueue key={persona ?? 'loading'} />
    <div className={styles.toolbar}><div><strong>{loaded ? proposalTotal + (proposalTotal === 1 ? ' playbook proposal awaiting review' : ' playbook proposals awaiting review') : 'Loading review queue…'}</strong><span>{persona === 'manager_demo' ? 'Your decisions are recorded with review notes.' : 'Read-only review · Manager applies decisions.'}</span></div><button type="button" className="button button-secondary" disabled={Boolean(busy) || refreshing} onClick={() => void refresh()}><RefreshCw size={13} />Refresh queue</button></div>
    {!persona && <p className="notice" role="status">Choose Operator or Manager under Role to load the review queue.</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {loaded && dataMode !== 'live_demo' && <p className="notice">{dataMode === 'seeded' ? 'Illustrative proposals are read-only. Decisions require persisted workflow data.' : 'Data provenance was not reported. Decisions are unavailable.'}</p>}
    {lastDecision && <div className={styles.result} role="status"><strong>Decision recorded: {lastDecision.status}.</strong><p>{formatCode(lastDecision.code)} {lastDecision.status === 'approved' ? 'is approved and staged; activation remains a separate Manager action' : 'remains inactive; no rollout was activated'}{lastDecision.approvedBy ? ' · recorded by ' + lastDecision.approvedBy : ''}. No customer order was placed by this review.</p><Link href={'/workflows/playbooks/' + encodeURIComponent(lastDecision.id)}>Inspect rollout detail</Link></div>}
    {isStaffPersona(persona) && !loaded && !error && <div className="panel loading-state" role="status">Loading proposals and source evidence…</div>}
    {loaded && !refreshing && pending.length === 0 && <section className={styles.empty}><h2>No playbooks awaiting review.</h2><p>When an operator resolves an exception and proposes a playbook, its evidence and scope appear here for manager review.</p><Link href="/operator" className="button button-secondary">Open exception inbox</Link><Link href="/intelligence" className="button button-tertiary">View recorded outcomes</Link></section>}
    {authMode === 'supabase' && isStaffPersona(persona) && <div className="queue-pagination" aria-label="Proposal pages"><button type="button" disabled={!previousCursors.length || refreshing || Boolean(busy)} onClick={() => { setCursor(previousCursors.at(-1)); setPreviousCursors(previousCursors.slice(0, -1)); }}>Previous</button><span>Page {previousCursors.length + 1} · {proposalTotal} awaiting review</span><button type="button" disabled={!nextCursor || refreshing || Boolean(busy)} onClick={() => { if (nextCursor) { setPreviousCursors([...previousCursors, cursor]); setCursor(nextCursor); } }}>Next</button></div>}
    {isStaffPersona(persona) && pending.map((playbook) => { const sourceCase = cases.find((item) => item.id === playbook.sourceCaseId); const trace = sourceCase ? traces[sourceCase.runId] : undefined; return <PlaybookReviewCard key={playbook.id} playbook={playbook} sourceCase={sourceCase} sourceRun={trace?.summary} sourceEvents={trace?.events} sourceEventTotal={trace?.total} sourceEventNextCursor={trace?.nextCursor} sourceEventLoading={trace?.loading || refreshing} onLoadMoreSourceEvents={trace?.nextCursor && sourceCase ? () => void loadMoreTrace(sourceCase.id, sourceCase.runId) : undefined} traceError={trace?.error ?? (sourceCase ? traceErrors[sourceCase.runId] : undefined)} customerName={customers.find((customer) => customer.id === sourceCase?.customerId)?.name ?? sourceCase?.customerId ?? 'Not reported'} canDecide={canDecide} busy={busy?.id === playbook.id ? busy.decision : null} disabled={Boolean(busy) || refreshing} notes={notes[playbook.id] ?? ''} reviewedScope={reviewed[playbook.id]} error={decisionErrors[playbook.id]} onNotes={(value) => setNotes((current) => ({ ...current, [playbook.id]: value }))} onReview={(value) => setReviewed((current) => ({ ...current, [playbook.id]: value }))} onDecision={(decision) => void decide(playbook, decision)} />; })}
  </>;
}
