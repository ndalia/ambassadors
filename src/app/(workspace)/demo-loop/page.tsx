'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, Copy } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { CustomerExperienceControl } from '@/components/CustomerExperienceControl';
import styles from '../analytics/page.module.css';

export default function DemoLoop() {
  const { authMode, persona, workspaceRole, busy, customers, selectedCustomerId } = useDemoSession();
  const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  const customer = customers.find(customer => customer.id === selectedCustomerId);
  const storefront = '/shop/' + encodeURIComponent(selectedCustomerId);
  async function copyStorefront() {
    if (!customer) return;
    try { await navigator.clipboard.writeText(new URL(storefront, window.location.origin).href); setCopied(customer.id); setCopyError(''); }
    catch { setCopyError(selectedCustomerId); }
  }
  return <div className={styles.analytics}>
    <header className={styles.heading}><div><div className="eyebrow">CUSTOMER EXPERIENCE</div><h1>Customer journey</h1><p>One relationship across Telegram, the customer storefront, and your team.</p></div><Link href="/analytics" className="button button-secondary">Back to Analytics <ArrowRight size={14} /></Link></header>
    <p className={styles.note}>Selected customer: {customer?.name ?? 'Choose a customer in the sidebar'}</p>
    <div className={styles.loopIntro}><strong>Keep three windows ready</strong><p>The customer’s browser, this staff workspace, and the Ambassadors chat in Telegram. Customer and staff accounts need separate browser profiles.</p></div>
    <ol className={styles.journey}>
      <li><span className={styles.stepNumber}>01</span><div><h2>A personal edit arrives in Telegram</h2><p>Start the selected customer’s experience after they have connected Telegram for order updates and personal recommendations. Open the product cards in their chat.</p>{customer && <CustomerExperienceControl customerId={customer.id} customerName={customer.name} persona={persona} hosted={authMode === 'supabase'} disabled={busy} />}{!customer && <p className={styles.note}>Select a customer with a saved profile before starting.</p>}</div></li>
      <li><span className={styles.stepNumber}>02</span><div><h2>The customer chooses in their storefront</h2><p>Use a Telegram product link, or open the storefront in the customer’s signed-in browser. Confirm the exact product and price to make one simulated purchase.</p><button type="button" className="button button-secondary" disabled={!customer} onClick={() => void copyStorefront()}><Copy size={14} />{copied === selectedCustomerId && customer ? 'Storefront link copied' : 'Copy storefront link'}</button><p className={styles.note}>{customer ? storefront + ' · signed in as ' + customer.name + '.' : 'Select a customer to open their storefront.'} Opening it in a staff session requires customer sign-in.</p>{copyError === selectedCustomerId && customer && <p role="alert">Copy unavailable. Open {storefront} in the customer’s browser profile.</p>}</div></li>
      <li><span className={styles.stepNumber}>03</span><div><h2>The operator sees the same relationship</h2><p>Inspect the selected customer’s saved order and preferences. If a purchase needs fulfillment help, open its case and record a resolution. An approved playbook may already handle matching cases automatically.</p><div className={styles.journeyLinks}>{customer && <Link href={'/customers/' + encodeURIComponent(customer.id)}>Customer relationship <ArrowRight size={14} /></Link>}{workspaceRole === 'operator' ? <Link href="/operator">Exception inbox <ArrowRight size={14} /></Link> : <Link href="/approvals">Manager approvals <ArrowRight size={14} /></Link>}<Link href="/customer-replies">Customer replies <ArrowRight size={14} /></Link></div></div></li>
      <li><span className={styles.stepNumber}>04</span><div><h2>Telegram closes the loop</h2><p>Show the receipt-linked order update in the same chat. If demonstrating support, report a delay against a saved order, review any recovery offer as Manager, and let the customer approve the new purchase separately.</p><div className={styles.journeyLinks}><Link href={workspaceRole === 'manager' ? '/approvals' : '/workflows'}>{workspaceRole === 'manager' ? 'Review recovery offers' : 'Open recovery'} <ArrowRight size={14} /></Link><Link href="/analytics?view=recorded">Show the recorded impact <ArrowRight size={14} /></Link></div></div></li>
    </ol>
    <p className={styles.method}>Purchases are simulated. Telegram provider acceptance is shown separately from delivery or reading. Saved cases and approvals persist; the walkthrough does not reset them or bypass customer consent.</p>
  </div>;
}
