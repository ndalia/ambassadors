'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Customer, MerchantOrderNotification, ZapierOrderSource } from '../contracts';
import { ApiError, errorMessage, getZapierMerchantOrders, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import styles from './ZapierMerchantOrders.module.css';

const dateLabel = (value: string) => Number.isNaN(Date.parse(value)) ? 'Time not reported' : new Date(value).toLocaleString();
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const reasonNames: Record<string, string> = { PROMOTIONS_DISABLED: 'This customer wants order updates only.', MESSAGING_DISABLED: 'This customer has turned off messages.', REQUEST_EXPIRED: 'The purchase notification window has expired.', WORKFLOW_DISABLED: 'This workflow is disabled.', PROVIDER_REJECTED: 'Telegram rejected the message.', CONSENT_REQUIRED: 'Customer permission is required.', CONTACT_CHANGED: 'The connected customer chat changed.', STALE_RECOMMENDATION: 'The customer context changed.', TRANSPORT_DISABLED: 'Telegram sending is disabled.', PROVIDER_OUTCOME_UNKNOWN: 'The provider outcome is unknown; review it before another send.', REASONING_FAILED: 'Personalized reasoning did not complete.', DELIVERY_FAILED: 'A complete message acceptance is not confirmed.', NO_RECOMMENDATIONS: 'No eligible recommendations were found.', INTERNAL_ERROR: 'Processing needs review.' };
export function merchantNotificationLabel(notification: MerchantOrderNotification): string {
  if (notification.state === 'accepted') {
    const proof = notification.deliveryReceiptId && (notification.workflowId === 'purchase_confirmation' || (notification.taskId && Number.isSafeInteger(notification.taskVersion) && notification.taskVersion! >= 0 && notification.reasoningReceiptId));
    return proof ? 'Accepted by Telegram' : 'Acceptance not confirmed';
  }
  return { queued: 'Queued', running: notification.step === 'reasoning' ? 'Preparing recommendations' : notification.step === 'delivery' ? 'Submitting to Telegram' : 'Processing', skipped: 'Skipped', failed: 'Failed · complete acceptance not confirmed', needs_attention: 'Needs attention', cancelled: 'Cancelled' }[notification.state] ?? 'Status not confirmed';
}
export function ZapierMerchantOrders({ customer }: { customer: Customer }) {
  const { persona } = useDemoSession();
  if (!isStaffPersona(persona)) return null;
  return <MerchantOrdersSession key={persona + ':' + customer.id} customer={customer} manager={persona === 'manager_demo'} />;
}
function MerchantOrdersSession({ customer, manager }: { customer: Customer; manager: boolean }) {
  const [source, setSource] = useState<ZapierOrderSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(false); const inFlight = useRef(false); const blocked = useRef(false);
  const refresh = useCallback(async (explicit = false) => {
    if (inFlight.current || document.hidden || (blocked.current && !explicit)) return;
    inFlight.current = true; setLoading(true);
    try { const result = await getZapierMerchantOrders(customer.id); if (alive.current) { setSource(result.data); setError(null); blocked.current = false; } }
    catch (reason) { if (alive.current) { setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Merchant purchase events are not configured for this workspace.' : errorMessage(reason)); if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true; } }
    finally { if (alive.current) { inFlight.current = false; setLoading(false); } }
  }, [customer.id]);
  useEffect(() => {
    alive.current = true; void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); if (alive.current) setNotice(label + ' copied.'); }
    catch { if (alive.current) setNotice('Select and copy the displayed text.'); }
  }
  const sample = JSON.stringify({ eventId: '<stable source event ID>', kind: 'order.completed', externalOrderId: '<merchant order ID>', customerId: customer.id, productId: '<mapped catalog product ID>', quantity: 1, paidTotalCents: 6800, currency: 'USD', occurredAt: '<source purchase timestamp with timezone>' }, null, 2);
  return <section className={styles.panel} aria-label="Merchant purchase events"><header className={styles.heading}><div><div className="eyebrow">MERCHANT PURCHASE SIGNALS</div><h2>Purchases reported by your store</h2><p>External purchase facts inform this customer's next recommendations. Confirmation and follow-up outcomes are recorded independently.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh purchases'}</button></header>
    {error && <p className={styles.error} role="alert">{error}{source ? ' The last successful snapshot remains below.' : ' Purchase records are unavailable.'}</p>}{notice && <p className={styles.note} role="status">{notice}</p>}
    {!source ? <p className={styles.note} role="status">{loading ? 'Loading merchant purchase records…' : 'No verified purchase snapshot is available.'}</p> : <>
      <p className={styles.note}>{source.enabled ? source.configured ? 'Purchase events enabled' : 'Configuration required' : 'Purchase events disabled'}. Recorded purchases remain available when new events are disabled.</p>
      {manager && <details className={styles.setup}><summary>Purchase event setup and customer mapping</summary><dl><div><dt>Purchase endpoint · POST</dt><dd><code>{source.endpoint}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {source.configured ? 'configured on the server' : 'not configured'}</dd></div><div><dt>Customer mapping ID</dt><dd><code>{customer.id}</code></dd></div></dl><button type="button" className="button button-secondary" onClick={() => void copy(customer.id, 'Customer mapping ID')}>Copy customer ID</button><p>Local adapter: a cloud Zap cannot reach a localhost address. A reachable deployment and server configuration are needed for cloud connectivity.</p><p>Map an existing customer and catalog product. Use the stable source event ID and the actual purchase time with a timezone. Replace placeholders and the example quantity and paid total with merchant values; the reported total is purchase history, not a catalog quote.</p><pre aria-label="Merchant purchase sample JSON">{sample}</pre><button type="button" className="button button-secondary" onClick={() => void copy(sample, 'Purchase event template')}>Copy event template</button></details>}
      <div className={styles.purchases}><h3>Recent merchant-reported purchases</h3>{source.purchases.length ? source.purchases.slice(0, 20).map((purchase) => { const notifications = source.notifications.filter((notification) => notification.purchaseFactId === purchase.id).slice(0, 40); const receipts = source.receipts.filter((receipt) => receipt.purchaseFactId === purchase.id); return <article className={styles.purchase} id={'merchant-purchase-' + purchase.id} key={purchase.id}><header><strong>{purchase.productName}</strong><span>{money(purchase.paidTotalCents)} USD · paid total</span></header><p>Merchant reported · {purchase.quantity} {purchase.quantity === 1 ? 'item' : 'items'} · purchased {dateLabel(purchase.occurredAt)}</p><p>External order <code>{purchase.externalOrderId}</code></p><div className={styles.outcomes}>{(['purchase_confirmation', 'personalized_followup'] as const).map((workflow) => { const rows = notifications.filter((notification) => notification.workflowId === workflow); return <section key={workflow}><h4>{workflow === 'purchase_confirmation' ? 'Order confirmation' : 'Personalized follow-up'}</h4>{rows.length ? rows.map((notification) => <div key={notification.id}><strong>{merchantNotificationLabel(notification)}</strong>{notification.reasonCode && <p>{reasonNames[notification.reasonCode] ?? 'Review the recorded processing outcome.'}</p>}<small>Updated {dateLabel(notification.updatedAt)}</small><details><summary>Notification record</summary><code>{notification.id}</code>{notification.deliveryReceiptId && <p>Delivery receipt <code>{notification.deliveryReceiptId}</code></p>}</details></div>) : <p>No notification decision in this snapshot.</p>}</section>; })}</div><details><summary>Purchase fact and source receipts</summary><p>Fact <code>{purchase.id}</code> · received {dateLabel(purchase.receivedAt)}</p>{receipts.length ? receipts.map((receipt) => <p key={receipt.id}>Event <code>{receipt.eventId}</code> · {receipt.status === 'duplicate_order' ? 'Existing purchase reused' : receipt.status === 'recorded' ? 'Purchase recorded' : 'Conflict'} · receipt <code>{receipt.id}</code></p>) : <p>No linked ingest receipt in this snapshot.</p>}</details></article>; }) : <p className={styles.note}>No merchant-reported purchases recorded for {customer.name.split(' ')[0]}.</p>}</div>
      {source.notifications.some((notification) => !source.purchases.some((purchase) => purchase.id === notification.purchaseFactId)) && <details className={styles.events}><summary>Notification decisions outside this purchase snapshot</summary>{source.notifications.slice(0, 40).filter((notification) => !source.purchases.some((purchase) => purchase.id === notification.purchaseFactId)).map((notification) => <article key={notification.id}><strong>{notification.workflowId === 'purchase_confirmation' ? 'Order confirmation' : 'Personalized follow-up'} · {merchantNotificationLabel(notification)}</strong><p>Purchase fact <code>{notification.purchaseFactId}</code></p>{notification.reasonCode && <p>{reasonNames[notification.reasonCode] ?? 'Review the recorded processing outcome.'}</p>}<small>Updated {dateLabel(notification.updatedAt)}</small></article>)}</details>}
      <details className={styles.events}><summary>Recent ingest events</summary>{source.receipts.length ? source.receipts.slice(0, 20).map((receipt) => <article key={receipt.id}><strong>{receipt.status === 'conflict' ? 'Conflict' : receipt.status === 'duplicate_order' ? 'Existing purchase reused' : 'Purchase recorded'}</strong><p>Event <code>{receipt.eventId}</code> · external order <code>{receipt.externalOrderId}</code></p>{receipt.reason && <p>{receipt.reason === 'EVENT_TIME_IN_FUTURE' ? 'The source purchase time is in the future.' : 'The external order details conflict with an existing purchase.'} Reconcile the source event explicitly.</p>}<small>{dateLabel(receipt.receivedAt)}</small>{receipt.purchaseFactId && <p>{source.purchases.some((purchase) => purchase.id === receipt.purchaseFactId) ? <a href={'#merchant-purchase-' + receipt.purchaseFactId}>View linked purchase fact</a> : <>Linked fact <code>{receipt.purchaseFactId}</code> · outside this snapshot</>}</p>}</article>) : <p>No ingest receipts recorded.</p>}</details>
    </>}
  </section>;
}
