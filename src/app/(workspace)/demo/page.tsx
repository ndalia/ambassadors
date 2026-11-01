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

export default function DemoStory() {
  const { persona, selectedCustomerId, selectCustomer, busy } = useDemoSession();
  const [snapshot, setSnapshot] = useState<{ persona: string; value: SkincareOverview } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const inFlight = useRef(false);
  const overview = snapshot?.persona === persona ? snapshot.value : null;
  useEffect(() => {
    if (!persona) return;
    let active = true;
    setLoading(true); setError(null);
    void getSkincareOverview().then(result => {
      if (!active) return;
      setSnapshot({ persona, value: result.data });
    }).catch(reason => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [persona, refresh]);
  useEffect(() => {
    const update = () => { if (!inFlight.current) setRefresh(value => value + 1); };
    window.addEventListener('ambassadors:workflow-updated', update);
    return () => window.removeEventListener('ambassadors:workflow-updated', update);
  }, []);
  useEffect(() => { inFlight.current = loading; }, [loading]);

  const selected = overview?.customers.find(entry => entry.customer.id === selectedCustomerId);
  const examples = ['maya', 'jordan', 'priya'].flatMap(id => overview?.customers.filter(entry => entry.customer.id === id) ?? []);
  const drop = overview?.customers.flatMap(entry => entry.recommendations).find(entry => entry.product.id === overview.campaign.productId)?.product;

  return <div className={styles.demo}>
    <header className={styles.heading}><div><div className="eyebrow">FICTIONAL BRAND · WORKING DEMO</div><h1>Dew Edit</h1><p>One customer relationship. Every next move.</p></div><button type="button" className="button button-secondary" disabled={!persona || loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} />{loading ? 'Checking activity…' : 'Refresh activity'}</button></header>
    <nav className={styles.steps} aria-label="Demo story"><a href="#opportunity">01 Opportunity</a><a href="#personalization">02 Personalize</a><a href="#human-review">03 Resolve & learn</a><a href="#outcomes">04 Outcomes</a></nav>
    {error && <p className="error-banner" role="alert">{error}{overview ? ' The last verified snapshot remains below.' : ' Start the skincare scenario to load this story.'}</p>}
    {!overview && !error && <p className="loading-state" role="status">{persona ? 'Loading the saved brand relationship…' : 'Choose Operator or Manager to open the demo.'}</p>}
    {overview && <>
      <section className={styles.opportunity} id="opportunity" aria-labelledby="opportunity-title"><div className={styles.opportunityCopy}><div className="eyebrow">GROWTH · {overview.campaign.title}</div><h2 id="opportunity-title">A new drop.<br />A personal reason.</h2><p>{drop?.name ?? 'The new drop'} is open to eligible VIP customers before the public release. Each person’s edit uses their own preferences, budget, feedback, and current availability.</p><dl className={styles.audience}><div><dt>Seeded customers</dt><dd>{overview.audience.total}</dd></div><div><dt>Eligible for this drop</dt><dd>{overview.audience.eligible}</dd></div></dl><p className={styles.note}>{overview.audience.vip} VIP · {overview.audience.returning} returning · {overview.audience.new} new customers. This illustrates a shared workflow across a fictional audience.</p><p className={styles.note}>Public release {time(overview.campaign.publicReleaseAt)}</p><Link href="/campaigns" className={styles.textLink}>Prepare campaign offers <ArrowRight size={16} /></Link></div><div className={styles.opportunityImage}><img src="/ui/dew-edit/hero.png" alt="Dew Edit skincare collection in warm natural light" /><span>THE DEW DROP</span></div></section>
      <section id="personalization" className={styles.section} aria-labelledby="personalization-title"><header className={styles.sectionHeading}><div><div className="eyebrow">PERSONALIZATION · LOYALTY</div><h2 id="personalization-title">Same launch. Different next steps.</h2></div><span className={styles.note}>Snapshot checked {time(overview.asOf)}</span></header><div className={styles.comparison}>{examples.map(({ customer, access, recommendations }) => <article key={customer.id} className={selectedCustomerId === customer.id ? styles.selected : undefined}><button type="button" className={styles.person} aria-pressed={selectedCustomerId === customer.id} disabled={busy} onClick={() => void selectCustomer(customer.id)}><span>{customer.name.split(' ')[0]}</span><small>{customer.beauty?.vipEarlyAccess ? 'VIP early access' : customer.segment === 'new' ? 'New relationship' : 'Returning customer'}</small></button><p className={styles.preferences}>{customer.beauty?.routineInterests.join(' · ') || 'No routine interests saved'}<br />{customer.beauty?.productPreferences.join(' · ') || 'No product preferences saved'} · {money(customer.budgetCents)} budget</p><p className={styles.access}>{access.reason === 'VIP_EARLY_ACCESS' ? 'Your VIP benefit unlocks this drop now.' : access.reason === 'PUBLIC_RELEASE' ? 'The drop is now open to everyone.' : `Public access starts ${time(access.publicReleaseAt)}.`}</p><ol className={styles.recommendations}>{recommendations.slice(0, 3).map(({ product, reason }, index) => <li key={product.id}><span className={styles.rank}>{index + 1}</span><div><strong>{product.name}</strong><span>{money(product.priceCents)}</span><p>{reason}</p></div></li>)}</ol>{customer.beauty && <small className={styles.source}>{customer.beauty.source.replaceAll('_', ' ')} · saved {time(customer.beauty.updatedAt)}</small>}<a className={styles.textLink} href={'/shop/' + encodeURIComponent(customer.id)} target="_blank" rel="noreferrer">Open personal storefront <ArrowUpRight size={14} /></a></article>)}</div>
      {selected && <div className={styles.experience}><div><h3>Engage {selected.customer.name.split(' ')[0]}</h3><p>Prepare a saved recommendation task and send product cards through the configured customer contact. A product choice is interest; checkout requires separate approval.</p></div><CustomerExperienceControl customerId={selected.customer.id} customerName={selected.customer.name} persona={persona} disabled={busy} onSelect={selectCustomer} /></div>}
      </section>
      <section id="human-review" className={styles.section} aria-labelledby="review-title"><header className={styles.sectionHeading}><div><div className="eyebrow">SUPPORT · REVIEWED IMPROVEMENT</div><h2 id="review-title">A human decision becomes the next successful action.</h2></div></header><div className={styles.review}><div><span className={styles.number}>01</span><h3>Rescue the purchase</h3><p>Maya’s drop needs reserve-location fulfillment. An operator resolves the saved case and records the evidence.</p><Link href="/operator" className={styles.textLink}>Open exception inbox <ArrowRight size={14} /></Link></div><div><span className={styles.number}>02</span><h3>Care for the relationship</h3><p>Review Jordan’s delayed order, propose a relevant goodwill offer, and ask a manager to approve its exact terms.</p><button type="button" className={styles.textLink} disabled={busy} onClick={async () => { if (await selectCustomer('jordan')) window.location.assign('/workflows#shipment-recovery-cases'); }}>Open Jordan’s recovery <ArrowRight size={14} /></button></div><div><span className={styles.number}>03</span><h3>Approve, then reuse</h3><p>A manager approves the bounded fulfillment procedure. A similar purchase still needs fresh customer consent.</p><Link href="/approvals" className={styles.textLink}>Review approvals <ArrowRight size={14} /></Link><Link href="/intelligence" className={styles.textLink}>Inspect learned procedures <ArrowRight size={14} /></Link></div></div></section>
      <section id="outcomes" className={styles.section} aria-labelledby="outcomes-title"><header className={styles.sectionHeading}><div><div className="eyebrow">RECORDED DEMO OUTCOMES</div><h2 id="outcomes-title">Show the work that completed.</h2></div><button type="button" className="button button-secondary" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh outcomes</button></header><dl className={styles.outcomes}><div><dt>Completed demo orders</dt><dd>{overview.outcomes.completedOrders}</dd></div><div><dt>Simulated revenue</dt><dd>{money(overview.outcomes.revenueCents)}</dd></div><div><dt>Resolved fulfillment cases</dt><dd>{overview.outcomes.resolvedCases}</dd></div><div><dt>Approved procedure reuses</dt><dd>{overview.outcomes.playbookReuses}</dd></div></dl><p className={styles.note}>Since scenario start {time(overview.scenarioStartedAt)}. {overview.outcomes.seedHistoryOrders} seeded historical orders are shown separately. Revenue is simulated and does not establish incremental sales or retention lift.</p><div className={styles.receipts}>{overview.outcomes.receipts.length ? overview.outcomes.receipts.map(receipt => <details key={receipt.id}><summary><span>Receipt {receipt.id}</span><strong>{money(receipt.totalCents)}</strong></summary><dl><div><dt>Product</dt><dd>{receipt.productId}</dd></div><div><dt>Run</dt><dd>{receipt.runId}</dd></div>{receipt.offer && <div><dt>Matching saved offer</dt><dd>{receipt.offer.campaignId} · prepared {time(receipt.offer.generatedAt)}</dd></div>}<div><dt>Completed</dt><dd>{time(receipt.completedAt)}</dd></div></dl></details>) : <p className={styles.note}>No completed demo receipts yet. Complete the first customer purchase to see its outcome here.</p>}</div><Link href="/dashboard" className={styles.textLink}>Open team outcomes <ArrowRight size={14} /></Link></section>
    </>}
  </div>;
}
