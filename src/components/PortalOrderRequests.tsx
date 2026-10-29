'use client';

import type { Product } from '../contracts';
import type { PortalOrderRequestEntry } from '../lib/client/portal-order-journal';
import type { usePortalOrderRecovery } from '../lib/client/use-portal-order-recovery';
const states = { requested: 'Request recorded', running: 'In progress', needs_human: 'With our team', completed: 'Completed', failed: 'Failed' };
export function PortalOrderRequests({ recovery, onCheck, disabled, products = [] }: { products?: Product[]; recovery: ReturnType<typeof usePortalOrderRecovery>; onCheck: (entry: PortalOrderRequestEntry) => void; disabled: boolean }) {
  const productName = (id: string) => products.find((product) => product.id === id)?.name ?? 'Previously requested item';
  const known = recovery.outcomes.filter((outcome) => outcome.current);
  if (!recovery.storageError && !recovery.entries.length && !known.length) return null;
  return <section className="shop-previous-orders" aria-label="Saved order requests"><div className="shop-eyebrow">SAVED ORDER REQUESTS</div><h2>Check your earlier order.</h2><p>These checks only read saved outcomes. They never submit a purchase or create another approval.</p>{recovery.storageError && <p className="shop-error" role="alert">{recovery.storageError}</p>}
    {recovery.entries.map((entry) => <article className="shop-saved-request" key={entry.orderKey}><strong>{productName(entry.productId)}</strong><p>Its outcome is unconfirmed. The original request may still finish, so another purchase of this product is paused.</p>{recovery.outcomes.some((outcome) => outcome.orderKey === entry.orderKey && !outcome.current) && <p role="status">No recorded outcome is available yet. This does not mean the order failed.</p>}{recovery.readErrors[entry.orderKey] && <p className="shop-error" role="alert">{recovery.readErrors[entry.orderKey]}</p>}<button type="button" className="shop-text-button" disabled={disabled || recovery.busyKeys.includes(entry.orderKey)} onClick={() => onCheck(entry)}>{recovery.busyKeys.includes(entry.orderKey) ? 'Checking saved outcome…' : 'Check saved outcome'}</button></article>)}
    {known.map((outcome) => <article className="shop-saved-request" key={outcome.orderKey} aria-label="Recovered order outcome"><strong>{productName(outcome.productId)} · {states[outcome.current!.state]}</strong><p>Current saved order {outcome.current!.orderId} · ${(outcome.current!.totalCents / 100).toFixed(2)}</p>{outcome.current!.receipt && <p>Receipt {outcome.current!.receipt.id} · order confirmed.</p>}{outcome.recordedState !== outcome.current!.state && <p>Original recorded state: {states[outcome.recordedState!]}. This is historical; the current saved state is {states[outcome.current!.state]}.</p>}<small>Checked {new Date(outcome.checkedAt).toLocaleString()}</small></article>)}
  </section>;
}
