'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PageTitle } from '@/components/PageTitle';
import { MetricCard } from '@/components/MetricCard';
import { useDemoSession } from '@/components/DemoSessionProvider';
import {
  approvePlaybook,
  createIdempotencyKey,
  errorMessage,
  getCases,
  getDashboard,
  getPlaybooks,
  getRun,
  isStaffPersona,
  notifyWorkflowChanged,
  type DataMode,
} from '@/lib/api-client';
import type { AgentRun, DashboardMetrics, HumanCase, Playbook } from '@/contracts';

const DEFAULT_NOTES = 'Reviewed scope and verified consent, stock, and price checks remain mandatory.';

export default function Intelligence() {
  const { persona } = useDemoSession();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [runs, setRuns] = useState<Record<string, AgentRun>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const approvalKeys = useRef(new Map<string, { signature: string; key: string }>());

  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona)) {
      setMetrics(null);
      setPlaybooks([]);
      setCases([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [metricResult, playbookResult, caseResult] = await Promise.all([
        getDashboard(),
        getPlaybooks(),
        getCases(),
      ]);
      setMetrics(metricResult.data);
      setDataMode(metricResult.dataMode === 'unknown' ? metricResult.data.dataMode : metricResult.dataMode);
      setPlaybooks(playbookResult.data);
      setCases(caseResult.data);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [persona]);

  useEffect(() => {
    void refresh();
    window.addEventListener('ambassadors:workflow-updated', refresh);
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => { window.removeEventListener('ambassadors:workflow-updated', refresh); window.clearInterval(interval); };
  }, [refresh]);

  useEffect(() => {
    if (dataMode !== 'live_demo' || !isStaffPersona(persona) || !playbooks.length || !cases.length) {
      setRuns({});
      return;
    }
    let active = true;
    Promise.all(playbooks.map(async (playbook) => {
      const sourceCase = cases.find((item) => item.id === playbook.sourceCaseId);
      if (!sourceCase) return null;
      try {
        const result = await getRun(sourceCase.runId);
        return [playbook.id, result.data] as const;
      } catch {
        return null;
      }
    })).then((results) => {
      if (active) setRuns(Object.fromEntries(results.filter((entry): entry is NonNullable<typeof entry> => entry !== null)));
    });
    return () => { active = false; };
  }, [persona, dataMode, playbooks, cases]);

  async function submitApproval(event: FormEvent<HTMLFormElement>, playbook: Playbook) {
    event.preventDefault();
    const reviewNotes = (notes[playbook.id] ?? DEFAULT_NOTES).trim();
    if (persona !== 'manager_demo' || dataMode !== 'live_demo' || reviewNotes.length < 10) return;
    const previous = approvalKeys.current.get(playbook.id);
    const idempotencyKey = previous?.signature === reviewNotes ? previous.key : createIdempotencyKey('playbook-approve');
    approvalKeys.current.set(playbook.id, { signature: reviewNotes, key: idempotencyKey });
    setBusyId(playbook.id);
    setError(null);
    try {
      await approvePlaybook(playbook.id, {
        approverId: 'manager_demo',
        decision: 'approve',
        notes: reviewNotes,
        idempotencyKey,
      });
      approvalKeys.current.delete(playbook.id);
      await refresh();
      notifyWorkflowChanged();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusyId(null);
    }
  }

  const canRead = isStaffPersona(persona);
  const canApprove = persona === 'manager_demo' && dataMode === 'live_demo';

  return (
    <>
      <PageTitle
        eyebrow="LEARNING + OBSERVABILITY"
        title="Every exception is future capability."
        description="Review event-derived outcomes and approve only the narrow workflow that an operator proposed from a persisted resolution."
      />
      <section className="intelligence-agent-link"><div><strong>Customer agents</strong><p>Inspect each customer's brain, task checkpoints, recommendations, and prepared outreach.</p></div><Link className="button button-secondary" href="/agent-lab">Open Agent Lab <span aria-hidden="true">→</span></Link></section>
      {!persona && <div className="notice" role="status">Choose Operator or Manager under View as to load workflow learning.</div>}
      {persona && !canRead && <div className="notice" role="status">Choose Operator or Manager under View as to inspect metrics and playbooks.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {canRead && (
        <>
          <div className="data-toolbar">
            <span className={dataMode === 'live_demo' ? 'source-badge live' : 'source-badge'}>
              {dataMode === 'live_demo' ? 'Event-derived persisted metrics' : dataMode === 'seeded' ? 'Seeded illustrative metrics · approvals disabled' : 'Data source not reported'}
            </span>
          </div>
          {loading && !metrics ? <div className="panel loading-state" role="status">Loading workflow metrics and playbooks…</div> : metrics && (
            <>
              <section className="metric-grid">
                <MetricCard label="Requests" value={metrics.totalRequests} sub={dataMode === 'live_demo' ? 'Derived from persisted events' : 'Illustrative sample'} />
                <MetricCard label="Completed outcomes" value={metrics.completedOutcomes} sub="Receipt-backed outcomes" />
                <MetricCard label="Operator minutes" value={metrics.operatorMinutes} sub="Database RPC elapsed estimate" />
                <MetricCard label="Approved reuses" value={metrics.automatedPlaybookReuses} sub="Recorded playbook reuse events" />
              </section>
              <div className="two-up">
                <section className="panel">
                  <div className="eyebrow">ROOT-CAUSE INTELLIGENCE</div>
                  <h2>Top failure modes</h2>
                  {metrics.topFailureCodes.length ? metrics.topFailureCodes.map((item) => (
                    <div className="data-row" key={item.code}><span>{item.code.replaceAll('_', ' ')}</span><strong>{item.count}</strong></div>
                  )) : <p className="empty-state">No recorded failure codes.</p>}
                </section>
                <section className="panel">
                  <div className="eyebrow">SAFE WORKFLOW LEARNING</div>
                  <h2>Proposed playbooks</h2>
                  {playbooks.length ? playbooks.map((playbook) => {
                    const sourceCase = cases.find((item) => item.id === playbook.sourceCaseId);
                    const sourceRun = runs[playbook.id];
                    const reviewNotes = notes[playbook.id] ?? DEFAULT_NOTES;
                    return (
                      <article className="playbook" key={playbook.id}>
                        <strong>{playbook.code.replaceAll('_', ' ')}</strong>
                        <p>{playbook.description}</p>
                        <span className="tag">{playbook.status} · {playbook.enabled ? 'enabled' : 'not active'}</span>
                        <dl className="scope-list">
                          <div><dt>Maximum order value</dt><dd>{'$' + (playbook.constraints.maxOrderValueCents / 100).toFixed(2)}</dd></div>
                          <div><dt>Minimum store stock</dt><dd>{playbook.constraints.storeStockGte}</dd></div>
                          <div><dt>Customer consent</dt><dd>{playbook.constraints.customerConsentRequired ? 'Required' : 'Not required'}</dd></div>
                          <div><dt>Source case</dt><dd>{sourceCase ? sourceCase.id : playbook.sourceCaseId}</dd></div>
                          {playbook.approvedBy && <div><dt>Approved by</dt><dd>{playbook.approvedBy}</dd></div>}
                        </dl>
                        {sourceRun && <div className="approval-event">
                          <strong>Source run event trace</strong>
                          {sourceRun.events.filter((item) => item.type === 'human_resolved' || item.type === 'playbook_proposed' || item.type === 'playbook_approved').map((item) => (
                            <p key={item.id}>{item.type.replaceAll('_', ' ')} · {item.summary}</p>
                          ))}
                        </div>}
                        {playbook.status === 'proposed' && (
                          <form className="approval-form" onSubmit={(event) => void submitApproval(event, playbook)}>
                            <label>Manager review notes
                              <textarea value={reviewNotes} onChange={(event) => setNotes((current) => ({ ...current, [playbook.id]: event.target.value }))} minLength={10} maxLength={2000} required />
                            </label>
                            <button className="button button-primary" type="submit" disabled={!canApprove || busyId === playbook.id || reviewNotes.trim().length < 10}>
                              {busyId === playbook.id ? 'Recording manager approval…' : 'Approve as manager'}
                            </button>
                            {!canApprove && <small className="muted-small">{dataMode !== 'live_demo' ? 'Approval requires the isolated persisted demo database.' : 'Choose Manager under View as to review and approve this playbook.'}</small>}
                          </form>
                        )}
                      </article>
                    );
                  }) : <p className="empty-state">No playbook proposals are recorded.</p>}
                </section>
              </div>
              <section className="panel retry-guidance">
                <div className="eyebrow">NEXT REQUEST</div>
                <h2>Test reuse with fresh customer consent</h2>
                <p>After a manager approves the playbook, choose Maya Chen under View as and request the same product again. The customer flow will issue a new scoped consent before calling the automatic retry endpoint.</p>
                <Link className="inline-link" href="/customers/maya">Open Maya's customer experience <span aria-hidden="true">→</span></Link>
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}
