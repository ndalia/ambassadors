'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { ReviewedKnowledge } from '@/components/ReviewedKnowledge';
import { MetricCard } from '@/components/MetricCard';
import { useDemoSession } from '@/components/DemoSessionProvider';
import {
  errorMessage,
  getDashboard,
  getPlaybooks,
  getPlaybooksPage,
  isStaffPersona,
  type DataMode,
} from '@/lib/api-client';
import { failureShare } from '@/lib/client/dashboard-format';
import type { DashboardMetrics, Playbook } from '@/contracts';

export default function Intelligence() {
  const { authMode, persona, selectedCustomerId, customers, busy: sessionBusy } = useDemoSession();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playbookCursor, setPlaybookCursor] = useState<string | undefined>();
  const [playbookCursorStack, setPlaybookCursorStack] = useState<(string | undefined)[]>([]);
  const [playbookNextCursor, setPlaybookNextCursor] = useState<string | null>(null);
  const [playbookTotal, setPlaybookTotal] = useState(0);
  const [proposedTotal, setProposedTotal] = useState(0);
  const [approvedTotal, setApprovedTotal] = useState(0);
  const [rejectedTotal, setRejectedTotal] = useState(0);
  const refreshSequence = useRef(0);
  const refreshInFlight = useRef<object | null>(null);
  const active = useRef(false);

  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona)) {
      setMetrics(null);
      setPlaybooks([]);
      setLoading(false);
      return;
    }
    if (refreshInFlight.current) return;
    const token = {};
    refreshInFlight.current = token;
    const request = ++refreshSequence.current;
    setLoading(true);
    setError(null);
    try {
      const metricResult = await getDashboard();
      if (!active.current || refreshInFlight.current !== token || request !== refreshSequence.current) return;
      setMetrics(metricResult.data);
      setDataMode(metricResult.dataMode === 'unknown' ? metricResult.data.dataMode : metricResult.dataMode);
      if (authMode === 'supabase') {
        const [pageResult, proposed, approved, rejected] = await Promise.all([
          getPlaybooksPage({ cursor: playbookCursor, limit: 20 }),
          getPlaybooksPage({ status: 'proposed', limit: 1 }),
          getPlaybooksPage({ status: 'approved', limit: 1 }),
          getPlaybooksPage({ status: 'rejected', limit: 1 }),
        ]);
        if (!active.current || refreshInFlight.current !== token || request !== refreshSequence.current) return;
        setPlaybooks(pageResult.data.items);
        setPlaybookTotal(pageResult.data.total);
        setPlaybookNextCursor(pageResult.data.nextCursor);
        setProposedTotal(proposed.data.total);
        setApprovedTotal(approved.data.total);
        setRejectedTotal(rejected.data.total);
      } else {
        const playbookResult = await getPlaybooks();
        if (!active.current || refreshInFlight.current !== token || request !== refreshSequence.current) return;
        setPlaybooks(playbookResult.data);
        setPlaybookTotal(playbookResult.data.length);
        setProposedTotal(playbookResult.data.filter(item => item.status === 'proposed').length);
        setApprovedTotal(playbookResult.data.filter(item => item.status === 'approved').length);
        setRejectedTotal(playbookResult.data.filter(item => item.status === 'rejected').length);
      }
    } catch (reason) {
      if (active.current && refreshInFlight.current === token && request === refreshSequence.current) setError(errorMessage(reason));
    } finally {
      if (refreshInFlight.current === token) {
        refreshInFlight.current = null;
        if (active.current && request === refreshSequence.current) setLoading(false);
      }
    }
  }, [authMode, persona, playbookCursor]);

  useEffect(() => {
    setPlaybookCursor(undefined);
    setPlaybookCursorStack([]);
    setPlaybookNextCursor(null);
    setMetrics(null);
    setPlaybooks([]);
  }, [authMode, persona]);

  useEffect(() => {
    active.current = true;
    void refresh();
    window.addEventListener('ambassadors:workflow-updated', refresh);
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => {
      active.current = false;
      refreshSequence.current++;
      refreshInFlight.current = null;
      window.removeEventListener('ambassadors:workflow-updated', refresh);
      window.clearInterval(interval);
    };
  }, [refresh]);

  const canRead = isStaffPersona(persona);
  const live = dataMode === 'live_demo';
  const reuseCount = metrics?.automatedPlaybookReuses ?? 0;

  return (
    <>
      <PageTitle
        eyebrow="LEARNING + OBSERVABILITY"
        title="Workflow intelligence."
        description="Understand recorded failures, operator resolutions, and the outcomes of approved playbooks."
      />
      {authMode !== 'supabase' && <section className="intelligence-agent-link"><div><strong>Workflow rules</strong><p>Review purchase triggers, customer contact policies, and proposed improvements from actual activity.</p></div><Link className="button button-secondary" href="/workflows">Open Workflows <span aria-hidden="true">→</span></Link></section>}
      {!persona && <div className="notice" role="status">Choose Operator or Manager under Role to load workflow learning.</div>}
      {persona && !canRead && <div className="notice" role="status">Choose Operator or Manager under Role to inspect metrics and playbooks.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {canRead && (
        <>
          <ReviewedKnowledge actorId={persona!} customerId={selectedCustomerId} customerName={customers.find(customer => customer.id === selectedCustomerId)?.name ?? selectedCustomerId} disabled={sessionBusy} />
          <div className="data-toolbar">
            <span className={live ? 'source-badge live' : 'source-badge'}>
              {live ? 'Event-derived persisted metrics' : dataMode === 'seeded' ? 'Seeded illustrative metrics' : 'Data source not reported'}
            </span>
          </div>
          {loading && !metrics ? <div className="panel loading-state" role="status">Loading workflow metrics and playbooks…</div> : metrics && (
            <>
              <section className="metric-grid" aria-label="Learning metrics">
                <MetricCard label="Requests" value={metrics.totalRequests} sub={live ? 'Derived from persisted events' : 'Illustrative sample'} />
                <MetricCard label="Completed outcomes" value={metrics.completedOutcomes} sub="Receipt-backed outcomes" />
                <MetricCard label="Resolution RPC estimate (min)" value={metrics.operatorMinutes} sub="Rounded service estimate; not human work" />
                <MetricCard label="Approved reuses" value={reuseCount} sub="Recorded playbook reuse events" />
              </section>

              <section className="panel" aria-labelledby="playbooks-title">
                <div className="panel-heading"><div><div className="eyebrow">Manager review queue</div><h2 id="playbooks-title">{proposedTotal} awaiting review</h2></div><Link href="/approvals" className="button button-primary">Open Approvals <ArrowRight size={14} /></Link></div>
                <p className="muted-small">{approvedTotal} approved · {rejectedTotal} rejected · {playbookTotal} total. Review source evidence, constraints, and the full trace in the dedicated queue.</p>
              </section>

              <section className="playbook-ledger" aria-labelledby="playbook-ledger-title">
                <div className="section-heading"><div><div className="eyebrow">EVIDENCE → REVIEW → REUSE</div><h2 id="playbook-ledger-title">What changed after an exception</h2></div><Link href="/approvals">Review proposals <ArrowRight size={14} /></Link></div>
                <p className="muted-small">A resolution proposes a procedure. Only an approved playbook with an active rollout can handle matching cases within its saved constraints.</p>
                {playbooks.length ? <div className="playbook-ledger-rows">{playbooks.map(item => <article key={item.id}><div><strong>{item.code.replaceAll('_', ' ').toLowerCase()}</strong><p>{item.description}</p><Link href={persona === 'manager_demo' ? '/approvals' : '/operator?caseId=' + encodeURIComponent(item.sourceCaseId)}>Source case <ArrowRight size={12} /></Link><Link href={'/workflows/playbooks/' + encodeURIComponent(item.id)}>Inspect rollout <ArrowRight size={12} /></Link></div><dl><div><dt>Order limit</dt><dd>{'$' + (item.constraints.maxOrderValueCents / 100).toFixed(2)}</dd></div><div><dt>Stock required</dt><dd>{item.constraints.storeStockGte}+</dd></div><div><dt>Consent</dt><dd>{item.constraints.customerConsentRequired ? 'Required' : 'See policy'}</dd></div></dl><span className={'status-tag status-' + item.status}>{item.status === 'approved' ? 'Approved · inspect rollout' : item.status === 'proposed' ? 'Awaiting approval' : 'Rejected'}</span></article>)}</div> : <p className="empty-state">No playbooks recorded. Resolve a fulfillment exception with evidence to propose a reusable procedure.</p>}
                <div className="queue-pagination" aria-label="Playbook pages"><button type="button" disabled={!playbookCursorStack.length || loading} onClick={() => { const previous = playbookCursorStack.at(-1); setPlaybookCursorStack(playbookCursorStack.slice(0, -1)); setPlaybookCursor(previous); }}>Previous</button><span>Page {playbookCursorStack.length + 1}</span><button type="button" disabled={!playbookNextCursor || loading} onClick={() => { if (playbookNextCursor) { setPlaybookCursorStack([...playbookCursorStack, playbookCursor]); setPlaybookCursor(playbookNextCursor); } }}>Next</button></div>
              </section>
              <div className="two-up">
                <section className="panel" aria-labelledby="compare-title">
                  <div className="eyebrow">Before and after rollout activation</div>
                  <h2 id="compare-title">Needed a human → automatic</h2>
                  <div className="compare-grid">
                    <div className="compare-col compare-before">
                      <small>First request</small>
                      <strong>Escalated to an operator</strong>
                      <ul>
                        <li>{metrics.escalations} {metrics.escalations === 1 ? 'escalation' : 'escalations'} recorded</li>
                        <li>Case + evidence + proposed rule</li>
                      </ul>
                    </div>
                    <div className="compare-col compare-after">
                        <small>Matching request after activation</small>
                        <strong>{reuseCount > 0 ? 'Completed by an active rollout' : 'Not yet observed'}</strong>
                      <ul>
                        <li>{reuseCount} recorded playbook {reuseCount === 1 ? 'reuse' : 'reuses'}</li>
                        <li>Fresh customer consent each time</li>
                        <li>Receipt required to count as completed</li>
                      </ul>
                    </div>
                  </div>
                  <p className="muted-small">Recorded outcomes show whether approved playbooks are reused. Purchase approvals remain in the separate customer storefront.</p>
                  {authMode !== 'supabase' && <Link className="inline-link" href="/workflows">Review workflow rules <ArrowRight size={14} aria-hidden="true" /></Link>}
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
