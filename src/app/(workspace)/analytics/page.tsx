'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, RefreshCw } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { SampleImpactDashboard } from '@/components/SampleImpactDashboard';
import { errorMessage, getCatalog, getDashboard, getRecoveryCases, getSkincareOverview } from '@/lib/api-client';
import { completionRate } from '@/lib/client/dashboard-format';
import { summarizeAnalytics } from '@/lib/client/analytics';
import type { DashboardMetrics, Product, RecoveryCase, SkincareOverview } from '@/contracts';
import styles from './page.module.css';

const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const date = (value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
type Snapshot = { persona: string; overview: SkincareOverview; metrics: DashboardMetrics; recoveryCases: RecoveryCase[]; catalog: Product[]; persisted: boolean };

export default function Analytics() {
  const { persona, workspaceRole } = useDemoSession();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<'recorded' | 'sample'>('sample');
  const current = snapshot?.persona === persona ? snapshot : null;

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('view') === 'recorded') setView('recorded');
  }, []);

  useEffect(() => {
    if (!persona) return;
    let active = true;
    setLoading(true); setError(null);
    void Promise.all([getSkincareOverview({ includePreviews: false }), getDashboard(), getRecoveryCases(), getCatalog()]).then(([overview, metrics, recovery, catalog]) => {
      if (active) setSnapshot({ persona, overview: overview.data, metrics: metrics.data, recoveryCases: recovery.data.cases, catalog: catalog.data,
        persisted: metrics.dataMode === 'live_demo' && overview.dataMode === 'live_demo' && recovery.dataMode === 'live_demo' });
    }).catch(reason => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [persona, revision]);

  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('ambassadors:workflow-updated', refresh);
    return () => window.removeEventListener('ambassadors:workflow-updated', refresh);
  }, []);

  const summary = current ? summarizeAnalytics(current.overview, current.recoveryCases) : null;
  const conversion = current ? completionRate(current.metrics) : null;
  const peak = Math.max(1, ...summary?.days.map(day => day.revenueCents) ?? []);

  return <div className={styles.analytics}>
    <header className={styles.heading}>
      <div><div className="eyebrow">BRAND PERFORMANCE</div><h1>Analytics</h1><p>Revenue, checkout conversion, and the outcomes of customer care.</p></div>
      <Link href="/demo-loop" className="button button-secondary">Show customer journey <ArrowRight size={14} /></Link>
    </header>
    <div className={styles.viewBar}><div role="group" aria-label="Analytics data source"><button type="button" aria-pressed={view === 'sample'} onClick={() => setView('sample')}>Illustrative impact</button><button type="button" aria-pressed={view === 'recorded'} onClick={() => setView('recorded')}>Recorded activity</button></div>{view === 'recorded' && <button type="button" className="button button-secondary" disabled={!persona || loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh analytics'}</button>}</div>
    {view === 'sample' && <SampleImpactDashboard />}
    {view === 'recorded' && error && <p className="error-banner" role="alert">{error} {current ? 'Showing the last successful snapshot.' : 'Analytics are unavailable. Try refreshing.'}</p>}
    {view === 'recorded' && !current && !error && <p className="loading-state" role="status">{persona ? 'Loading brand performance…' : 'Choose a workspace role to view analytics.'}</p>}
    {view === 'recorded' && current && summary && <>
      <div className={styles.scope}><span>{current.persisted ? 'Recorded activity' : 'Illustrative sample data'} · simulated purchases</span><span>Since {date(current.overview.scenarioStartedAt)} · updated {new Date(current.overview.asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</span></div>
      <dl className={styles.kpis} aria-label="Brand performance metrics">
        <div className={styles.primary}><dt>Revenue through Ambassadors</dt><dd>{money(current.overview.outcomes.revenueCents)}</dd><p>{current.overview.outcomes.completedOrders} completed orders · simulated order value</p></div>
        <div><dt>Offer-linked revenue</dt><dd>{money(summary.linkedRevenueCents)}</dd><p>{summary.linkedOrders} orders matched a saved launch offer</p></div>
        <div><dt>Checkout conversion</dt><dd>{conversion === null ? '—' : conversion + '%'}</dd><p>{current.metrics.completedOutcomes} of {current.metrics.totalRequests} recorded attempts completed · all time</p></div>
        <div><dt>Average order value</dt><dd>{summary.averageOrderCents === null ? '—' : money(summary.averageOrderCents)}</dd><p>Per completed order in this activity window</p></div>
      </dl>
      <div className={styles.charts}>
        <section className={styles.revenue} aria-labelledby="revenue-title">
          <div className={styles.sectionHeading}><div><h2 id="revenue-title">Revenue over time</h2><p>Daily simulated order value · last 7 days · UTC</p></div><strong>{money(summary.days.reduce((total, day) => total + day.revenueCents, 0))}</strong></div>
          <ol className={styles.chart} aria-label="Daily revenue and completed orders">{summary.days.map(day => <li key={day.date}>
            <span className={styles.barValue}>{money(day.revenueCents)}</span>
            <div className={styles.barSpace}><div className={styles.bar} style={{ height: `${day.revenueCents / peak * 100}%` }} aria-hidden="true" /></div>
            <time dateTime={day.date}>{date(day.date)}</time><span className={styles.orderCount}>{day.orders} {day.orders === 1 ? 'order' : 'orders'}</span>
          </li>)}</ol>
        </section>
        <section className={styles.sources} aria-labelledby="sources-title">
          <h2 id="sources-title">From offer to order</h2><p>Where completed order value is associated with a saved launch offer.</p>
          <div className={styles.sourceTotal}><strong>{money(summary.linkedRevenueCents)}</strong><span>offer-linked order value</span></div>
          <div className={styles.sourceTrack} aria-hidden="true"><span style={{ width: `${current.overview.outcomes.revenueCents ? summary.linkedRevenueCents / current.overview.outcomes.revenueCents * 100 : 0}%` }} /></div>
          <dl className={styles.legend}><div><dt><i />Saved offer matched</dt><dd>{money(summary.linkedRevenueCents)}</dd></div><div><dt><i />Other completed orders</dt><dd>{money(summary.otherRevenueCents)}</dd></div></dl>
          <p className={styles.note}>An offer must precede the order and match its customer and product. This association does not establish incremental revenue.</p>
          <Link href="/growth">Review growth activity <ArrowRight size={14} aria-hidden="true" /></Link>
        </section>
      </div>
      <section className={styles.impact} aria-labelledby="impact-title">
        <div className={styles.sectionHeading}><div><h2 id="impact-title">Customer care & operational impact</h2><p>Commercial outcomes alongside the work that made them possible.</p></div><Link href="/intelligence">View playbooks <ArrowRight size={14} aria-hidden="true" /></Link></div>
        <dl className={styles.impactMetrics}>
          <div><dt>Recovery order value</dt><dd>{money(summary.recoveryRevenueCents)}</dd><p>{summary.recoveryOrders} redeemed recovery {summary.recoveryOrders === 1 ? 'offer' : 'offers'} in this activity window</p></div>
          <div><dt>Fulfillment cases resolved</dt><dd>{current.overview.outcomes.resolvedCases}</dd><p>Human resolutions saved with evidence</p></div>
          <div><dt>Approved workflow reuses</dt><dd>{current.overview.outcomes.playbookReuses}</dd><p>Recorded reuse of a reviewed procedure</p></div>
          <div><dt>Customer audience</dt><dd>{current.overview.audience.total}</dd><p>{current.overview.audience.vip} VIP · {current.overview.audience.returning} returning · {current.overview.audience.new} new</p></div>
        </dl>
        <p className={styles.note}>Recovery value is part of total revenue, not additional revenue. A recovery purchase does not confirm that the original delivery issue was resolved.</p>
      </section>
      <section className={styles.receipts} aria-labelledby="receipts-title">
        <div className={styles.sectionHeading}><div><h2 id="receipts-title">The orders behind the numbers</h2><p>Receipt-backed outcomes · excludes {current.overview.outcomes.seedHistoryOrders} historical orders.</p></div><Link href={workspaceRole === 'manager' ? '/approvals' : '/customers'}>{workspaceRole === 'manager' ? 'Review approvals' : 'View customers'} <ArrowRight size={14} aria-hidden="true" /></Link></div>
        {current.overview.outcomes.receipts.length ? [...current.overview.outcomes.receipts].sort((a, b) => b.completedAt.localeCompare(a.completedAt)).slice(0, 6).map(receipt => {
          const product = current.catalog.find(item => item.id === receipt.productId);
          return <details key={receipt.id}><summary><span><strong>{product?.name ?? receipt.productId}</strong><small>{date(receipt.completedAt)} · {receipt.offer ? 'Saved offer matched' : 'Completed purchase'}</small></span><span className={styles.receiptValue}><b>{money(receipt.totalCents)}</b><ChevronDown size={14} aria-hidden="true" /></span></summary><dl><div><dt>Receipt</dt><dd>{receipt.id}</dd></div><div><dt>Run</dt><dd>{receipt.runId}</dd></div>{receipt.offer && <div><dt>Saved offer</dt><dd>{receipt.offer.campaignId} · prepared {date(receipt.offer.generatedAt)}</dd></div>}</dl></details>;
        }) : <p className={styles.empty}>No completed orders yet. Growth activity and customer purchases will appear here when they have saved receipts.</p>}
      </section>
      <p className={styles.method}>Checkout conversion measures purchase attempts that reached a saved receipt, not website visitor conversion. Incremental lift, retention lift, and ROI require a merchant baseline and cost data.</p>
    </>}
  </div>;
}
