'use client';

import './shop.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowRight, Check, ShoppingBag, Shirt, X } from 'lucide-react';
import { PortalOrderHistory } from '@/components/PortalOrderHistory';
import { PurchaseHistoryRows } from '@/components/PurchaseHistoryRows';
import { PortalOrderRequests } from '@/components/PortalOrderRequests';
import { PortalRecoveryOffers } from '@/components/PortalRecoveryOffers';
import { PortalFulfillmentApprovals } from '@/components/PortalFulfillmentApprovals';
import { FeedbackProductActions, PortalRecommendationFeedback } from '@/components/RecommendationFeedback';
import { TelegramConnectionPanel } from '@/components/TelegramConnectionPanel';
import { PortalWorkflowStatus } from '@/components/PortalWorkflowStatus';
import { productVisuals } from '@/fixtures/product-visuals';
import { ApiError, createIdempotencyKey, errorMessage } from '@/lib/api-client';
import { getPortalCatalog, getPortalCustomer, getPortalCustomers, openPortalSession, purchasePortalProduct, updatePortalPreferences, type PortalPendingPurchase } from '@/lib/client/portal-api';
import { usePortalOrderRecovery } from '@/lib/client/use-portal-order-recovery';
import type { PortalOrderRequestEntry } from '@/lib/client/portal-order-journal';
import { usePortalAvailability } from '@/lib/client/use-portal-availability';
import { usePortalRecommendationFeedback } from '@/lib/client/use-portal-recommendation-feedback';
import type { CustomerContextView, PortalOrderResult, Product } from '@/contracts';

export default function CustomerStorefront() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const activeCustomer = useRef(id);
  activeCustomer.current = id;
  const [context, setContext] = useState<CustomerContextView | null>(null);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Product | null>(null);
  const selectedProduct = useRef<string | undefined>(selected?.id); selectedProduct.current = selected?.id;
  const [confirmed, setConfirmed] = useState(false);
  const [purchasing, setPurchasing] = useState(false);
  const [result, setResult] = useState<PortalOrderResult | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferenceFeedback, setPreferenceFeedback] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const pending = useRef(new Map<string, PortalPendingPurchase>());
  const [orderRefresh, setOrderRefresh] = useState(0);
  const [retiredRequest, setRetiredRequest] = useState<PortalOrderRequestEntry | null>(null);
  const receiptPanel = useRef<HTMLElement | null>(null);
  const feedbackBlocked = loading || purchasing || Boolean(selected) || savingPreferences;
  const availability = usePortalAvailability(id, !loading && context?.customer.id === id);
  const feedback = usePortalRecommendationFeedback(id, !loading && context?.customer.id === id, feedbackBlocked, setContext, setCatalog);
  const orderRecovery = usePortalOrderRecovery(id, !loading && context?.customer.id === id);

  useEffect(() => {
    let active = true;
    setLoading(true); setError(null); setResult(null); setSelected(null); setPurchasing(false); setSavingPreferences(false); pending.current.clear();
    openPortalSession(id).then(async (session) => {
      if (session.customerId !== id) throw new Error('The selected customer session could not be opened.');
      const [profile, products, customers] = await Promise.all([getPortalCustomer(id), getPortalCatalog(), getPortalCustomers()]);
      if (!active) return;
      if (profile.customer.id !== id) throw new Error('The store session changed. Reload this customer view.');
      setContext(profile); setCatalog(products); setPeople(customers);
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id]);
  useEffect(() => { if (selected && dialog.current && !dialog.current.open) dialog.current.showModal(); }, [selected]);
  useEffect(() => { if (result) receiptPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [result]);

  async function checkSavedOrder(entry: PortalOrderRequestEntry, close = false) {
    const outcome = await (close ? orderRecovery.close(entry) : orderRecovery.check(entry));
    if (!(outcome?.current || outcome?.closure) || activeCustomer.current !== entry.customerId) return;
    if (pending.current.get(entry.productId)?.orderKey === entry.orderKey) pending.current.delete(entry.productId);
    setRetiredRequest(entry);
    if (selectedProduct.current === entry.productId) { setSelected(null); setConfirmed(false); }
    if (outcome.current) setResult((current) => current?.order.run.customerId === entry.customerId && current.order.orderId === outcome.current!.orderId ? null : current);
    setOrderRefresh((value) => value + 1);
    await Promise.all([feedback.refresh(), availability.refresh()]);
  }
  async function purchase(event: FormEvent) {
    event.preventDefault();
    if (!selected || !confirmed || purchasing) return;
    if (context?.customer.id !== id) { setError('The customer view changed. Reload before confirming an order.'); return; }
    if (orderRecovery.blocksProduct(selected.id)) {
      const saved = orderRecovery.entries.find((entry) => entry.productId === selected.id);
      if (saved) { setSelected(null); await checkSavedOrder(saved); }
      else setError(orderRecovery.storageError ?? 'Saved order requests are still loading.');
      return;
    }
    setPurchasing(true); setError(null);
    let attempt = pending.current.get(selected.id);
    if (!attempt) { attempt = { consentKey: createIdempotencyKey('shop-consent'), orderKey: createIdempotencyKey('shop-order') }; pending.current.set(selected.id, attempt); }
    try {
      const response = await purchasePortalProduct(id, selected, confirmed, attempt, orderRecovery.journal);
      if (activeCustomer.current !== id) return;
      setResult(response); pending.current.delete(selected.id); setSelected(null); setConfirmed(false);
      await Promise.all([feedback.refresh(), availability.refresh()]);
    } catch (reason) { if (activeCustomer.current === id) { setError(errorMessage(reason)); if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') setConfirmed(false); } }
    finally { if (activeCustomer.current === id) setPurchasing(false); }
  }
  async function savePreference(messagePreference: 'proactive' | 'transactional' | 'none') {
    if (context?.customer.id !== id) { setPreferenceFeedback('Reload this customer view before changing preferences.'); return; }
    setSavingPreferences(true); setPreferenceFeedback(null);
    try {
      const profile = await updatePortalPreferences({ customerId: id, messagePreference, idempotencyKey: createIdempotencyKey('shop-preference') });
      if (activeCustomer.current === id) { setContext((current) => current?.customer.id === id ? { ...current, messagePreference: profile.messagePreference } : current); setPreferenceFeedback('Your preference is saved.'); void feedback.refresh(); }
    } catch (reason) { if (activeCustomer.current === id) setPreferenceFeedback(errorMessage(reason)); }
    finally { if (activeCustomer.current === id) setSavingPreferences(false); }
  }
  const recommendations = context?.recommendations ?? [];
  const emptyEdit = !showAll && !loading && !error && context?.customer.id === id && Array.isArray(context.recommendations) && feedback.ready && !feedback.refreshing && !feedback.readError && feedback.workspace?.customerId === id && feedback.workspace.revision === context.feedbackRevision && recommendations.length === 0;
  const products = showAll ? catalog.map((product) => ({ product, reason: '' })) : recommendations.slice(0, 9);
  const customer = context?.customer;
  const savedSelection = selected ? orderRecovery.entries.find((entry) => entry.productId === selected.id) : undefined;
  const recoveredOrderId = orderRecovery.outcomes.filter((outcome) => outcome.current).at(-1)?.current?.orderId;
  const workflowOrderId = context?.customer.id === id ? result?.order.orderId ?? recoveredOrderId ?? context.purchaseHistory.find((purchase) => purchase.source !== 'merchant_reported')?.orderId : undefined;
  const workflowSnapshots = result?.order.orderId === workflowOrderId ? result?.workflowJobs : undefined;

  return <div className="customer-storefront">
    <header className="shop-header"><a className="shop-brand" href={'/shop/' + id}>NORTHLINE<span>APPAREL</span></a><nav aria-label="Store"><a href="#your-edit" onClick={() => setShowAll(false)}>Your edit</a><a href="#your-edit" onClick={() => setShowAll(true)}>All pieces</a></nav><label className="shop-customer-switch">Shopping as<select value={id} disabled={loading || purchasing || savingPreferences || feedback.busy || Boolean(feedback.pending)} onChange={(event) => router.push('/shop/' + encodeURIComponent(event.target.value))}>{!people.length && <option value={id}>{customer?.name ?? 'Loading…'}</option>}{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label></header>
    <main className="shop-main"><section className="shop-intro"><div><div className="shop-eyebrow">YOUR PERSONAL EDIT</div><h1>Good pieces.<br />Very {customer?.name.split(' ')[0] ?? 'you'}.</h1><p>A thoughtful edit shaped around your style, your colors, and what you need next.</p>{customer && <div className="shop-preferences">{customer.preferredStyles.slice(0, 3).map((style) => <span key={style}>{style}</span>)}<span>Size {customer.size}</span></div>}<a className="shop-link" href="#your-edit">Explore your edit <ArrowRight size={16} /></a></div><div className="shop-hero-image">{recommendations[0] && productVisuals[recommendations[0].product.id]?.imageUrl ? <img src={productVisuals[recommendations[0].product.id].imageUrl} alt={productVisuals[recommendations[0].product.id].imageAlt} /> : <Shirt size={120} strokeWidth={.7} />}</div></section>
      {error && !selected && <div className="shop-error" role="alert">{error}</div>}{loading && <p className="shop-loading" role="status">Preparing your edit…</p>}
      {result && <section className="shop-order-result" ref={receiptPanel} role="status"><div className="shop-order-icon"><Check size={23} /></div><div><div className="shop-eyebrow">{result.order.receipt ? 'ORDER RECEIPT' : 'WE’RE ON IT'}</div><h2>{result.order.receipt ? 'Your simulated order is confirmed.' : 'Your request is with our team.'}</h2><p>{result.order.receipt ? 'Receipt ' + result.order.receipt.id + ' · $' + (result.order.receipt.totalCents / 100).toFixed(2) : result.order.humanCase?.summary ?? 'The order has not completed yet.'}</p>{result.order.orderId && <small>Order {result.order.orderId}</small>}{!result.workflowJobs?.length && result.confirmation && <p className="shop-message-status">{result.confirmation.status === 'accepted' ? 'Telegram accepted your order update.' : result.confirmation.status === 'skipped' ? result.confirmation.reason ?? 'Order messages follow your contact preference.' : 'Your order is complete. The order update could not be sent.'}</p>}{!result.workflowJobs?.length && result.outreach && <p className="shop-message-status">{result.outreach.status === 'accepted' ? 'Telegram accepted your Ambassador’s follow-up.' : result.outreach.status === 'skipped' ? result.outreach.reason ?? 'Your messaging preference was respected.' : 'Your order is complete. The follow-up message could not be sent.'}</p>}</div></section>}
      {workflowOrderId && <PortalWorkflowStatus key={id + '-' + workflowOrderId} customerId={id} orderId={workflowOrderId} initialJobs={workflowSnapshots} />}
      {!loading && context?.customer.id === id && <PortalFulfillmentApprovals key={'fulfillment-' + id + '-' + orderRefresh} customerId={id} />}
      {!selected && <PortalOrderRequests products={catalog} recovery={orderRecovery} disabled={loading || purchasing} onCheck={(entry) => void checkSavedOrder(entry)} onClose={(entry) => void checkSavedOrder(entry, true)} />}
      <section id="your-edit" className="shop-collection"><div className="shop-section-heading"><div><div className="shop-eyebrow">CURATED FOR YOU</div><h2>{showAll ? 'The collection' : 'Your next favorites'}</h2></div><button type="button" className="shop-text-button" onClick={() => setShowAll((value) => !value)}>{showAll ? 'Back to your edit' : 'Explore all pieces'} <ArrowRight size={14} /></button></div>{!loading && context?.customer.id === id && <PortalRecommendationFeedback feedback={feedback} blocked={feedbackBlocked} products={catalog} />}<div className="shop-availability-status"><p>Availability is checked again at checkout. Stock is not reserved.{availability.snapshot && <small> Checked {new Date(availability.snapshot.checkedAt).toLocaleTimeString()}.</small>}</p><button type="button" className="shop-text-button" disabled={availability.loading || loading} onClick={() => void availability.refresh()}>{availability.loading ? 'Checking availability…' : 'Refresh availability'}</button></div>{availability.error && <p className="shop-error" role="alert">Availability could not be checked. {availability.error} Your purchase history and any existing order request remain available.</p>}<div className="shop-products">{emptyEdit && <div className="shop-empty-edit" role="status"><h3>No pieces currently fit your edit.</h3><p>Your saved choices, current preferences, and available pieces shape this edit. Review your saved choices above and use Clear to undo a choice, or Explore all pieces to browse the collection.</p></div>}{products.map(({ product, reason }) => { const visual = productVisuals[product.id]; const overBudget = customer && product.priceCents > customer.budgetCents; const stock = availability.snapshot?.products.find((entry) => entry.productId === product.id); const canBuy = Boolean(stock && (stock.onlineAvailable || stock.storeAvailable)); const recover = orderRecovery.entries.find((entry) => entry.productId === product.id); return <article className="shop-product" key={product.id}><div className="shop-product-photo">{visual?.imageUrl ? <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" /> : <Shirt size={75} strokeWidth={.7} />}<span>{product.category}</span></div><div className="shop-product-title"><h3>{product.name}</h3><strong>${(product.priceCents / 100).toFixed(2)}</strong></div><p>{reason || product.color}</p><p className={'shop-availability' + (!stock ? ' unknown' : !canBuy ? ' unavailable' : '')}>{!stock ? 'Availability unavailable' : stock.onlineAvailable ? 'Online available' : stock.storeAvailable ? 'Store stock available' : 'Out of stock'}{stock?.storeAvailable && <small>Available at San Francisco store. Store fulfillment may need team review.</small>}</p>{feedback.available !== false && <FeedbackProductActions productId={product.id} productName={product.name} value={feedback.workspace?.feedback.find((item) => item.productId === product.id)?.value} disabled={feedback.disabled} onVote={(productId, value) => void feedback.vote(productId, value)} />}<button type="button" className="shop-buy" disabled={loading || purchasing || feedback.busy || !recover && (orderRecovery.blocksProduct(product.id) || Boolean(overBudget) || !canBuy)} onClick={() => { if (recover) { void checkSavedOrder(recover); return; } setSelected(product); setConfirmed(false); setError(null); }}><ShoppingBag size={14} />{recover ? 'Check previous order' : orderRecovery.blocksProduct(product.id) ? 'Checkout unavailable' : overBudget ? 'Above your current budget' : !stock ? 'Availability unavailable' : !canBuy ? 'Out of stock' : 'Buy this piece'}</button></article>; })}</div></section>
      {!loading && context?.customer.id === id && <PortalRecoveryOffers key={'recovery-' + id} retiredRequest={retiredRequest} customerId={id} journal={orderRecovery.journal} blocksProduct={orderRecovery.blocksProduct} onPurchased={(response) => { if (activeCustomer.current !== id) return; setResult(response); void feedback.refresh(); void availability.refresh(); }} />}
      {!loading && context?.customer.id === id && <PortalOrderHistory customerId={id} />}
      {!loading && context?.customer.id === id && <section className="shop-purchase-history" aria-label="Your purchase history"><div className="shop-eyebrow">YOUR PURCHASES</div><h2>Your purchase history</h2>{context.purchaseHistory.length ? <PurchaseHistoryRows purchases={context.purchaseHistory} limit={20} /> : <p>No purchases recorded yet.</p>}</section>}
      {!loading && context?.customer.id === id && <TelegramConnectionPanel key={id} customerId={id} />}
      <section className="shop-contact-preferences"><div><div className="shop-eyebrow">YOUR RELATIONSHIP, YOUR PACE</div><h2>Stay in the loop, your way.</h2><p>Choose how your Ambassador keeps in touch.</p></div><div className="shop-contact-control"><label htmlFor="shop-message-preference">Message preferences<select id="shop-message-preference" value={context?.messagePreference ?? 'none'} disabled={loading || savingPreferences} onChange={(event) => void savePreference(event.target.value as 'proactive' | 'transactional' | 'none')}><option value="proactive">Recommendations and updates</option><option value="transactional">Order updates only</option><option value="none">No messages</option></select></label>{preferenceFeedback && <p className="shop-contact-feedback" role="status">{preferenceFeedback}</p>}</div></section>
    </main><footer className="shop-footer"><span>NORTHLINE APPAREL</span><span>Personal relationships, powered by Ambassadors.</span></footer>
    {selected && <dialog ref={dialog} className="shop-confirmation" aria-labelledby="shop-confirm-title" onClose={() => setSelected(null)}><button type="button" className="shop-close" disabled={purchasing} onClick={() => setSelected(null)} aria-label="Close confirmation"><X size={18} /></button><div className="shop-eyebrow">YOUR CONFIRMATION</div><h2 id="shop-confirm-title">Make it yours.</h2><p>{selected.name} · ${(selected.priceCents / 100).toFixed(2)} · one piece.</p><p className="shop-confirm-note">Your approval applies only to this item and the total shown. Stock is checked when the order is submitted.</p>{savedSelection && <p className="shop-confirm-note">This reads the saved outcome of your previous order. It does not submit an order or create another approval.</p>}{savedSelection ? <div>{error && <div className="shop-error" role="alert">{error}</div>}<button type="button" className="shop-confirm-buy" disabled={purchasing || orderRecovery.busyKeys.includes(savedSelection.orderKey)} onClick={() => { setSelected(null); void checkSavedOrder(savedSelection); }}>Check saved outcome</button><button type="button" className="shop-text-button" disabled={purchasing || orderRecovery.busyKeys.includes(savedSelection.orderKey)} onClick={() => { setSelected(null); void checkSavedOrder(savedSelection, true); }}>Close unrecorded request</button><p>Known orders are not cancelled. Closing an unrecorded request does not place a new order.</p></div> : <form onSubmit={purchase}><label className="shop-consent"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>I approve this one-item order for up to ${(selected.priceCents / 100).toFixed(2)}.</span></label>{error && <div className="shop-error" role="alert">{error}</div>}<button type="submit" className="shop-confirm-buy" disabled={!confirmed || purchasing}>{purchasing ? 'Checking your order…' : pending.current.get(selected.id)?.orderSubmitted ? 'Check previous order' : 'Confirm order'} <ArrowRight size={16} /></button></form>}</dialog>}
  </div>;
}
