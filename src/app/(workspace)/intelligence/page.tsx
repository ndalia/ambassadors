'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, X } from 'lucide-react';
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
import { failureShare, formatCode } from '@/lib/client/dashboard-format';
import { learningStage, learningStages } from '@/lib/client/learning-stage';
import type { AgentRun, DashboardMetrics, HumanCase, Playbook } from '@/contracts';

type Decision = 'approve' | 'reject';

export default function Intelligence() {
  const { persona } = useDemoSession();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [runs, setRuns] = useState<Record<string, AgentRun>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<{ id: string; decision: Decision } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastDecision, setLastDecision] = useState<{ playbook: Playbook; decision: Decision } | null>(null);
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

  async function submitDecision(playbook: Playbook, decision: Decision) {
    const reviewNotes = (notes[playbook.id] ?? '').trim();
    if (persona !== 'manager_demo' || dataMode !== 'live_demo' || reviewNotes.length < 10 || !reviewed[playbook.id]) return;
    const signature = decision + '\n' + reviewNotes;
    const previous = approvalKeys.current.get(playbook.id);
    const idempotencyKey = previous?.signature === signature ? previous.key : createIdempotencyKey('playbook-' + decision);
    approvalKeys.current.set(playbook.id, { signature, key: idempotencyKey });
    setBusy({ id: playbook.id, decision });
    setError(null);
    try {
      const response = await approvePlaybook(playbook.id, {
        approverId: 'manager_demo',
        decision,
        notes: reviewNotes,
        idempotencyKey,
      });
      approvalKeys.current.delete(playbook.id);
      setLastDecision({ playbook: response.data, decision });
      setPlaybooks((current) => current.map((item) => item.id === response.data.id ? response.data : item));
      await refresh();
      notifyWorkflowChanged();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  const canRead = isStaffPersona(persona);
  const canDecide = persona === 'manager_demo' && dataMode === 'live_demo';
  const live = dataMode === 'live_demo';
  const reuseCount = metrics?.automatedPlaybookReuses ?? 0;

  return (
    <>
      <PageTitle
        eyebrow="LEARNING + OBSERVABILITY"
        title="Workflow intelligence."
        description="Review recorded exceptions, operator resolutions, and playbooks awaiting manager approval."
      />
      <section className="intelligence-agent-link"><div><strong>Workflow rules</strong><p>Review purchase triggers, customer contact policies, and proposed improvements from actual activity.</p></div><Link className="button button-secondary" href="/workflows">Open Workflows <span aria-hidden="true">→</span></Link></section>
      {!persona && <div className="notice" role="status">Choose Operator or Manager under Role to load workflow learning.</div>}
      {persona && !canRead && <div className="notice" role="status">Choose Operator or Manager under Role to inspect metrics and playbooks.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {lastDecision && (
        <div className={lastDecision.decision === 'approve' ? 'success-panel' : 'notice'} role="status">
          <strong>{lastDecision.decision === 'approve' ? 'Manager approval recorded.' : 'Playbook rejected.'}</strong>
          <p>{formatCode(lastDecision.playbook.code)} is now <code>{lastDecision.playbook.status}</code>{lastDecision.playbook.status === 'approved' ? (lastDecision.playbook.enabled ? ' and enabled' : ' but not enabled') : ''}{lastDecision.playbook.approvedBy ? ' · recorded by ' + lastDecision.playbook.approvedBy : ''}.</p>
        </div>
      )}
      {canRead && (
        <>
          <div className="data-toolbar">
            <span className={live ? 'source-badge live' : 'source-badge'}>
              {live ? 'Event-derived persisted metrics' : dataMode === 'seeded' ? 'Seeded illustrative metrics · approvals disabled' : 'Data source not reported'}
            </span>
          </div>
          {loading && !metrics ? <div className="panel loading-state" role="status">Loading workflow metrics and playbooks…</div> : metrics && (
            <>
              <section className="metric-grid" aria-label="Learning metrics">
                <MetricCard label="Requests" value={metrics.totalRequests} sub={live ? 'Derived from persisted events' : 'Illustrative sample'} />
                <MetricCard label="Completed outcomes" value={metrics.completedOutcomes} sub="Receipt-backed outcomes" />
                <MetricCard label="Operator minutes" value={metrics.operatorMinutes} sub="Database RPC elapsed estimate" />
                <MetricCard label="Approved reuses" value={reuseCount} sub="Recorded playbook reuse events" />
              </section>

              <section className="panel" aria-labelledby="playbooks-title">
                <div className="panel-heading">
                  <div><div className="eyebrow">Safe workflow learning</div><h2 id="playbooks-title">Proposed playbooks</h2></div>
                  <span className="muted-small">{playbooks.length} total · {playbooks.filter((item) => item.status === 'proposed').length} awaiting review</span>
                </div>
                {playbooks.length ? playbooks.map((playbook) => {
                  const sourceCase = cases.find((item) => item.id === playbook.sourceCaseId);
                  const sourceRun = runs[playbook.id];
                  const reviewNotes = notes[playbook.id] ?? '';
                  const stage = learningStage(playbook, sourceRun, reuseCount);
                  const isBusy = busy?.id === playbook.id;
                  const decisionReady = canDecide && !isBusy && reviewed[playbook.id] && reviewNotes.trim().length >= 10;
                  return (
                    <article className="playbook-card" key={playbook.id} aria-labelledby={'pb-' + playbook.id}>
                      <div className="playbook-card-head">
                        <div>
                          <strong id={'pb-' + playbook.id}>{formatCode(playbook.code)}</strong>
                          <p>{playbook.description}</p>
                        </div>
                        <span className={`status-tag status-${playbook.status}`}>{playbook.status}{playbook.status === 'approved' ? (playbook.enabled ? ' · enabled' : ' · disabled') : playbook.status === 'proposed' ? ' · not active' : ''}</span>
                      </div>

                      <ol className="loop-stages" aria-label="Learning loop progress">
                        {learningStages.map((label, index) => (
                          <li key={label} className={index <= stage ? 'done' : index === stage + 1 && playbook.status !== 'rejected' ? 'next' : ''} aria-current={index === stage ? 'step' : undefined}>
                            <span>{index + 1}</span>{label}
                          </li>
                        ))}
                      </ol>

                      <div className="playbook-columns">
                        <div>
                          <div className="eyebrow">Verified scope</div>
                          <dl className="scope-list">
                            <div><dt>Maximum order value</dt><dd>{'$' + (playbook.constraints.maxOrderValueCents / 100).toFixed(2)}</dd></div>
                            <div><dt>Minimum store stock</dt><dd>{playbook.constraints.storeStockGte}</dd></div>
                            <div><dt>Customer consent</dt><dd>{playbook.constraints.customerConsentRequired ? 'Required' : 'Not required'}</dd></div>
                            {playbook.approvedBy && <div><dt>Approved by</dt><dd>{playbook.approvedBy}</dd></div>}
                          </dl>
                        </div>
                        <div>
                          <div className="eyebrow">Provenance</div>
                          <dl className="scope-list">
                            <div><dt>Source case</dt><dd>{playbook.sourceCaseId}</dd></div>
                            {sourceCase && <div><dt>Failure</dt><dd>{sourceCase.failureCode}</dd></div>}
                            {sourceCase && <div><dt>Customer</dt><dd>{sourceCase.customerId}</dd></div>}
                            {sourceCase?.operatorMinutes !== undefined && <div><dt>Operator effort</dt><dd>{sourceCase.operatorMinutes} min</dd></div>}
                          </dl>
                          {sourceCase?.resolution && <p className="provenance-quote">“{sourceCase.resolution}”</p>}
                        </div>
                      </div>

                      {sourceRun && (
                        <div className="approval-event">
                          <strong>Source run trace</strong>
                          {sourceRun.events.filter((item) => ['tool_failed', 'human_resolved', 'playbook_proposed', 'playbook_approved'].includes(item.type)).map((item) => (
                            <p key={item.id}>{item.type.replaceAll('_', ' ')} · {item.summary}</p>
                          ))}
                        </div>
                      )}

                      {playbook.status === 'proposed' && (
                        <form className="approval-form" onSubmit={(event) => { event.preventDefault(); void submitDecision(playbook, 'approve'); }}>
                          <div className="eyebrow">Manager review</div>
                          <label>Review notes
                            <textarea value={reviewNotes} onChange={(event) => setNotes((current) => ({ ...current, [playbook.id]: event.target.value }))} minLength={10} maxLength={2000} required placeholder="Record why this scope is safe: limits checked, consent and stock checks still enforced." aria-describedby={'notes-hint-' + playbook.id} />
                            <small className="field-hint" id={'notes-hint-' + playbook.id}>{reviewNotes.trim().length}/2000 · at least 10 characters</small>
                          </label>
                          <label className="confirmation-check">
                            <input type="checkbox" checked={Boolean(reviewed[playbook.id])} onChange={(event) => setReviewed((current) => ({ ...current, [playbook.id]: event.target.checked }))} disabled={!canDecide} />
                            <span>I reviewed the scope above. Approval lets matching requests within these limits complete without an operator; consent, price and stock are still checked on every request.</span>
                          </label>
                          <div className="decision-row">
                            <button className="button button-secondary" type="button" onClick={() => void submitDecision(playbook, 'reject')} disabled={!decisionReady}>
                              <X size={15} aria-hidden="true" /> {isBusy && busy?.decision === 'reject' ? 'Recording rejection…' : 'Reject'}
                            </button>
                            <button className="button button-primary" type="submit" disabled={!decisionReady}>
                              <Check size={15} aria-hidden="true" /> {isBusy && busy?.decision === 'approve' ? 'Recording approval…' : 'Approve as manager'}
                            </button>
                          </div>
                          {!canDecide && <small className="muted-small">{!live ? 'Decisions require the isolated persisted demo database.' : 'Choose Manager under Role to review this proposal.'}</small>}
                        </form>
                      )}
                    </article>
                  );
                }) : <p className="empty-state">No playbook proposals are recorded. One is proposed when an operator resolves a case.</p>}
              </section>

              <div className="two-up">
                <section className="panel" aria-labelledby="compare-title">
                  <div className="eyebrow">Before and after approval</div>
                  <h2 id="compare-title">Needed a human → automatic</h2>
                  <div className="compare-grid">
                    <div className="compare-col compare-before">
                      <small>First request</small>
                      <strong>Escalated to an operator</strong>
                      <ul>
                        <li>{metrics.escalations} {metrics.escalations === 1 ? 'escalation' : 'escalations'} recorded</li>
                        <li>{metrics.operatorMinutes} operator minutes</li>
                        <li>Case + evidence + proposed rule</li>
                      </ul>
                    </div>
                    <div className="compare-col compare-after">
                      <small>Matching request after approval</small>
                      <strong>{reuseCount > 0 ? 'Completed by the playbook' : 'Not yet observed'}</strong>
                      <ul>
                        <li>{reuseCount} recorded playbook {reuseCount === 1 ? 'reuse' : 'reuses'}</li>
                        <li>Fresh customer consent each time</li>
                        <li>Receipt required to count as completed</li>
                      </ul>
                    </div>
                  </div>
                  <p className="muted-small">Recorded outcomes show whether approved playbooks are reused. Purchase approvals remain in the separate customer storefront.</p>
                  <Link className="inline-link" href="/workflows">Review workflow rules <ArrowRight size={14} aria-hidden="true" /></Link>
                </section>
                <section className="panel" aria-labelledby="failures-title">
                  <div className="eyebrow">Root-cause intelligence</div>
                  <h2 id="failures-title">Top failure modes</h2>
                  {metrics.topFailureCodes.length ? (
                    <ul className="bar-list">
                      {metrics.topFailureCodes.map((item) => (
                        <li key={item.code}>
                          <div className="bar-label"><code>{item.code}</code><strong>{item.count}</strong></div>
                          <div className="bar-track" aria-hidden="true"><span style={{ width: `${failureShare(item.count, metrics.topFailureCodes)}%` }} /></div>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="empty-state">No recorded failure codes.</p>}
                </section>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
