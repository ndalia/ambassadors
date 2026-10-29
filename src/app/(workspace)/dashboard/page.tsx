'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, BrainCircuit, CheckCheck, RefreshCw, Users } from 'lucide-react';
import { MetricCard } from '@/components/MetricCard';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { errorMessage, getCases, getCustomers, getDashboard, isStaffPersona, type DataMode } from '@/lib/api-client';
import type { Customer, DashboardMetrics, HumanCase } from '@/contracts';

export default function Dashboard() {
  const { persona } = useDemoSession();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [cases, setCases] = useState<HumanCase[]>([]);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona)) {
      setMetrics(null);
      setCustomers([]);
      setCases([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [metricResult, customerResult, caseResult] = await Promise.all([
        getDashboard(),
        getCustomers(),
        getCases(),
      ]);
      setMetrics(metricResult.data);
      setDataMode(metricResult.dataMode === 'unknown' ? metricResult.data.dataMode : metricResult.dataMode);
      setCustomers(customerResult.data);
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

  return (
    <>
      <PageTitle
        eyebrow="PLATFORM OVERVIEW"
        title="Customer relationships, rearchitected."
        description="One intelligence and execution layer for proactive growth, human customers, and personal agents."
      />
      {!persona && <div className="notice" role="status">Choose a view below the logo to load workspace data.</div>}
      {persona && !isStaffPersona(persona) && <div className="notice" role="status">Choose Operator or Manager under View as to see workspace metrics.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {isStaffPersona(persona) && (
        <>
          <div className="data-toolbar">
            <span className={dataMode === 'live_demo' ? 'source-badge live' : 'source-badge'}>
              {dataMode === 'live_demo' ? 'Persisted local demo data' : dataMode === 'seeded' ? 'Seeded sample data · not persisted' : 'Data source not reported'}
            </span>
            <button className="button button-secondary" type="button" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw size={15} /> {loading ? 'Refreshing…' : 'Refresh metrics'}
            </button>
          </div>
          {loading && !metrics ? <div className="panel loading-state" role="status">Loading persisted workflow metrics…</div> : metrics && (
            <>
              <section className="metric-grid">
                <MetricCard label="Requests" value={metrics.totalRequests} sub={dataMode === 'live_demo' ? 'Recorded workflow requests' : 'Illustrative sample count'} />
                <MetricCard label="Completed outcomes" value={metrics.completedOutcomes} sub="Receipt-backed outcomes" icon={<CheckCheck size={18} />} />
                <MetricCard label="Human escalations" value={metrics.escalations} sub="Cases requiring an operator" icon={<Users size={18} />} />
                <MetricCard label="Playbook reuses" value={metrics.automatedPlaybookReuses} sub="Approved automated workflows" icon={<BrainCircuit size={18} />} />
              </section>
              <section className="two-up">
                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">PROACTIVE CUSTOMER INTELLIGENCE</div><h2>Three customer profiles</h2></div>
                    <Link href="/campaigns">Open campaigns <ArrowRight size={15} /></Link>
                  </div>
                  {customers.length ? <div className="customer-stack">{customers.map((customer) => (
                    <Link className="customer-row" href={'/customers/' + customer.id} key={customer.id}>
                      <div className="avatar">{customer.name.split(' ').map((part) => part[0]).join('')}</div>
                      <div><strong>{customer.name}</strong><small>{customer.preferredStyles.join(' · ')}</small></div>
                      <span className="tag">{customer.segment.replace('_', ' ')}</span>
                    </Link>
                  ))}</div> : <p className="empty-state">No customer profiles are available.</p>}
                </div>
                <div className="panel">
                  <div className="panel-heading">
                    <div><div className="eyebrow">RECENT WORKFLOWS</div><h2>Resolve once. Automate next time.</h2></div>
                    <Link href="/operator">Open inbox <ArrowRight size={15} /></Link>
                  </div>
                  <div className="workflow">
                    <span>Customer confirms a simulated order</span><span className="workflow-arrow">↓</span>
                    <span>Business tools attempt fulfillment</span><span className="workflow-arrow">↓</span>
                    <span>Operator records evidence for an exception</span><span className="workflow-arrow">↓</span>
                    <span>Manager approves a narrow playbook</span>
                  </div>
                  {cases.length ? <div className="recent-cases">
                    {cases.slice(0, 3).map((item) => (
                      <div className="data-row" key={item.id}>
                        <span>{item.failureCode.replaceAll('_', ' ')}</span><strong>{item.state}</strong>
                      </div>
                    ))}
                  </div> : <p className="empty-state">No cases recorded yet.</p>}
                </div>
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}
