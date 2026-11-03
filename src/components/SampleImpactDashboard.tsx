import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { sampleImpact as impact } from '@/fixtures/analytics-impact';
import styles from '@/app/(workspace)/analytics/page.module.css';

const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const percent = (value: number) => value.toFixed(1) + '%';
const sourceNames = { personal_edit: 'Personalized edits', recovery: 'Customer recovery', storefront: 'Storefront discovery' };

export function SampleImpactDashboard() {
  const peak = Math.max(...impact.weeks.map(week => week.revenueCents));
  return <>
    <div className={styles.sampleNotice}><strong>Illustrative 30-day impact</strong><span>Seeded fictional activity · Oct 4–Nov 2, 2026 · not actual merchant results</span></div>
    <dl className={styles.kpis} aria-label="Illustrative sample impact metrics">
      <div className={styles.primary}><dt>Sample order value</dt><dd>{money(impact.revenueCents)}</dd><p>{impact.orders.toLocaleString()} fictional completed orders</p></div>
      <div><dt>Sample revenue growth</dt><dd>+{percent(impact.revenueGrowth)}</dd><p>Last 15 days vs first 15 days in this sample</p></div>
      <div><dt>Sample purchase conversion</dt><dd>{percent(impact.conversion)}</dd><p>{impact.orders.toLocaleString()} orders / {impact.sessions.toLocaleString()} fictional storefront sessions</p></div>
      <div><dt>Average order value</dt><dd>{money(impact.averageOrderCents)}</dd><p>Derived from the seeded order history</p></div>
    </dl>
    <div className={styles.charts}>
      <section className={styles.revenue} aria-labelledby="sample-revenue-title"><div className={styles.sectionHeading}><div><h2 id="sample-revenue-title">Sample revenue trend</h2><p>Five consecutive six-day periods · fictional order value</p></div></div>
        <ol className={`${styles.chart} ${styles.sampleChart}`} aria-label="Illustrative revenue trend">{impact.weeks.map(week => <li key={week.label}><span className={styles.barValue}>{money(week.revenueCents)}</span><div className={styles.barSpace}><div className={styles.bar} style={{ height: `${week.revenueCents / peak * 100}%` }} aria-hidden="true" /></div><span className={styles.period}>{week.label}</span><span className={styles.orderCount}>{week.orders} orders</span></li>)}</ol>
      </section>
      <section className={styles.sources} aria-labelledby="sample-sources-title"><h2 id="sample-sources-title">Where the value comes from</h2><p>Sample orders grouped by their fictional customer journey.</p><dl className={styles.sourceRows}>{impact.sources.map(source => <div key={source.source}><dt>{sourceNames[source.source]}<small>{source.orders} sample orders</small></dt><dd>{money(source.revenueCents)}</dd></div>)}</dl><p className={styles.note}>These are seeded journey associations, not causal lift or real customer transactions.</p><Link href="/demo-loop">Show Maya’s working journey <ArrowRight size={14} aria-hidden="true" /></Link></section>
    </div>
    <section className={styles.impact} aria-labelledby="sample-care-title"><div className={styles.sectionHeading}><div><h2 id="sample-care-title">Repeat business & service efficiency</h2><p>Illustrative outcomes derived from the same sample orders.</p></div></div><dl className={styles.impactMetrics}>
      <div><dt>Returning-customer order share</dt><dd>{percent(impact.returningOrderShare)}</dd><p>Sample orders marked as returning customers</p></div>
      <div><dt>Automatic fulfillment</dt><dd>{percent(impact.automaticOrders / impact.orders * 100)}</dd><p>{impact.automaticOrders} sample orders without an operator</p></div>
      <div><dt>Reviewed procedure reuses</dt><dd>{impact.playbookReuses}</dd><p>Sample orders assigned to an approved playbook</p></div>
      <div><dt>Human-assisted resolutions</dt><dd>{impact.resolvedCases}</dd><p>Sample orders completed with an operator</p></div>
    </dl></section>
    <section className={styles.impact} aria-labelledby="sample-funnel-title"><div className={styles.sectionHeading}><div><h2 id="sample-funnel-title">Sample customer funnel</h2><p>Each stage uses the seeded daily activity history.</p></div></div><ol className={styles.funnel}>{[
      ['Storefront sessions', impact.sessions], ['Product views', impact.productViews], ['Checkout starts', impact.checkoutStarts], ['Completed orders', impact.orders],
    ].map(([label, value]) => <li key={label}><span>{label}</span><strong>{Number(value).toLocaleString()}</strong><div aria-hidden="true"><i style={{ width: `${Number(value) / impact.sessions * 100}%` }} /></div></li>)}</ol></section>
    <p className={styles.method}>This presentation history is isolated from the working storefront, orders, inventory, messaging, and recorded Analytics. Switch to Recorded activity to inspect saved receipts from the working demo.</p>
  </>;
}
