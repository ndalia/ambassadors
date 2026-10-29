'use client';

import { useEffect, useState } from 'react';
import type { PortalOrderHistory as History } from '../contracts';
import { getPortalOrderHistory } from '../lib/client/portal-api';
import styles from './PortalOrderHistory.module.css';

const states = { requested: 'Request recorded', running: 'In progress', needs_human: 'With our team', completed: 'Completed', failed: 'Failed' };
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
export function PortalOrderHistory({ customerId }: { customerId: string }) {
  return <OrderHistorySession key={customerId} customerId={customerId} />;
}
function OrderHistorySession({ customerId }: { customerId: string }) {
  const [snapshot, setSnapshot] = useState<History | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try { const result = await getPortalOrderHistory(customerId); if (active) { setSnapshot(result); setFailed(false); } }
      catch { if (active) setFailed(true); }
      finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId]);
  return <section className={styles.panel} aria-labelledby="portal-order-history-title"><div className="shop-eyebrow">ORDER STATUS</div><h2 id="portal-order-history-title">Your order requests</h2><p className={styles.note}>Orders handled by your Ambassador. This demo uses simulated orders; receipts confirm recorded orders and do not track shipment or delivery.</p>
    {failed && <p className="shop-error" role="alert">Order request history is unavailable.{snapshot ? ' Showing a historical snapshot; current status may have changed.' : ' No verified order history is available.'}</p>}
    {!snapshot && !failed && <p role="status">Loading your order requests…</p>}
    {snapshot && <><p className={styles.note}>Showing {snapshot.orders.length} newest of {snapshot.total} order requests · checked <time dateTime={snapshot.asOf}>{new Date(snapshot.asOf).toLocaleString()}</time>.</p>{snapshot.orders.length ? <div className={styles.orders}>{snapshot.orders.map((order) => <article key={order.orderId} className={styles.order}><header><h3>{order.productName?.trim() || 'Previously requested item'}</h3><strong className={styles.status}>{states[order.state]}</strong></header><p>Quantity {order.quantity} · Order total {money(order.totalCents)} USD</p><p>Requested <time dateTime={order.requestedAt}>{new Date(order.requestedAt).toLocaleString()}</time></p><p>Order <code>{order.orderId}</code></p>{order.receipt && <div className={styles.receipt}><strong>{order.receipt.kind === 'simulated_store_fulfillment' ? 'Store fulfillment receipt' : 'Order receipt'}</strong><p>Receipt <code>{order.receipt.id}</code></p><p>{money(order.receipt.totalCents)} USD · <time dateTime={order.receipt.completedAt}>{new Date(order.receipt.completedAt).toLocaleString()}</time></p></div>}</article>)}</div> : <p className={styles.note}>No Ambassadors order requests are recorded yet.</p>}</>}
  </section>;
}
