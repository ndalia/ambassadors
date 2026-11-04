'use client';

import './shop.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowRight, Check, ShoppingBag, Shirt, Sparkles, X } from 'lucide-react';
import { PortalSessionGate, usePortalAccount } from '@/components/PortalSessionGate';
import { PortalOrderHistory } from '@/components/PortalOrderHistory';
import { PurchaseHistoryRows } from '@/components/PurchaseHistoryRows';
import { PortalOrderRequests } from '@/components/PortalOrderRequests';
import { PortalRecoveryOffers } from '@/components/PortalRecoveryOffers';
import { PortalFulfillmentApprovals } from '@/components/PortalFulfillmentApprovals';
import { FeedbackProductActions, PortalRecommendationFeedback } from '@/components/RecommendationFeedback';
import { TelegramConnectionPanel } from '@/components/TelegramConnectionPanel';
import { PortalWorkflowStatus } from '@/components/PortalWorkflowStatus';
import { CustomerSmsTaskSurface } from '@/components/CustomerSmsTaskSurface';
import { CustomerSmsConsentPanel } from '@/components/CustomerSmsConsentPanel';
import { productVisuals } from '@/fixtures/product-visuals';
import { ApiError, createIdempotencyKey, demoPersonas, errorMessage } from '@/lib/api-client';
import { getPortalCatalog, getPortalSkincareContext, getPortalCustomer, openPortalSession, purchasePortalProduct, updatePortalPreferences, type PortalPendingPurchase } from '@/lib/client/portal-api';
import { usePortalOrderRecovery } from '@/lib/client/use-portal-order-recovery';
import type { PortalOrderRequestEntry } from '@/lib/client/portal-order-journal';
import { usePortalAvailability } from '@/lib/client/use-portal-availability';
import { usePortalRecommendationFeedback } from '@/lib/client/use-portal-recommendation-feedback';
import type { CustomerContextView, PortalOrderResult, Product, SkincareContext } from '@/contracts';

export default function CustomerStorefront() {
  const { id } = useParams<{ id: string }>();
  return <PortalSessionGate customerId={id}><CustomerStorefrontContent /></PortalSessionGate>;
}
function localPortalCustomerChoices(current: { id: string; name: string }) {
  const choices: { id: string; name: string }[] = demoPersonas.filter((persona) => persona.role === 'Customer').map((persona) => ({ id: persona.id, name: persona.label }));
  if (!choices.some((choice) => choice.id === current.id)) choices.push(current);
  return choices;
}
function CustomerStorefrontContent() {
  const account = usePortalAccount();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const activeCustomer = useRef(id);
  activeCustomer.current = id;
  const [context, setContext] = useState<CustomerContextView | null>(null);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [dropContext, setDropContext] = useState<SkincareContext | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);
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
  const [telegramAvailability, setTelegramAvailability] = useState<{ customerId: string; available: boolean } | null>(null);
  const channelReady = account.mode !== 'supabase' || telegramAvailability?.customerId === id && telegramAvailability.available;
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
    setLoading(true); setDropContext(null); setDropError(null); setError(null); setResult(null); setSelected(null); setPurchasing(false); setSavingPreferences(false); pending.current.clear();
    openPortalSession(id).then(async (session) => {
      if (session.customerId !== id) throw new Error('The selected customer session could not be opened.');
      const [profile, products] = await Promise.all([getPortalCustomer(id), getPortalCatalog()]);
      if (!active) return;
      if (profile.customer.id !== id) throw new Error('The store session changed. Reload this customer view.');
      setContext(profile); setCatalog(products); setPeople(account.mode === 'local-demo' ? localPortalCustomerChoices(profile.customer) : []);
    }).catch((reason) => { if (active) setError(errorMessage(reason)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [account.mode, id]);
  const beauty = context?.customer.id === id ? context.customer.beauty : undefined;
  useEffect(() => {
    if (loading || !beauty) return;
    let active = true, inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const snapshot = await getPortalSkincareContext(id);
        if (active) { setDropContext(snapshot); setDropError(null); }
      } catch (reason) { if (active) setDropError(errorMessage(reason)); }
      finally { inFlight = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [id, loading, Boolean(beauty)]);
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
  const messageAccepted = !result?.workflowJobs?.length && [result?.confirmation?.status, result?.outreach?.status].includes('accepted');
  const messageUnconfirmed = !result?.workflowJobs?.length && [result?.confirmation?.status, result?.outreach?.status].includes('failed');

  return <div className={"customer-storefront" + (beauty ? " dew-storefront" : "")}><CustomerSmsTaskSurface customerId={id} />
    <header className="shop-header"><a className="shop-brand" href={'/shop/' + id}>{loading ? 'YOUR AMBASSADOR' : beauty ? 'DEW EDIT' : 'NORTHLINE'}<span>{loading ? 'PREPARING YOUR EDIT' : beauty ? 'YOUR DAILY RITUAL' : 'APPAREL'}</span></a><nav aria-label="Store"><a href="#your-edit" onClick={() => setShowAll(false)}>Your edit</a><a href="#your-edit" onClick={() => setShowAll(true)}>{loading ? 'Collection' : beauty ? 'The collection' : 'All pieces'}</a></nav>{account.mode === 'supabase' ? <div className="shop-customer-switch"><span>Shopping as {customer?.name ?? 'your account'}</span><button type="button" className="shop-text-button" disabled={account.busy || purchasing} onClick={() => void account.signOut?.()}>Sign out</button></div> : <label className="shop-customer-switch">Shopping as<select value={id} disabled={loading || purchasing || savingPreferences || feedback.busy || Boolean(feedback.pending)} onChange={(event) => router.push('/shop/' + encodeURIComponent(event.target.value))}>{!people.length && <option value={id}>{customer?.name ?? 'Loading…'}</option>}{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}</header>
    <main className="shop-main"><section className="shop-intro"><div><div className="shop-eyebrow">YOUR PERSONAL EDIT</div><h1>{loading ? 'Your personal edit.' : beauty ? 'Your routine.' : 'Good pieces.'}<br />Very {customer?.name.split(' ')[0] ?? 'you'}.</h1><p>{loading ? 'Preparing a thoughtful selection around the context you’ve shared.' : beauty ? 'A considered edit for your daily ritual. Shaped by what you love, what you choose, and what comes next.' : 'A thoughtful edit shaped around your style, your colors, and what you need next.'}</p>{customer && <div className="shop-preferences">{(beauty?.routineInterests ?? customer.preferredStyles).slice(0, 3).map((preference) => <span key={preference}>{preference}</span>)}{beauty ? beauty.productPreferences.slice(0, 2).map(preference => <span key={preference}>{preference}</span>) : <span>Size {customer.size}</span>}</div>}<a className="shop-link" href="#your-edit">Explore your edit <ArrowRight size={16} /></a></div><div className="shop-hero-image">{loading ? <Sparkles size={100} strokeWidth={.7} /> : beauty ? <img src="/ui/dew-edit/hero.png" alt="Dew Edit skincare collection in natural light" /> : recommendations[0] && productVisuals[recommendations[0].product.id]?.imageUrl ? <img src={productVisuals[recommendations[0].product.id].imageUrl} alt={productVisuals[recommendations[0].product.id].imageAlt} /> : <Shirt size={120} strokeWidth={.7} />}</div></section>
      {error && !selected && <div className="shop-error" role="alert">{error}</div>}{loading && <p className="shop-loading" role="status">Preparing your edit…</p>}{beauty && <section className="shop-drop-benefit" aria-label="Your drop access"><div className="shop-eyebrow">THE DEW DROP</div><h2>{!dropContext?.access || dropError ? 'Checking your drop access' : dropContext.access.reason === 'VIP_EARLY_ACCESS' ? 'A little earlier. Just for you.' : dropContext.access.reason === 'PUBLIC_RELEASE' ? 'The drop is open.' : 'Your next favorite is on its way.'}</h2><p>{dropContext?.access && !dropError ? dropContext.access.reason === 'VIP_EARLY_ACCESS' ? 'Your saved VIP benefit unlocks early access. Your order still needs your approval.' : dropContext.access.reason === 'PUBLIC_RELEASE' ? 'Explore the new drop alongside your personal edit.' : 'Public release ' + new Date(dropContext.access.publicReleaseAt).toLocaleString() + '. Your personal edit is ready below.' : 'Early-access products stay unavailable until your eligibility is verified.'}</p>{dropError && <p role="alert">{dropError}</p>}{dropContext?.access && <small>Access checked {new Date(dropContext.access.checkedAt).toLocaleTimeString()}.</small>}</section>}
      {result && <section className="shop-order-result" ref={receiptPanel} role="status"><div className="shop-order-icon"><Check size={23} /></div><div><div className="shop-eyebrow">{result.order.receipt ? 'ORDER RECEIPT' : 'WE’RE ON IT'}</div><h2>{result.order.receipt ? beauty ? 'Your order is confirmed.' : 'Your simulated order is confirmed.' : 'Your request is with our team.'}</h2>{beauty && result.order.receipt && <p>Simulated purchase · no payment was taken.</p>}<p>{result.order.receipt ? 'Receipt ' + result.order.receipt.id + ' · $' + (result.order.receipt.totalCents / 100).toFixed(2) : result.order.humanCase?.summary ?? 'The order has not completed yet.'}</p>{result.order.orderId && <small>Order {result.order.orderId}</small>}{!result.workflowJobs?.length && result.confirmation?.status === 'accepted' && <p className="shop-message-status">Telegram accepted your order update.</p>}{!result.workflowJobs?.length && result.outreach?.status === 'accepted' && <p className="shop-message-status">Telegram accepted your Ambassador’s follow-up.</p>}{messageUnconfirmed && <p className="shop-message-status">We couldn’t confirm the Telegram update.</p>}{messageAccepted && <p className="shop-message-status">Delivery and reading are not confirmed.</p>}</div></section>}
      {channelReady && workflowOrderId && <PortalWorkflowStatus key={id + '-' + workflowOrderId} customerId={id} orderId={workflowOrderId} initialJobs={workflowSnapshots} safe={account.mode === 'supabase'} />}
      {!loading && context?.customer.id === id && <PortalFulfillmentApprovals key={'fulfillment-' + id + '-' + orderRefresh} customerId={id} />}
      {!selected && <PortalOrderRequests products={catalog} recovery={orderRecovery} disabled={loading || purchasing} onCheck={(entry) => void checkSavedOrder(entry)} onClose={(entry) => void checkSavedOrder(entry, true)} />}
      <section id="your-edit" className="shop-collection"><div className="shop-section-heading"><div><div className="shop-eyebrow">CURATED FOR YOU</div><h2>{showAll ? 'The collection' : 'Your next favorites'}</h2></div><button type="button" className="shop-text-button" onClick={() => setShowAll((value) => !value)}>{showAll ? 'Back to your edit' : beauty || !context || context.customer.id !== id ? 'Explore the collection' : 'Explore all pieces'} <ArrowRight size={14} /></button></div>{!loading && context?.customer.id === id && <PortalRecommendationFeedback feedback={feedback} blocked={feedbackBlocked} products={catalog} />}<div className="shop-availability-status"><p>Availability is checked again at checkout. Stock is not reserved.{availability.snapshot && <small> Checked {new Date(availability.snapshot.checkedAt).toLocaleTimeString()}.</small>}</p><button type="button" className="shop-text-button" disabled={availability.loading || loading} onClick={() => void availability.refresh()}>{availability.loading ? 'Checking availability…' : 'Refresh availability'}</button></div>{availability.error && <p className="shop-error" role="alert">Availability could not be checked. {availability.error} Your purchase history and any existing order request remain available.</p>}<div className="shop-products">{emptyEdit && <div className="shop-empty-edit" role="status"><h3>{beauty ? 'No products currently fit your edit.' : 'No pieces currently fit your edit.'}</h3><p>{beauty ? 'Your saved choices, current preferences, and available products shape this edit. Review your saved choices above and use Clear to undo a choice, or explore the collection.' : 'Your saved choices, current preferences, and available pieces shape this edit. Review your saved choices above and use Clear to undo a choice, or Explore all pieces to browse the collection.'}</p></div>}{products.map(({ product, reason }) => { const visual = productVisuals[product.id]; const overBudget = customer && product.priceCents > customer.budgetCents; const stock = availability.snapshot?.products.find((entry) => entry.productId === product.id); const dropAccess = !product.beauty?.launch || dropContext?.customerId === id && dropContext.access?.productId === product.id && dropContext.access.eligible && !dropError; const canBuy = Boolean(stock && (stock.onlineAvailable || stock.storeAvailable)); const recover = orderRecovery.entries.find((entry) => entry.productId === product.id); return <article className="shop-product" key={product.id}><div className="shop-product-photo">{visual?.imageUrl ? <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" /> : product.beauty ? <Sparkles size={60} strokeWidth={.7} /> : <Shirt size={75} strokeWidth={.7} />}<span>{product.category}</span></div><div className="shop-product-title"><h3>{product.name}</h3><strong>${(product.priceCents / 100).toFixed(2)}</strong></div><p>{reason || product.beauty?.benefits.join(' · ') || product.color}</p>{product.beauty?.launch && <p className="shop-drop-status">{dropAccess ? dropContext?.access?.reason === 'VIP_EARLY_ACCESS' ? 'VIP early access' : 'The new drop' : 'Public release ' + new Date(product.beauty.launch.publicReleaseAt).toLocaleString()}</p>}<p className={'shop-availability' + (!stock ? ' unknown' : !canBuy ? ' unavailable' : '')}>{!stock ? 'Availability unavailable' : stock.onlineAvailable ? 'Online available' : stock.storeAvailable ? 'Store stock available' : 'Out of stock'}{stock?.storeAvailable && !stock.onlineAvailable && <small>{beauty ? 'Available from our reserve location. Fulfillment may need team review.' : 'Available at San Francisco store. Store fulfillment may need team review.'}</small>}</p>{feedback.available !== false && <FeedbackProductActions productId={product.id} productName={product.name} value={feedback.workspace?.feedback.find((item) => item.productId === product.id)?.value} disabled={feedback.disabled} onVote={(productId, value) => void feedback.vote(productId, value)} />}<button type="button" className="shop-buy" disabled={loading || purchasing || feedback.busy || !recover && (orderRecovery.blocksProduct(product.id) || Boolean(overBudget) || !canBuy || !dropAccess)} onClick={() => { if (recover) { void checkSavedOrder(recover); return; } setSelected(product); setConfirmed(false); setError(null); }}><ShoppingBag size={14} />{recover ? 'Check previous order' : orderRecovery.blocksProduct(product.id) ? 'Checkout unavailable' : overBudget ? 'Above your current budget' : !stock ? 'Availability unavailable' : !canBuy ? 'Out of stock' : !dropAccess ? 'Early access unavailable' : beauty ? 'Choose this product' : 'Buy this piece'}</button></article>; })}</div></section>
      {!loading && context?.customer.id === id && <PortalRecoveryOffers key={'recovery-' + id} retiredRequest={retiredRequest} customerId={id} journal={orderRecovery.journal} blocksProduct={orderRecovery.blocksProduct} onPurchased={(response) => { if (activeCustomer.current !== id) return; setResult(response); void feedback.refresh(); void availability.refresh(); }} />}
      {!loading && context?.customer.id === id && <PortalOrderHistory customerId={id} />}
      {!loading && context?.customer.id === id && <section className="shop-purchase-history" aria-label="Your purchase history"><div className="shop-eyebrow">YOUR PURCHASES</div><h2>Your purchase history</h2>{context.purchaseHistory.length ? <PurchaseHistoryRows purchases={context.purchaseHistory} limit={20} /> : <p>No purchases recorded yet.</p>}</section>}
      <CustomerSmsConsentPanel customerId={id} />
      {!loading && context?.customer.id === id && <TelegramConnectionPanel key={id} customerId={id} onAvailability={available => setTelegramAvailability({ customerId: id, available })} />}
      {channelReady && <section className="shop-contact-preferences"><div><div className="shop-eyebrow">YOUR RELATIONSHIP, YOUR PACE</div><h2>Stay in the loop, your way.</h2><p>Choose how your Ambassador keeps in touch.</p></div><div className="shop-contact-control"><label htmlFor="shop-message-preference">Message preferences<select id="shop-message-preference" value={context?.messagePreference ?? 'none'} disabled={loading || savingPreferences} onChange={(event) => void savePreference(event.target.value as 'proactive' | 'transactional' | 'none')}><option value="proactive">Recommendations and updates</option><option value="transactional">Order updates only</option><option value="none">No messages</option></select></label>{preferenceFeedback && <p className="shop-contact-feedback" role="status">{preferenceFeedback}</p>}</div></section>}
    </main><footer className="shop-footer"><span>{loading ? 'AMBASSADORS' : beauty ? 'DEW EDIT' : 'NORTHLINE APPAREL'}</span><span>Personal relationships, powered by Ambassadors.</span>{beauty && <small>Sample store · simulated orders</small>}</footer>
    {selected && <dialog ref={dialog} className="shop-confirmation" aria-labelledby="shop-confirm-title" onClose={() => setSelected(null)}><button type="button" className="shop-close" disabled={purchasing} onClick={() => setSelected(null)} aria-label="Close confirmation"><X size={18} /></button><div className="shop-eyebrow">YOUR CONFIRMATION</div><h2 id="shop-confirm-title">Make it yours.</h2><p>{selected.name} · ${(selected.priceCents / 100).toFixed(2)} · {beauty ? 'one product' : 'one piece'}.</p><p className="shop-confirm-note">Your approval applies only to this item and the total shown. Stock is checked when the order is submitted.</p>{savedSelection && <p className="shop-confirm-note">This reads the saved outcome of your previous order. It does not submit an order or create another approval.</p>}{savedSelection ? <div>{error && <div className="shop-error" role="alert">{error}</div>}<button type="button" className="shop-confirm-buy" disabled={purchasing || orderRecovery.busyKeys.includes(savedSelection.orderKey)} onClick={() => { setSelected(null); void checkSavedOrder(savedSelection); }}>Check saved outcome</button><button type="button" className="shop-text-button" disabled={purchasing || orderRecovery.busyKeys.includes(savedSelection.orderKey)} onClick={() => { setSelected(null); void checkSavedOrder(savedSelection, true); }}>Close unrecorded request</button><p>Known orders are not cancelled. Closing an unrecorded request does not place a new order.</p></div> : <form onSubmit={purchase}><label className="shop-consent"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>I approve this {beauty ? 'simulated ' : ''}one-item order for up to ${(selected.priceCents / 100).toFixed(2)}.</span></label>{error && <div className="shop-error" role="alert">{error}</div>}<button type="submit" className="shop-confirm-buy" disabled={!confirmed || purchasing}>{purchasing ? 'Checking your order…' : pending.current.get(selected.id)?.orderSubmitted ? 'Check previous order' : 'Confirm order'} <ArrowRight size={16} /></button></form>}</dialog>}
  </div>;
}
