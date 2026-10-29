'use client';

import { useEffect, useRef, useState } from 'react';
import type { CustomerRecoveryOffer, PortalOrderResult } from '../contracts';
import { ApiError, createIdempotencyKey, errorMessage } from '../lib/api-client';
import { getPortalRecoveryOffers, purchasePortalRecoveryOffer, type PortalPendingPurchase } from '../lib/client/portal-api';
import type { PortalOrderRequestEntry, PortalPurchaseJournal } from '../lib/client/portal-order-journal';
import { productVisuals } from '../fixtures/product-visuals';
import styles from './PortalRecoveryOffers.module.css';

export function recoveryPurchaseScope(offer: CustomerRecoveryOffer): string { return JSON.stringify([offer.id, offer.version, offer.product.id, offer.priceCents, offer.expiresAt]); }
export function PortalRecoveryOffers({ customerId, onPurchased, journal, blocksProduct, retiredRequest }: { customerId: string; onPurchased: (result: PortalOrderResult) => void; journal?: PortalPurchaseJournal; blocksProduct?: (productId: string) => boolean; retiredRequest?: PortalOrderRequestEntry | null }) {
  const [offers, setOffers] = useState<CustomerRecoveryOffer[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [checked, setChecked] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const currentCustomer = useRef(customerId); currentCustomer.current = customerId;
  const alive = useRef(false);
  const sequence = useRef(0);
  const blocked = useRef(false);
  const disabled = useRef(false);
  const refreshRef = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  const pending = useRef(new Map<string, PortalPendingPurchase>());
  useEffect(() => {
    if (!retiredRequest || retiredRequest.customerId !== customerId) return;
    for (const [scope, attempt] of pending.current) {
      if (attempt.orderKey !== retiredRequest.orderKey) continue;
      const [, , productId] = JSON.parse(scope) as [string, number, string];
      if (productId !== retiredRequest.productId) continue;
      pending.current.delete(scope);
    }
    setChecked((value) => Object.fromEntries(Object.entries(value).filter(([, scope]) => !scope || JSON.parse(scope)[2] !== retiredRequest.productId)));
  }, [customerId, retiredRequest]);
  useEffect(() => {
    let active = true;
    let inFlight = false;
    alive.current = true; blocked.current = false; disabled.current = false;
    setOffers([]); setAvailable(null); setError(null); setReadError(null); setChecked({}); pending.current.clear();
    async function refresh(explicit = false) {
      if (explicit) blocked.current = false;
      if (!active || document.hidden || inFlight || busyRef.current || blocked.current || disabled.current) return;
      inFlight = true;
      const request = ++sequence.current;
      try {
        const result = await getPortalRecoveryOffers(customerId);
        if (active && currentCustomer.current === customerId && request === sequence.current) { setOffers(result.offers); setAvailable(true); setReadError(null); setNow(Date.now()); }
      } catch (reason) {
        if (!active || currentCustomer.current !== customerId || request !== sequence.current) return;
        if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { disabled.current = true; setAvailable(false); }
        else { setAvailable(true); setReadError(errorMessage(reason)); if (reason instanceof ApiError && reason.code === 'UNAUTHORIZED') blocked.current = true; }
      } finally { inFlight = false; }
    }
    refreshRef.current = refresh;
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden && !disabled.current) { setNow(Date.now()); void refresh(); } }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [customerId]);
  async function purchase(offer: CustomerRecoveryOffer) {
    const scope = recoveryPurchaseScope(offer);
    if (blocksProduct?.(offer.product.id)) { setError('Check the saved outcome of the earlier order for this product before starting another purchase.'); return; }
    if (busyRef.current || checked[offer.id] !== scope || !offer.canPurchase || offer.status !== 'approved' || Date.parse(offer.expiresAt) <= Date.now()) return;
    const actor = customerId;
    let attempt = pending.current.get(scope);
    if (!attempt) { attempt = { consentKey: createIdempotencyKey('recovery-consent'), orderKey: createIdempotencyKey('recovery-order') }; pending.current.set(scope, attempt); }
    busyRef.current = true; sequence.current++; setBusy(offer.id); setError(null);
    try {
      const result = await purchasePortalRecoveryOffer(actor, offer, true, attempt, journal);
      if (!alive.current || currentCustomer.current !== actor) return;
      onPurchased(result); setChecked((value) => ({ ...value, [offer.id]: undefined }));
    } catch (reason) {
      if (alive.current && currentCustomer.current === actor) { setError(errorMessage(reason)); if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') setChecked((value) => ({ ...value, [offer.id]: undefined })); }
    } finally { busyRef.current = false; if (alive.current && currentCustomer.current === actor) { setBusy(null); void refreshRef.current(); } }
  }
  if (available !== true || !offers.length && !error && !readError) return null;
  return <section className={styles.panel} aria-labelledby="recovery-offers-title"><header className={styles.header}><div><div className="shop-eyebrow">A CONSIDERED GOODWILL OFFER</div><h2 id="recovery-offers-title">Something to make the wait easier.</h2><p>A reviewed offer for a new purchase. Your original order stays in place.</p></div><button className={styles.refresh} type="button" disabled={Boolean(busy)} onClick={() => void refreshRef.current(true)}>Refresh offers</button></header>
    {readError && <p className={styles.error} role="alert">{readError}</p>}{error && <p className={styles.error} role="alert">{error}</p>}
    {offers.map((offer) => { const visual = productVisuals[offer.product.id]; const scope = recoveryPurchaseScope(offer); const orderBlocked = Boolean(blocksProduct?.(offer.product.id)); const canBuy = !orderBlocked && offer.canPurchase && offer.status === 'approved' && Date.parse(offer.expiresAt) > now; return <article className={styles.card} key={offer.id}><div className={styles.photo}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" />}</div><div className={styles.details}><h3>{offer.product.name}</h3><p>For the reported delay with {offer.originalProductName}.</p><div className={styles.price}><del>${(offer.catalogPriceCents / 100).toFixed(2)}</del><strong>${(offer.priceCents / 100).toFixed(2)}</strong><span>{offer.discountPercent}% goodwill · one item</span></div><p>Available until {new Date(offer.expiresAt).toLocaleString()} · online stock checked at checkout.</p>{offer.status === 'redeemed' ? <p className={styles.receipt}>Offer redeemed.{offer.redemption ? ' Order ' + offer.redemption.orderId + ' · receipt ' + offer.redemption.receiptId + ' · $' + (offer.redemption.totalCents / 100).toFixed(2) : ''}</p> : <><label className={styles.check}><input type="checkbox" checked={checked[offer.id] === scope} disabled={!canBuy || Boolean(busy)} onChange={(event) => setChecked((value) => ({ ...value, [offer.id]: event.target.checked ? scope : undefined }))} /><span>I approve a new one-item purchase of {offer.product.name} for ${(offer.priceCents / 100).toFixed(2)}.</span></label><button className={styles.buy} type="button" disabled={!canBuy || Boolean(busy) || checked[offer.id] !== scope} onClick={() => void purchase(offer)}>{busy === offer.id ? 'Placing your order…' : 'Confirm new order'}</button>{!canBuy && <p>{orderBlocked ? 'Check the saved outcome of the earlier order for this product before starting another purchase.' : offer.blockedReason ?? (Date.parse(offer.expiresAt) <= now ? 'This offer has expired.' : 'This offer cannot be purchased right now.')}</p>}</>}<p className={styles.note}>Your original order continues separately.</p></div></article>; })}
  </section>;
}
