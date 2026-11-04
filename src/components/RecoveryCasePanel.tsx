'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, createIdempotencyKey, errorMessage, getCustomerContext, getRecoveryCase, getRecoveryCases, proposeRecoveryOffer, reportRecoveryCase } from '../lib/api-client';
import { productVisuals } from '../fixtures/product-visuals';
import type { CustomerContextView, RecoveryCase, RecoveryCaseDetail } from '../contracts';
import styles from './RecoveryCasePanel.module.css';

const recoveryOrders = (context: CustomerContextView | null) => context?.purchaseHistory.filter((order) => order.source === 'ambassadors_checkout' || order.source === undefined) ?? [];

export function RecoveryCasePanel({ onAvailability }: { onAvailability?: (available: boolean) => void }) {
  const { authMode, persona, workspaceRole, selectedCustomerId } = useDemoSession();
  const identity = selectedCustomerId + ':' + persona;
  const current = useRef(identity); current.current = identity;
  const alive = useRef(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [context, setContext] = useState<CustomerContextView | null>(null);
  const orders = recoveryOrders(context);
  const [cases, setCases] = useState<RecoveryCase[]>([]);
  const [detail, setDetail] = useState<RecoveryCaseDetail | null>(null);
  const [orderId, setOrderId] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const availabilityCallback = useRef(onAvailability); availabilityCallback.current = onAvailability;
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!persona || !selectedCustomerId || document.hidden) return;
    const request = ++sequence.current;
    try {
      const result = await getRecoveryCases(selectedCustomerId);
      if (!alive.current || current.current !== identity || request !== sequence.current) return;
      if (result.data.cases.some((item) => item.customerId !== selectedCustomerId)) throw new ApiError('UNAUTHORIZED', 'The recovery cases do not match the selected customer.');
      setCases(result.data.cases); setAvailable(true); availabilityCallback.current?.(true); setError(null);
      const profile = await getCustomerContext(selectedCustomerId);
      if (!alive.current || current.current !== identity || request !== sequence.current) return;
      if (profile.data.customer.id !== selectedCustomerId) throw new ApiError('UNAUTHORIZED', 'The order history does not match the selected customer.');
      const eligible = recoveryOrders(profile.data);
      setContext(profile.data); setOrderId((value) => eligible.some((order) => order.orderId === value) ? value : eligible[0]?.orderId ?? '');
    } catch (reason) {
      if (!alive.current || current.current !== identity || request !== sequence.current) return;
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { setAvailable(false); availabilityCallback.current?.(false); }
      else { setAvailable(true); setError(errorMessage(reason)); }
    }
  }, [persona, selectedCustomerId, identity]);
  useEffect(() => {
    alive.current = true; setCases([]); setContext(null); setDetail(null); setOrderId(''); setEvidence(''); setError(null); setNotice(null); setAvailable(null);
    void refresh();
    return () => { alive.current = false; sequence.current++; };
  }, [refresh]);
  useEffect(() => {
    if (available !== null) return;
    const changed = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, [available, refresh]);
  async function perform(action: 'report' | 'inspect' | 'propose', id?: string) {
    if (busyRef.current || !persona) return;
    if (action !== 'inspect' && workspaceRole !== 'operator') return;
    if (action === 'report' && (!orders.some((order) => order.orderId === orderId) || evidence.trim().length < 10 || evidence.trim().length > 2000)) return;
    if (action === 'propose' && (!detail || !id)) return;
    const actor = identity;
    const scope = JSON.stringify([actor, action, action === 'report' ? orderId : detail?.recoveryCase.id, action === 'report' ? evidence.trim() : detail?.recoveryCase.version, id]);
    let idempotencyKey = keys.current.get(scope); if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('recovery-' + action); keys.current.set(scope, idempotencyKey); }
    busyRef.current = true; sequence.current++; setBusy(true); setError(null); setNotice(null);
    try {
      const result = action === 'report' ? await reportRecoveryCase({ orderId, delayEvidence: evidence.trim(), idempotencyKey }) : action === 'inspect' ? await getRecoveryCase(id!) : await proposeRecoveryOffer(detail!.recoveryCase.id, { productId: id!, expectedVersion: detail!.recoveryCase.version, idempotencyKey });
      if (!alive.current || current.current !== actor) return;
      if (result.data.recoveryCase.customerId !== selectedCustomerId) throw new ApiError('UNAUTHORIZED', 'The recovery result belongs to another customer.');
      setDetail(result.data); setCases((value) => [result.data.recoveryCase, ...value.filter((item) => item.id !== result.data.recoveryCase.id)]);
      if (action === 'report') setNotice('Shipment delay reported. Review matching items below.');
      if (action === 'propose') setNotice('Offer proposed for manager review. It is not available to the customer yet.');
    } catch (reason) { if (alive.current && current.current === actor) setError(errorMessage(reason)); }
    finally { busyRef.current = false; if (alive.current && current.current === actor) setBusy(false); }
  }
  if (available !== true) return null;
  const canPropose = workspaceRole === 'operator' && detail && (!detail.recoveryCase.offer || ['rejected', 'revoked'].includes(detail.recoveryCase.offer.status) || Date.parse(detail.recoveryCase.offer.expiresAt) <= Date.now() && detail.recoveryCase.offer.status !== 'redeemed');
  return <section className={styles.panel} id="shipment-recovery-cases" aria-label="Shipment recovery cases"><header className={styles.header}><div><div className="eyebrow">SUPPORT · REPORTED SHIPMENT DELAY</div><h2>Turn a delay into a considered next step.</h2><p>Report evidence against a completed order, then propose a matching item with a fixed 10% goodwill offer. A manager reviews it before the customer can buy.</p></div><button className="button button-secondary" disabled={busy} onClick={() => void refresh()}>Refresh cases</button></header>
    {workspaceRole === 'operator' ? orders.length ? <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void perform('report'); }}><label>Completed order<select value={orderId} disabled={busy} onChange={(event) => setOrderId(event.target.value)}>{orders.map((order) => <option key={order.orderId} value={order.orderId}>{order.productName} · ${(order.totalCents / 100).toFixed(2)} · {new Date(order.purchasedAt).toLocaleDateString()}</option>)}</select></label><label>Shipment delay evidence<textarea minLength={10} maxLength={2000} required disabled={busy} value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder="Record what the customer reported and the evidence checked." /></label><p>{authMode === 'supabase' ? 'A new delay report saves evidence against this order. Any matching-item goodwill offer is separate and requires manager approval. No customer message is sent.' : 'A new delay report records an order-update workflow. Check Recent workflow runs for its status. Any matching-item goodwill offer is separate and requires manager approval.'}</p><div><button className="button button-primary" type="submit" disabled={busy || !orders.some((order) => order.orderId === orderId) || evidence.trim().length < 10}>Report shipment delay</button></div></form> : <p>No eligible checkout orders are available. Complete an order in the customer storefront to report a shipment delay. Imported purchases are not yet supported for recovery offers.</p> : <p>Operators report delays and propose items. Managers review proposed offers in Approvals.</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}{notice && <p className={styles.notice} role="status">{notice}</p>}
    <div className={styles.caseList}>{cases.map((item) => <button type="button" key={item.id} disabled={busy} aria-pressed={detail?.recoveryCase.id === item.id} onClick={() => void perform('inspect', item.id)}>{item.order.productName} · {item.state}</button>)}</div>
    {detail && <><div className={styles.evidence}><strong>{detail.recoveryCase.order.productName} · original order {detail.recoveryCase.order.orderId}</strong><p>{detail.recoveryCase.delayEvidence}</p>{detail.recoveryCase.offer && <p>Current offer: {detail.recoveryCase.offer.status} · version {detail.recoveryCase.offer.version} · expires {new Date(detail.recoveryCase.offer.expiresAt).toLocaleString()}</p>}<a className="inline-link" href={'/workflows/recovery/' + encodeURIComponent(detail.recoveryCase.id)}>Open workflow detail →</a></div><div className={styles.matches}>{detail.matches.map((match) => { const visual = productVisuals[match.product.id]; return <article className={styles.match} key={match.product.id}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" />}<div><h3>{match.product.name}</h3><p>{match.reason}</p><p>Catalog ${(match.product.priceCents / 100).toFixed(2)}</p><strong>Proposed ${(match.suggestedPriceCents / 100).toFixed(2)}</strong><small>10% goodwill · one item · 24-hour offer</small>{workspaceRole === 'operator' && <button className="button button-primary" type="button" disabled={busy || !canPropose} onClick={() => void perform('propose', match.product.id)}>Propose for manager review</button>}</div></article>; })}</div>{!detail.matches.length && <p>No eligible matching items are available right now.</p>}</>}
  </section>;
}
