'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, BrainCircuit, CheckCheck, Clock3, Network, RefreshCw, ShoppingBag, Users } from 'lucide-react';
import { MetricCard } from '@/components/MetricCard';
import { PageTitle } from '@/components/PageTitle';
import { RelationshipOperations } from '@/components/RelationshipOperations';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { errorMessage, getCases, getCustomers, getDashboard, getPlaybooks, isStaffPersona, type DataMode } from '@/lib/api-client';
import { failureShare, formatCode } from '@/lib/client/dashboard-format';
import type { Customer, DashboardMetrics, HumanCase, Playbook } from '@/contracts';

export default function Dashboard() {
  const { authMode, persona } = useDemoSession();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona)) {
      setMetrics(null);
      setCustomers([]);
      setCases([]);
      setPlaybooks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [metricResult, customerResult, caseResult, playbookResult] = await Promise.all([
        getDashboard(),
        getCustomers(),
        getCases(),
        getPlaybooks(),
      ]);
      setMetrics(metricResult.data);
      setDataMode(metricResult.dataMode === 'unknown' ? metricResult.data.dataMode : metricResult.dataMode);
      setCustomers(customerResult.data);
      setCases(caseResult.data);
      setPlaybooks(playbookResult.data);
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

  const live = dataMode === 'live_demo';

  return (
    <>
      <PageTitle
        eyebrow="PLATFORM OVERVIEW"
        title="Team outcomes."
        description="Track sales, customer conversations and recovery work, with the next human actions in view."
      />
      {!persona && <div className="notice" role="status">Choose an Operator or Manager role below the logo to load workspace data.</div>}
      {persona && !isStaffPersona(persona) && <div className="notice" role="status">Choose Operator or Manager under Role to see workspace metrics.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {isStaffPersona(persona) && (
        <>
          <div className="data-toolbar">
            <span className={live ? 'source-badge live' : 'source-badge'}>
              {live ? 'Recorded workspace activity' : dataMode === 'seeded' ? 'Seeded sample data · illustrative, not persisted' : 'Data source not reported'}
            </span>
            <button className="button button-secondary" type="button" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw size={15} aria-hidden="true" /> {loading ? 'Refreshing…' : 'Refresh metrics'}
            </button>
          </div>
          {authMode !== 'supabase' && <a className="button button-secondary" href="/workflows#worker-health">View worker health</a>}
          <RelationshipOperations key={persona ?? 'loading'} />
          {loading && !metrics && <div className="panel loading-state" role="status">Loading persisted workflow metrics…</div>}{metrics && (
            <>
              <section className="metric-grid" aria-label="Outcome metrics">
                <MetricCard label="Purchase attempts" value={metrics.totalRequests} sub={live ? 'Recorded order attempts' : 'Illustrative sample count'} />
                <MetricCard label="Completed purchase attempts" value={metrics.completedOutcomes} sub="Purchase attempts with a saved receipt" icon={<CheckCheck size={18} aria-hidden="true" />} />
                <MetricCard label="Human escalations" value={metrics.escalations} sub="Cases requiring an operator" icon={<Users size={18} aria-hidden="true" />} />
                <MetricCard label="Playbook reuses" value={metrics.automatedPlaybookReuses} sub="Runs completed by an approved playbook" icon={<BrainCircuit size={18} aria-hidden="true" />} />
              </section>
              <section className="metric-grid metric-grid-secondary" aria-label="Operational metrics">
                <MetricCard label="Simulated orders" value={metrics.orders} sub="Orders with a persisted receipt" icon={<ShoppingBag size={18} aria-hidden="true" />} />
                <MetricCard label="Resolution service time" value={`${metrics.operatorMinutes} min`} sub="Recorded processing time; not human work" icon={<Clock3 size={18} aria-hidden="true" />} />
                {authMode !== 'supabase' && <MetricCard label="Completed A2A exchanges" value={metrics.a2aRequests} sub="Successful protocol message exchanges" icon={<Network size={18} aria-hidden="true" />} />}
                <MetricCard label="Open cases" value={cases.filter((item) => item.state !== 'resolved').length} sub="Pending or in progress" />
              </section>
            </>)}
              {metrics && (<>
              <section className="dashboard-grid">
                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">Root causes</div><h2>Why automation stopped</h2></div>
                  </div>
                  {metrics.topFailureCodes.length ? (
                    <ul className="bar-list">
                      {metrics.topFailureCodes.map((item) => (
                        <li key={item.code}>
                          <div className="bar-label"><code>{item.code}</code><strong>{item.count}</strong></div>
                          <div className="bar-track" aria-hidden="true"><span style={{ width: `${failureShare(item.count, metrics.topFailureCodes)}%` }} /></div>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="empty-state">No failures recorded yet.</p>}
                  <div className="workflow workflow-compact" aria-label="Learning loop">
                    <span>AI attempt fails</span><span className="workflow-arrow">→</span>
                    <span>Human resolves</span><span className="workflow-arrow">→</span>
                    <span>Rule proposed</span><span className="workflow-arrow">→</span>
                    <span>Manager approves</span><span className="workflow-arrow">→</span>
                    <span>Automatic reuse</span>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">Recent learnings</div><h2>Playbooks from human work</h2></div>
                    <Link href="/intelligence">Open intelligence <ArrowRight size={15} aria-hidden="true" /></Link>
                  </div>
                  {playbooks.length ? (
                    <ul className="learning-list">
                      {playbooks.slice(0, 3).map((playbook) => (
                        <li key={playbook.id}>
                          <div>
                            <strong>{formatCode(playbook.code)}</strong>
                            <small>From case <code>{playbook.sourceCaseId}</code> · max ${(playbook.constraints.maxOrderValueCents / 100).toFixed(0)}</small>
                          </div>
                          <span className={`status-tag status-${playbook.status}`}>{playbook.status}{playbook.status === 'approved' && !playbook.enabled ? ' · disabled' : ''}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="empty-state">No playbooks yet. One is proposed when an operator resolves a case.</p>}
                </div>
              </section>

              <section className="two-up">
                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">PROACTIVE CUSTOMER INTELLIGENCE</div><h2>Customer relationships</h2></div>
                    <Link href="/customers">View customers <ArrowRight size={15} /></Link>
                  </div>
                  {customers.length ? <div className="customer-stack">{customers.map((customer) => (
                    <Link className="customer-row" href={'/customers/' + customer.id} key={customer.id}>
                      <div className="avatar" aria-hidden="true">{customer.name.split(' ').map((part) => part[0]).join('')}</div>
                      <div><strong>{customer.name}</strong><small>{(customer.beauty?.routineInterests ?? customer.preferredStyles).join(' · ')} · budget ${(customer.budgetCents / 100).toFixed(0)}</small></div>
                      <span className="tag">{customer.segment.replace('_', ' ')}</span>
                    </Link>
                  ))}</div> : <p className="empty-state">No customer profiles are available.</p>}
                </div>
                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">Case log</div><h2>Human-handled workflows</h2></div>
                    <Link href="/operator">Open inbox <ArrowRight size={15} aria-hidden="true" /></Link>
                  </div>
                  {cases.length ? (
                    <ul className="case-log">
                      {cases.slice(0, 5).map((item) => (
                        <li key={item.id}>
                          <span className={`case-dot case-dot-${item.state}`} aria-hidden="true" />
                          <div>
                            <strong>{formatCode(item.failureCode)}</strong>
                            <small><code>{item.id}</code> · run <code>{item.runId}</code> · {item.customerId}</small>
                          </div>
                          <span className={`status-tag status-${item.state}`}>{item.state.replace('_', ' ')}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="empty-state">No cases recorded yet.</p>}
                </div>
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}
