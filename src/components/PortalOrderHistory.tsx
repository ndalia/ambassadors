'use client';

import { useEffect, useState } from 'react';
import type { PortalOrderHistoryPage as History } from '../contracts/portal-order-history';
import { getPortalOrderHistoryPage } from '../lib/client/portal-api';
import { getBrowserSessionRevision } from '../lib/api-client';
import styles from './PortalOrderHistory.module.css';

const states = { requested: 'Request recorded', running: 'In progress', needs_human: 'With our team', completed: 'Completed', failed: 'Failed' };
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
export function PortalOrderHistory({ customerId }: { customerId: string }) {
  return <OrderHistorySession key={customerId} customerId={customerId} />;
}
function OrderHistorySession({ customerId }: { customerId: string }) {
  const [snapshot, setSnapshot] = useState<History | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  useEffect(() => {
    let active = true;
    let pending = false;
    const revision = getBrowserSessionRevision();
    setSnapshot(null);
    setFailed(false);
    setLoading(true);
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await getPortalOrderHistoryPage(customerId, { cursor });
        if (active && revision === getBrowserSessionRevision()) { setSnapshot(result); setFailed(false); }
      }
      catch { if (active) setFailed(true); }
      finally {
        pending = false;
        if (active) {
          setLoading(false);
          if (revision !== getBrowserSessionRevision()) { setSnapshot(null); setFailed(true); }
        }
      }
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId, cursor]);
  return <section className={styles.panel} aria-labelledby="portal-order-history-title"><div className="shop-eyebrow">ORDER STATUS</div><h2 id="portal-order-history-title">Your order requests</h2><p className={styles.note}>Orders handled by your Ambassador. Receipts confirm simulated orders; they do not track shipment or delivery.</p>
    {failed && <p className="shop-error" role="alert">Order request history is unavailable.{snapshot ? ' Showing a historical snapshot; current status may have changed.' : ' No verified order history is available.'}</p>}
    {!snapshot && !failed && <p role="status">Loading your order requests…</p>}
    {snapshot && <><p className={styles.note}>Showing {snapshot.orders.length} {cursor ? 'older' : 'newest'} of {snapshot.total} order requests · checked <time dateTime={snapshot.asOf}>{new Date(snapshot.asOf).toLocaleString()}</time>.</p>{snapshot.orders.length ? <div className={styles.orders}>{snapshot.orders.map((order) => <article key={order.orderId} className={styles.order}><header><h3>{order.productName?.trim() || 'Previously requested item'}</h3><strong className={styles.status}>{states[order.state]}</strong></header><p>Quantity {order.quantity} · Order total {money(order.totalCents)} USD</p><p>Requested <time dateTime={order.requestedAt}>{new Date(order.requestedAt).toLocaleString()}</time></p><p>Order <code>{order.orderId}</code></p>{order.receipt && <div className={styles.receipt}><strong>{order.receipt.kind === 'simulated_store_fulfillment' ? 'Store fulfillment receipt' : 'Order receipt'}</strong><p>Receipt <code>{order.receipt.id}</code></p><p>{money(order.receipt.totalCents)} USD · <time dateTime={order.receipt.completedAt}>{new Date(order.receipt.completedAt).toLocaleString()}</time></p></div>}</article>)}</div> : <p className={styles.note}>{cursor ? 'No older order requests remain on this page.' : 'No Ambassadors order requests are recorded yet.'}</p>}</>}{(cursors.length > 0 || snapshot?.nextCursor) && <nav className={styles.paging} aria-label="Order request history pages"><button type="button" disabled={loading || cursors.length === 0} onClick={() => setCursors(previous => previous.slice(0, -1))}>Newer requests</button><span>Page {cursors.length + 1}</span><button type="button" disabled={loading || !snapshot?.nextCursor} onClick={() => { if (snapshot?.nextCursor) setCursors(previous => [...previous, snapshot.nextCursor!]); }}>Older requests</button></nav>}
  </section>;
}
