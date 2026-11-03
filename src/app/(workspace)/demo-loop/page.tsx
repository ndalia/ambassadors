'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, Copy } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { CustomerExperienceControl } from '@/components/CustomerExperienceControl';
import styles from '../analytics/page.module.css';

export default function DemoLoop() {
  const { authMode, persona, workspaceRole, busy, customers, selectCustomer } = useDemoSession();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const maya = customers.find(customer => customer.id === 'maya');
  async function copyStorefront() {
    try { await navigator.clipboard.writeText(new URL('/shop/maya', window.location.origin).href); setCopied(true); setCopyError(false); }
    catch { setCopyError(true); }
  }
  return <div className={styles.analytics}>
    <header className={styles.heading}><div><div className="eyebrow">PRESENTER WORKSPACE</div><h1>Maya’s journey</h1><p>One relationship across Telegram, the customer storefront, and your team.</p></div><Link href="/analytics" className="button button-secondary">Back to Analytics <ArrowRight size={14} /></Link></header>
    <div className={styles.loopIntro}><strong>Keep three windows ready</strong><p>Maya’s customer browser, this staff workspace, and the Ambassadors chat in Telegram. Customer and staff accounts need separate browser profiles.</p></div>
    <ol className={styles.journey}>
      <li><span className={styles.stepNumber}>01</span><div><h2>A personal edit arrives in Telegram</h2><p>Start Maya’s experience after she has connected Telegram for order updates and personal recommendations. Open the real product cards in her chat.</p>{maya && <CustomerExperienceControl customerId="maya" customerName={maya.name} persona={persona} hosted={authMode === 'supabase'} disabled={busy} onSelect={selectCustomer} />}{!maya && <p className={styles.note}>Maya’s saved customer profile must load before starting.</p>}</div></li>
      <li><span className={styles.stepNumber}>02</span><div><h2>Maya chooses in her own storefront</h2><p>Use a Telegram product link, or open the storefront in Maya’s signed-in browser. Confirm the exact product and price to make one simulated purchase.</p><button type="button" className="button button-secondary" onClick={() => void copyStorefront()}><Copy size={14} />{copied ? 'Storefront link copied' : 'Copy Maya’s storefront link'}</button><p className={styles.note}>/shop/maya · signed in as Maya. Opening it in a staff session requires customer sign-in.</p>{copyError && <p role="alert">Copy unavailable. Open /shop/maya in Maya’s browser profile.</p>}</div></li>
      <li><span className={styles.stepNumber}>03</span><div><h2>The operator sees the same relationship</h2><p>Inspect Maya’s saved order and preferences. If a purchase needs fulfillment help, open its case and record a resolution. An approved playbook may already handle matching cases automatically.</p><div className={styles.journeyLinks}><Link href="/customers/maya">Maya’s operator view <ArrowRight size={14} /></Link>{workspaceRole === 'operator' ? <Link href="/operator">Exception inbox <ArrowRight size={14} /></Link> : <Link href="/approvals">Manager approvals <ArrowRight size={14} /></Link>}<Link href="/customer-replies?customerId=maya">Customer replies <ArrowRight size={14} /></Link></div></div></li>
      <li><span className={styles.stepNumber}>04</span><div><h2>Telegram closes the loop</h2><p>Show the receipt-linked order update in the same chat. If demonstrating support, report a delay against a saved order, review any recovery offer as Manager, and let Maya approve the new purchase separately.</p><div className={styles.journeyLinks}><Link href={workspaceRole === 'manager' ? '/approvals' : '/workflows'}>{workspaceRole === 'manager' ? 'Review recovery offers' : 'Open recovery'} <ArrowRight size={14} /></Link><Link href="/analytics?view=recorded">Show the recorded impact <ArrowRight size={14} /></Link></div></div></li>
    </ol>
    <p className={styles.method}>Purchases are simulated. Telegram provider acceptance is shown separately from delivery or reading. Saved cases and approvals persist; the walkthrough does not reset them or bypass customer consent.</p>
  </div>;
}
