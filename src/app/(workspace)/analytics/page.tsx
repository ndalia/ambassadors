'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, RefreshCw } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { SampleImpactDashboard } from '@/components/SampleImpactDashboard';
import { errorMessage, getBrowserSessionRevision } from '@/lib/api-client';
import { getSkincareAnalytics } from '@/lib/client/skincare-analytics';
import type { SkincareAnalytics } from '@/contracts/skincare-analytics';
import styles from './page.module.css';

const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const date = (value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const percent = (completed: number, total: number) => total > 0 ? Math.min(100, Math.max(0, Math.round(completed / total * 100))) : null;

type PageState = { scope: string | null; cursor: string | null; previousCursors: (string | null)[] };
type Snapshot = { scope: string; cursor: string | null; previousCursors: (string | null)[]; data: SkincareAnalytics };

export default function Analytics() {
  const { authMode, hostedSession, persona, workspaceRole } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const scope = persona ? [authMode ?? 'unknown', actorId, workspaceRole, hostedSession?.expiresAt ?? '', getBrowserSessionRevision()].join(':') : null;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [page, setPage] = useState<PageState>({ scope: null, cursor: null, previousCursors: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<'recorded' | 'sample'>('sample');
  const requestSequence = useRef(0);
  const snapshotRef = useRef<Snapshot | null>(null);
  snapshotRef.current = snapshot;
  const current = snapshot?.scope === scope ? snapshot : null;

  useEffect(() => {
    if (page.scope === scope) return;
    setPage({ scope, cursor: null, previousCursors: [] });
    snapshotRef.current = null;
    setSnapshot(null);
    setError(null);
  }, [page.scope, scope]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('view') === 'recorded') setView('recorded');
  }, []);

  const activeCursor = page.scope === scope ? page.cursor : null;
  useEffect(() => {
    if (view !== 'recorded' || !scope || page.scope !== scope) return;
    const controller = new AbortController();
    const request = ++requestSequence.current;
    const requestedCursor = activeCursor;
    const requestedPrevious = page.previousCursors;
    setLoading(true);
    setError(null);
    void getSkincareAnalytics({ limit: 6, ...(requestedCursor ? { cursor: requestedCursor } : {}) }, controller.signal).then(result => {
      if (controller.signal.aborted || request !== requestSequence.current) return;
      if (result.dataMode !== 'live_demo') throw new Error('Recorded analytics require persisted activity.');
      const next = { scope, cursor: requestedCursor, previousCursors: requestedPrevious, data: result.data };
      snapshotRef.current = next;
      setSnapshot(next);
      setError(null);
    }).catch(reason => {
      if (controller.signal.aborted || request !== requestSequence.current) return;
      const previous = snapshotRef.current;
      if (previous?.scope === scope) {
        setError(errorMessage(reason) + ' Showing the last successful snapshot.');
      } else setError(errorMessage(reason));
    }).finally(() => {
      if (!controller.signal.aborted && request === requestSequence.current) setLoading(false);
    });
    return () => controller.abort();
  }, [activeCursor, page.previousCursors, page.scope, revision, scope, view]);

  const refresh = useCallback(() => {
    setPage(currentPage => currentPage.cursor === null && currentPage.previousCursors.length === 0 ? currentPage : { ...currentPage, cursor: null, previousCursors: [] });
    setRevision(value => value + 1);
  }, []);

  useEffect(() => {
    window.addEventListener('ambassadors:workflow-updated', refresh);
    return () => window.removeEventListener('ambassadors:workflow-updated', refresh);
  }, [refresh]);

  const goOlder = () => {
    if (!current?.data.receipts.nextCursor || loading) return;
    setPage({ scope, cursor: current.data.receipts.nextCursor, previousCursors: [...current.previousCursors, current.cursor] });
  };
  const goNewer = () => {
    if (!current || !current.previousCursors.length || loading) return;
    const previousCursors = current.previousCursors.slice(0, -1);
    setPage({ scope, cursor: current.previousCursors.at(-1) ?? null, previousCursors });
  };

  const data = current?.data;
  const totals = data?.totals;
  const conversion = totals ? percent(totals.completedAttempts, totals.totalAttempts) : null;
  const averageOrderCents = totals?.completedOrders ? totals.revenueCents / totals.completedOrders : null;
  const peak = Math.max(1, ...data?.days.map(day => day.revenueCents) ?? []);
  const receiptItems = data?.receipts.items ?? [];
  const pageNumber = current ? current.previousCursors.length + 1 : 1;

  return <div className={styles.analytics}>
    <header className={styles.heading}>
      <div><div className="eyebrow">BRAND PERFORMANCE</div><h1>Analytics</h1><p>Revenue, checkout conversion, and the outcomes of customer care.</p></div>
      <Link href="/demo-loop" className="button button-secondary">Show customer journey <ArrowRight size={14} /></Link>
    </header>
    <div className={styles.viewBar}><div role="group" aria-label="Analytics data source"><button type="button" aria-pressed={view === 'sample'} onClick={() => setView('sample')}>Illustrative impact</button><button type="button" aria-pressed={view === 'recorded'} onClick={() => setView('recorded')}>Recorded activity</button></div>{view === 'recorded' && <button type="button" className="button button-secondary" disabled={!scope || loading} onClick={refresh}><RefreshCw size={14} aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh analytics'}</button>}</div>
    {view === 'sample' && <SampleImpactDashboard />}
    {view === 'recorded' && error && <p className="error-banner" role="alert">{error}</p>}
    {view === 'recorded' && !data && !error && <p className="loading-state" role="status">{scope ? 'Loading brand performance…' : 'Choose a workspace role to view analytics.'}</p>}
    {view === 'recorded' && data && totals && <>
      <div className={styles.scope}><span>Recorded activity · simulated purchases</span><span>Since {date(data.scenarioStartedAt)} · updated {new Date(data.asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</span></div>
      <dl className={styles.kpis} aria-label="Brand performance metrics">
        <div className={styles.primary}><dt>Revenue through Ambassadors</dt><dd>{money(totals.revenueCents)}</dd><p>{totals.completedOrders} completed orders · simulated order value</p></div>
        <div><dt>Offer-linked revenue</dt><dd>{money(totals.linkedRevenueCents)}</dd><p>{totals.linkedOrders} orders matched a saved launch offer</p></div>
        <div><dt>Checkout conversion</dt><dd>{conversion === null ? '—' : conversion + '%'}</dd><p>{totals.completedAttempts} of {totals.totalAttempts} scenario attempts completed · since scenario start</p></div>
        <div><dt>Average order value</dt><dd>{averageOrderCents === null ? '—' : money(averageOrderCents)}</dd><p>Per completed order in this activity window</p></div>
      </dl>
      <div className={styles.charts}>
        <section className={styles.revenue} aria-labelledby="revenue-title">
          <div className={styles.sectionHeading}><div><h2 id="revenue-title">Revenue over time</h2><p>Daily simulated order value · last 7 days · UTC</p></div><strong>{money(data.days.reduce((total, day) => total + day.revenueCents, 0))}</strong></div>
          <ol className={styles.chart} aria-label="Daily revenue and completed orders">{data.days.map(day => <li key={day.date}>
            <span className={styles.barValue}>{money(day.revenueCents)}</span>
            <div className={styles.barSpace}><div className={styles.bar} style={{ height: `${day.revenueCents / peak * 100}%` }} aria-hidden="true" /></div>
            <time dateTime={day.date}>{date(day.date)}</time><span className={styles.orderCount}>{day.orders} {day.orders === 1 ? 'order' : 'orders'}</span>
          </li>)}</ol>
        </section>
        <section className={styles.sources} aria-labelledby="sources-title">
          <h2 id="sources-title">From offer to order</h2><p>Where completed order value is associated with a saved launch offer.</p>
          <div className={styles.sourceTotal}><strong>{money(totals.linkedRevenueCents)}</strong><span>offer-linked order value</span></div>
          <div className={styles.sourceTrack} aria-hidden="true"><span style={{ width: `${totals.revenueCents ? totals.linkedRevenueCents / totals.revenueCents * 100 : 0}%` }} /></div>
          <dl className={styles.legend}><div><dt><i />Saved offer matched</dt><dd>{money(totals.linkedRevenueCents)}</dd></div><div><dt><i />Other completed orders</dt><dd>{money(totals.otherRevenueCents)}</dd></div></dl>
          <p className={styles.note}>An offer must precede the order and match its customer and product. This association does not establish incremental revenue.</p>
          <Link href="/growth">Review growth activity <ArrowRight size={14} aria-hidden="true" /></Link>
        </section>
      </div>
      <section className={styles.impact} aria-labelledby="impact-title">
        <div className={styles.sectionHeading}><div><h2 id="impact-title">Customer care & operational impact</h2><p>Commercial outcomes alongside the work that made them possible.</p></div><Link href="/intelligence">View playbooks <ArrowRight size={14} aria-hidden="true" /></Link></div>
        <dl className={styles.impactMetrics}>
          <div><dt>Recovery order value</dt><dd>{money(totals.recoveryRevenueCents)}</dd><p>{totals.recoveryOrders} redeemed recovery {totals.recoveryOrders === 1 ? 'offer' : 'offers'} in this activity window</p></div>
          <div><dt>Fulfillment cases resolved</dt><dd>{totals.resolvedCases}</dd><p>Human resolutions saved with evidence</p></div>
          <div><dt>Approved workflow reuses</dt><dd>{totals.playbookReuses}</dd><p>Recorded reuse of a reviewed procedure</p></div>
          <div><dt>Customer audience</dt><dd>{data.audience.total}</dd><p>{data.audience.vip} VIP · {data.audience.returning} returning · {data.audience.new} new</p></div>
        </dl>
        <p className={styles.note}>Recovery value is part of total revenue, not additional revenue. A recovery purchase does not confirm that the original delivery issue was resolved.</p>
      </section>
      <section className={styles.receipts} aria-labelledby="receipts-title">
        <div className={styles.sectionHeading}><div><h2 id="receipts-title">The orders behind the numbers</h2><p>Receipt-backed outcomes · excludes {totals.seedHistoryOrders} historical orders.</p></div><Link href={workspaceRole === 'manager' ? '/approvals' : '/customers'}>{workspaceRole === 'manager' ? 'Review approvals' : 'View customers'} <ArrowRight size={14} aria-hidden="true" /></Link></div>
        {receiptItems.length ? <>{receiptItems.map(receipt => <details key={receipt.id}><summary><span><strong>{receipt.productName}</strong><small>{date(receipt.completedAt)} · {receipt.offer ? 'Saved offer matched' : 'Completed purchase'}</small></span><span className={styles.receiptValue}><b>{money(receipt.totalCents)}</b><ChevronDown size={14} aria-hidden="true" /></span></summary><dl><div><dt>Receipt</dt><dd>{receipt.id}</dd></div><div><dt>Run</dt><dd>{receipt.runId}</dd></div>{receipt.offer && <div><dt>Saved offer</dt><dd>{receipt.offer.campaignId} · prepared {date(receipt.offer.generatedAt)}</dd></div>}</dl></details>)}<div className={styles.receiptPager} aria-label="Receipt pages"><button type="button" className="button button-secondary" disabled={loading || !current.previousCursors.length} onClick={goNewer}>Newer receipts</button><span>Page {pageNumber} · {receiptItems.length} shown · {data.receipts.total} total</span><button type="button" className="button button-secondary" disabled={loading || !data.receipts.nextCursor} onClick={goOlder}>Older receipts</button></div></> : <p className={styles.empty}>{data.receipts.total ? 'No receipts are available on this page.' : 'No completed orders yet. Growth activity and customer purchases will appear here when they have saved receipts.'}</p>}
      </section>
      <p className={styles.method}>Checkout conversion measures scenario purchase attempts that reached a saved receipt, not website visitor conversion. Incremental lift, retention lift, and ROI require a merchant baseline and cost data.</p>
    </>}
  </div>;
}
