'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, RefreshCw } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { CustomerExperienceControl } from '@/components/CustomerExperienceControl';
import { errorMessage, getSkincareOverview } from '@/lib/api-client';
import type { SkincareOverview } from '@/contracts';
import styles from './page.module.css';

const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const time = (value: string) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function GrowthWorkspace() {
  const { authMode, persona, selectedCustomerId, customers: directoryCustomers = [], selectCustomer, busy } = useDemoSession();
  const [snapshot, setSnapshot] = useState<{ persona: string; value: SkincareOverview } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [comparisonIds, setComparisonIds] = useState<string[]>([]);
  const inFlight = useRef(false);
  const overview = snapshot?.persona === persona ? snapshot.value : null;
  useEffect(() => {
    if (!persona) return;
    let active = true;
    setLoading(true); setError(null);
    void getSkincareOverview(comparisonIds.length ? { customerIds: comparisonIds } : {}).then(result => {
      if (!active) return;
      setSnapshot({ persona, value: result.data });
    }).catch(reason => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [persona, refresh, comparisonIds]);
  useEffect(() => {
    const update = () => { if (!inFlight.current) setRefresh(value => value + 1); };
    window.addEventListener('ambassadors:workflow-updated', update);
    return () => window.removeEventListener('ambassadors:workflow-updated', update);
  }, []);
  useEffect(() => { inFlight.current = loading; }, [loading]);

  const selected = overview?.customers.find(entry => entry.customer.id === selectedCustomerId);
  const visibleIds = comparisonIds.length ? comparisonIds : overview?.customers.slice(0, 3).map(entry => entry.customer.id) ?? [];
  const previewChoices = [...new Map([...(overview?.customers.map(entry => entry.customer) ?? []), ...directoryCustomers.filter(customer => customer.beauty)].map(customer => [customer.id, customer])).values()];
  const examples = visibleIds.flatMap(id => overview?.customers.filter(entry => entry.customer.id === id) ?? []);
  const drop = overview?.customers.flatMap(entry => entry.recommendations).find(entry => entry.product.id === overview.campaign.productId)?.product;
  const releaseStatus = overview?.customers.some(entry => entry.access.reason === 'PUBLIC_RELEASE') ? 'Open to all customers'
    : overview?.customers.some(entry => entry.access.reason === 'VIP_EARLY_ACCESS') ? 'VIP early access' : 'Scheduled';

  async function choosePreview(index: number, customerId: string) {
    setComparisonIds(visibleIds.map((id, position) => position === index ? customerId : id));
    await selectCustomer(customerId);
  }

  return <div className={styles.growth}>
    <header className={styles.heading}>
      <div><div className="eyebrow">CUSTOMER GROWTH</div><h1>Growth</h1><p>Manage launches and tailor the next offer.</p></div>
      <button type="button" className="button button-secondary" disabled={!persona || loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} />{loading ? 'Checking activity…' : 'Refresh activity'}</button>
    </header>
    {error && <p className="error-banner" role="alert">{error}{overview ? ' The last verified snapshot remains below.' : ' Launch activity is unavailable.'}</p>}
    {!overview && !error && <p className="loading-state" role="status">{persona ? 'Loading customer and launch activity…' : 'Choose a workspace role to continue.'}</p>}
    {overview && <>
      <section className={styles.opportunity} aria-labelledby="opportunity-title">
        <div className={styles.opportunityCopy}>
          <div className={styles.launchHeading}><span className="eyebrow">CURRENT LAUNCH</span><span className={styles.status}>{releaseStatus}</span></div>
          <h2 id="opportunity-title">{overview.campaign.title}</h2>
          <p>{drop ? drop.name + ' · ' : ''}Customer recommendations reflect saved preferences, feedback, budget, and current availability.</p>
          <dl className={styles.audience}><div><dt>Customers</dt><dd>{overview.audience.total}</dd></div><div><dt>Eligible now</dt><dd>{overview.audience.eligible}</dd></div></dl>
          <p className={styles.note}>{overview.audience.vip} VIP · {overview.audience.returning} returning · {overview.audience.new} new customers</p>
          <p className={styles.release}>Public release <time dateTime={overview.campaign.publicReleaseAt}>{time(overview.campaign.publicReleaseAt)}</time></p>
          <Link href="/campaigns" className="button button-primary">Review launch offers <ArrowRight size={15} /></Link>
        </div>
        <div className={styles.opportunityImage}><img src="/ui/dew-edit/hero.png" alt="Dew Edit skincare collection in warm natural light" /></div>
      </section>
      <section className={styles.section} aria-labelledby="personalization-title">
        <header className={styles.sectionHeading}><div><h2 id="personalization-title">Customer previews</h2><p>Compare up to three customers. Use sidebar search to find another customer, then choose them here.</p></div><span className={styles.note}>Showing {examples.length} of {overview.audience.total} customers · Checked {time(overview.asOf)}</span></header>
        <div className={styles.comparison}>{examples.map(({ customer, access, recommendations }, index) => <article key={customer.id} className={selectedCustomerId === customer.id ? styles.selected : undefined}>
          <div className={styles.person}><label className={styles.customerChoice}>Customer preview {index + 1}<select aria-label={'Customer preview ' + (index + 1)} value={customer.id} disabled={busy} onChange={event => void choosePreview(index, event.target.value)}>{previewChoices.map(choice => <option key={choice.id} value={choice.id} disabled={visibleIds.includes(choice.id) && choice.id !== customer.id}>{choice.name}</option>)}</select></label><small>{customer.beauty?.vipEarlyAccess ? 'VIP' : customer.segment === 'new' ? 'New customer' : 'Returning'}</small></div>
          <p className={styles.preferences}>{customer.beauty?.routineInterests.join(' · ') || 'No routine interests saved'}<br />{customer.beauty?.productPreferences.join(' · ') || 'No product preferences saved'} · {money(customer.budgetCents)} budget</p>
          <p className={styles.access}>{access.reason === 'VIP_EARLY_ACCESS' ? 'VIP early access active' : access.reason === 'PUBLIC_RELEASE' ? 'Public access active' : `Access begins ${time(access.publicReleaseAt)}`}</p>
          <ol className={styles.recommendations}>{recommendations.slice(0, 3).map(({ product, reason }, rank) => <li key={product.id}><span className={styles.rank}>{rank + 1}</span><div><strong>{product.name}</strong><span>{money(product.priceCents)}</span><p>{reason}</p></div></li>)}</ol>
          {customer.beauty && <small className={styles.source} title={'Source: ' + customer.beauty.source}>Profile updated {time(customer.beauty.updatedAt)}</small>}
          <div className={styles.customerLinks}><button type="button" className={styles.textLink} disabled={busy} onClick={() => void selectCustomer(customer.id)}>{selectedCustomerId === customer.id ? 'Selected customer' : 'Select customer'} <ArrowRight size={13} /></button>{authMode !== 'supabase' && <a className={styles.textLink} href={'/shop/' + encodeURIComponent(customer.id)} target="_blank" rel="noreferrer">Storefront <ArrowUpRight size={13} /></a>}</div>
        </article>)}</div>
        {selected && <div className={styles.experience}><div><h3>Engage {selected.customer.name.split(' ')[0]}</h3><p>Send a personal edit to the customer’s connected Telegram chat. Their contact and messaging preferences apply.</p><Link href={'/customers/' + encodeURIComponent(selected.customer.id)} className={styles.textLink}>Customer relationship <ArrowRight size={13} /></Link></div><CustomerExperienceControl customerId={selected.customer.id} customerName={selected.customer.name} persona={persona} hosted={authMode === 'supabase'} disabled={busy} onSelect={selectCustomer} /></div>}
      </section>
      <section className={styles.section} aria-labelledby="outcomes-title">
        <header className={styles.sectionHeading}><div><h2 id="outcomes-title">Recorded outcomes</h2><p>Completed orders and reviewed workflow activity.</p></div><button type="button" className="button button-secondary" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh outcomes</button></header>
        <dl className={styles.outcomes}><div><dt>Completed orders</dt><dd>{overview.outcomes.completedOrders}</dd></div><div><dt>Order value</dt><dd>{money(overview.outcomes.revenueCents)}</dd></div><div><dt>Cases resolved</dt><dd>{overview.outcomes.resolvedCases}</dd></div><div><dt>Approved workflow reuses</dt><dd>{overview.outcomes.playbookReuses}</dd></div></dl>
        <p className={styles.note}>Activity since {time(overview.scenarioStartedAt)} · excludes {overview.outcomes.seedHistoryOrders} historical orders.</p>
        <div className={styles.receipts}>{overview.outcomes.receipts.length ? overview.outcomes.receipts.map(receipt => <details key={receipt.id}><summary><span>Order receipt · {time(receipt.completedAt)}</span><strong>{money(receipt.totalCents)}</strong></summary><dl><div><dt>Receipt</dt><dd>{receipt.id}</dd></div><div><dt>Product</dt><dd>{receipt.productId}</dd></div><div><dt>Run</dt><dd>{receipt.runId}</dd></div>{receipt.offer && <div><dt>Matching saved offer</dt><dd>{receipt.offer.campaignId} · prepared {time(receipt.offer.generatedAt)}</dd></div>}<div><dt>Completed</dt><dd>{time(receipt.completedAt)}</dd></div></dl></details>) : <p className={styles.note}>No completed orders in this activity window.</p>}</div>
        <div className={styles.workspaceLinks}><Link href="/dashboard" className={styles.textLink}>Team outcomes <ArrowRight size={14} /></Link><Link href="/operator" className={styles.textLink}>Exception inbox <ArrowRight size={14} /></Link><Link href="/approvals" className={styles.textLink}>Approvals <ArrowRight size={14} /></Link></div>
      </section>
    </>}
  </div>;
}
