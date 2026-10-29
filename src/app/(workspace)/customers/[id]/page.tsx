'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { ProductCard } from '@/components/ProductCard';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { getBudgetDisabledReason } from '@/lib/client/customer-purchase-policy';
import {
  ApiError,
  createConsent,
  createIdempotencyKey,
  createOrder,
  errorMessage,
  getCatalog,
  getCustomer,
  getCampaignRecommendations,
  getRun,
  isStaffPersona,
  notifyWorkflowChanged,
  retryOrder,
  type DataMode,
} from '@/lib/api-client';
import type { AgentRun, Customer, DemoPurchaseConsent, OrderAttempt, Product, RecommendationSet } from '@/contracts';

type StoredAttempt = { runId: string; productId: string; caseId: string | null };
type PendingPurchase = { consentKey: string; orderKey: string; consent: DemoPurchaseConsent | null };

const HISTORY_PREFIX = 'ambassadors.latestPurchase.';

function rankReason(customer: Customer, product: Product): { score: number; reason: string } {
  const matchedStyles = product.tags.filter((tag) => customer.preferredStyles.includes(tag));
  const hasColor = customer.preferredColors.includes(product.color);
  const underBudget = product.priceCents <= customer.budgetCents;
  const score = matchedStyles.length * 3 + (hasColor ? 2 : 0) + (underBudget ? 1 : 0) + (product.isSale ? 1 : 0);
  const reasons = [
    matchedStyles.length ? 'matches ' + matchedStyles.join(' and ') + ' styles' : '',
    hasColor ? 'comes in a preferred ' + product.color + ' color' : '',
    underBudget ? 'fits the stated budget' : '',
    product.isSale ? 'is on sale' : '',
  ].filter(Boolean);
  return { score, reason: reasons.length ? reasons.join(', ') + '.' : 'A general catalog option to explore.' };
}

function mergeDataMode(first: DataMode, second: DataMode): DataMode {
  if (first === 'seeded' || second === 'seeded') return 'seeded';
  if (first === 'live_demo' && second === 'live_demo') return 'live_demo';
  return 'unknown';
}

function isStoredAttempt(value: unknown): value is StoredAttempt {
  return Boolean(value && typeof value === 'object'
    && typeof (value as StoredAttempt).runId === 'string'
    && typeof (value as StoredAttempt).productId === 'string'
    && ((value as StoredAttempt).caseId === null || typeof (value as StoredAttempt).caseId === 'string'));
}

export default function CustomerPage() {
  const params = useParams<{ id: string }>();
  const customerId = params.id;
  const { persona } = useDemoSession();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [campaignOffer, setCampaignOffer] = useState<RecommendationSet | null>(null);
  const [campaignReadError, setCampaignReadError] = useState<string | null>(null);
  const [campaignReadReady, setCampaignReadReady] = useState(false);
  const [alternative, setAlternative] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [purchaseMode, setPurchaseMode] = useState<'order' | 'retry'>('order');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [purchaseResult, setPurchaseResult] = useState<OrderAttempt | null>(null);
  const [storedAttempt, setStoredAttempt] = useState<StoredAttempt | null>(null);
  const [lastRun, setLastRun] = useState<AgentRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const confirmationDialog = useRef<HTMLDialogElement | null>(null);
  const resultPanel = useRef<HTMLElement | null>(null);
  const pendingPurchases = useRef(new Map<string, PendingPurchase>());

  useEffect(() => {
    if (purchaseResult) resultPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [purchaseResult]);

  const canReadProfile = persona === customerId || isStaffPersona(persona);
  const canPurchase = persona === customerId && dataMode === 'live_demo';
  const visibleCampaignOffer = campaignOffer?.customerId === customerId ? campaignOffer : null;
  const ranked = useMemo(() => {
    if (!customer || visibleCampaignOffer) return [];
    return products
      .filter((product) => product.priceCents <= customer.budgetCents)
      .map((product) => ({ product, ...rankReason(customer, product) }))
      .sort((left, right) => right.score - left.score)
      .slice(0, 10);
  }, [customer, products, visibleCampaignOffer]);

  const displayedRecommendations = visibleCampaignOffer
    ? visibleCampaignOffer.recommendations.flatMap((recommendation) => {
      const product = products.find((item) => item.id === recommendation.productId);
      return product ? [{ product, reason: recommendation.reason }] : [];
    })
    : ranked;
  const missingCampaignProducts = visibleCampaignOffer?.recommendations.filter((recommendation) =>
    !products.some((product) => product.id === recommendation.productId),
  ) ?? [];

  useEffect(() => {
    if (!canReadProfile) {
      setCustomer(null);
      setProducts([]);
      setPageError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setPageError(null);
    Promise.all([getCustomer(customerId), getCatalog()])
      .then(([customerResult, catalogResult]) => {
        if (!active) return;
        setCustomer(customerResult.data);
        setProducts(catalogResult.data);
        setDataMode(mergeDataMode(customerResult.dataMode, catalogResult.dataMode));
      })
      .catch((reason) => { if (active) setPageError(errorMessage(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canReadProfile, customerId]);

  useEffect(() => {
    if (!canReadProfile || dataMode !== 'live_demo') {
      setCampaignOffer(null);
      setCampaignReadError(null);
      setCampaignReadReady(true);
      return;
    }
    let active = true;
    setCampaignOffer(null);
    setCampaignReadError(null);
    setCampaignReadReady(false);
    getCampaignRecommendations('fall-edit', customerId)
      .then((response) => { if (active) setCampaignOffer(response.data); })
      .catch((reason) => {
        if (!active) return;
        setCampaignOffer(null);
        if (reason instanceof ApiError && (reason.code === 'NOT_FOUND' || (reason.code === 'UNAUTHORIZED' && persona === customerId))) {
          setCampaignReadError(null);
          return;
        }
        setCampaignReadError('Saved campaign recommendations are unavailable; the list below uses a separate browser ranking.');
      })
      .finally(() => { if (active) setCampaignReadReady(true); });
    return () => { active = false; };
  }, [canReadProfile, customerId, dataMode, persona]);

  useEffect(() => {
    if (persona !== customerId || dataMode !== 'live_demo') {
      setStoredAttempt(null);
      setLastRun(null);
      return;
    }
    let saved: StoredAttempt | null = null;
    try {
      const value = window.localStorage.getItem(HISTORY_PREFIX + customerId);
      if (value) {
        const parsed: unknown = JSON.parse(value);
        if (isStoredAttempt(parsed)) saved = parsed;
      }
    } catch {
      setRunError('This browser could not restore the previous workflow link.');
    }
    setStoredAttempt(saved);
    setLastRun(null);
  }, [persona, customerId, dataMode]);

  useEffect(() => {
    if (persona !== customerId || dataMode !== 'live_demo' || !storedAttempt) return;
    let active = true;
    const refreshRun = () => {
      getRun(storedAttempt.runId)
        .then((response) => { if (active) { setLastRun(response.data); setRunError(null); } })
        .catch((reason) => { if (active) setRunError(errorMessage(reason)); });
    };
    refreshRun();
    window.addEventListener('ambassadors:workflow-updated', refreshRun);
    return () => {
      active = false;
      window.removeEventListener('ambassadors:workflow-updated', refreshRun);
    };
  }, [persona, customerId, dataMode, storedAttempt]);

  useEffect(() => {
    const dialog = confirmationDialog.current;
    if (!dialog) return;
    if (selectedProduct && !dialog.open) dialog.showModal();
    if (!selectedProduct && dialog.open) dialog.close();
  }, [selectedProduct]);

  function beginPurchase(product: Product, mode: 'order' | 'retry') {
    const currentProduct = products.find((item) => item.id === product.id);
    if (!canPurchase || !customer || !currentProduct || getBudgetDisabledReason(currentProduct.priceCents, customer.budgetCents, customer.name)) return;
    setSelectedProduct(currentProduct);
    setPurchaseMode(mode);
    setConfirmed(false);
    setActionError(null);
    setPurchaseResult(null);
  }

  async function submitPurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProduct || !customer || !canPurchase || !confirmed) return;
    const currentProduct = products.find((item) => item.id === selectedProduct.id);
    if (!currentProduct) {
      setActionError('This item is no longer available in the current catalog.');
      return;
    }
    const budgetReason = getBudgetDisabledReason(currentProduct.priceCents, customer.budgetCents, customer.name);
    if (budgetReason) {
      setSelectedProduct(currentProduct);
      setConfirmed(false);
      setActionError(budgetReason);
      return;
    }
    if (currentProduct.priceCents !== selectedProduct.priceCents) {
      setSelectedProduct(currentProduct);
      setConfirmed(false);
      setActionError('The catalog price changed. Review the current price and confirm again.');
      return;
    }
    setSubmitting(true);
    setActionError(null);
    const actionId = purchaseMode + ':' + selectedProduct.id;
    let pending = pendingPurchases.current.get(actionId);
    if (!pending) {
      pending = {
        consentKey: createIdempotencyKey('consent'),
        orderKey: createIdempotencyKey(purchaseMode),
        consent: null,
      };
      pendingPurchases.current.set(actionId, pending);
    }
    try {
      if (!pending.consent) {
        const consentResponse = await createConsent({
          customerId: customer.id,
          productId: currentProduct.id,
          maxPriceCents: currentProduct.priceCents,
          idempotencyKey: pending.consentKey,
        });
        pending.consent = consentResponse.data;
      }
      const input = {
        customerId: customer.id,
        productId: currentProduct.id,
        qty: 1,
        authorizationToken: pending.consent.authorizationToken,
        idempotencyKey: pending.orderKey,
      };
      const response = purchaseMode === 'retry' ? await retryOrder(input) : await createOrder(input);
      setPurchaseResult(response.data);
      const saved: StoredAttempt = {
        runId: response.data.run.id,
        productId: currentProduct.id,
        caseId: response.data.humanCase?.id ?? null,
      };
      setStoredAttempt(saved);
      setLastRun(response.data.run);
      try {
        window.localStorage.setItem(HISTORY_PREFIX + customer.id, JSON.stringify(saved));
      } catch {
        setRunError('The current result is shown, but this browser could not retain its run link after refresh.');
      }
      pendingPurchases.current.delete(actionId);
      setSelectedProduct(null);
      setConfirmed(false);
      notifyWorkflowChanged();
    } catch (reason) {
      setActionError(errorMessage(reason));
      if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') {
        pending.consent = null;
        pending.consentKey = createIdempotencyKey('consent');
        pending.orderKey = createIdempotencyKey(purchaseMode);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const approvedReuseAvailable = Boolean(
    storedAttempt?.caseId
    && lastRun?.state === 'completed'
    && lastRun.events.some((event) => event.type === 'playbook_approved'),
  );
  const retryProduct = storedAttempt ? products.find((item) => item.id === storedAttempt.productId) ?? null : null;
  const retryBudgetReason = retryProduct && customer
    ? getBudgetDisabledReason(retryProduct.priceCents, customer.budgetCents, customer.name)
    : undefined;
  const currentSelectedProduct = selectedProduct
    ? products.find((item) => item.id === selectedProduct.id) ?? null
    : null;
  const selectedBudgetReason = currentSelectedProduct && customer
    ? getBudgetDisabledReason(currentSelectedProduct.priceCents, customer.budgetCents, customer.name)
    : undefined;
  const selectedProductDisabledReason = selectedProduct && !currentSelectedProduct
    ? 'This item is no longer available in the current catalog.'
    : selectedBudgetReason;
  const reusedPlaybook = purchaseResult?.run.events.some((event) => event.metadata?.sourceEventType === 'playbook_reused');

  return (
    <>
      <PageTitle
        eyebrow="PERSONALIZED CUSTOMER EXPERIENCE"
        title={customer ? 'An experience built for ' + customer.name.split(' ')[0] + '.' : 'A personal customer experience.'}
        description="Recommendations are ranked from the selected customer profile and current catalog; purchase authority is granted separately."
      />
      {!persona && <div className="notice" role="status">Choose a customer under View as to open their profile and confirm an order.</div>}
      {persona && !canReadProfile && <div className="notice" role="status">This local session can only view its own customer profile. Choose {customerId} under View as to continue.</div>}
      {persona && isStaffPersona(persona) && <div className="notice" role="status">Staff can inspect this profile. Purchase approval requires the customer view: {customerId}.</div>}
      {pageError && <div className="error-banner" role="alert">{pageError}</div>}
      {loading && <div className="panel loading-state" role="status">Loading customer profile and catalog…</div>}
      {customer && canReadProfile && (
        <>
          <div className="data-toolbar">
            <span className={dataMode === 'live_demo' ? 'source-badge live' : 'source-badge'}>
              {dataMode === 'live_demo' ? 'Persisted local profile and catalog' : dataMode === 'seeded' ? 'Seeded sample profile and catalog · writes disabled' : 'Data source not reported'}
            </span>
          </div>
          <div className="customer-context">
            <div className="avatar large">{customer.name.split(' ').map((part) => part[0]).join('')}</div>
            <div><h2>{customer.name}</h2><p>Size {customer.size} · Budget {'$' + (customer.budgetCents / 100).toFixed(0)} · {customer.segment.replace('_', ' ')} customer</p>
              <div className="chip-row">{customer.preferredStyles.map((value) => <span className="chip" key={value}>{value}</span>)}{customer.preferredColors.slice(0, 2).map((value) => <span className="chip" key={value}>{value}</span>)}</div>
            </div>
          </div>
          {!canPurchase && dataMode === 'seeded' && <div className="notice">These are sample catalog values. Simulated purchases require the isolated persisted demo database.</div>}
          {dataMode === 'unknown' && <div className="notice">The API did not identify the data source. Purchase confirmation is disabled until it reports persisted demo data.</div>}
          <div className="section-heading"><h2>{visibleCampaignOffer ? 'The Fall Edit for you' : 'Selected for you'}</h2><span className="muted-small">{visibleCampaignOffer ? 'Saved campaign recommendations · generated ' + new Date(visibleCampaignOffer.generatedAt).toLocaleString() : 'Top 10 items within the profile budget'}</span></div>
          <p className="muted-small">{visibleCampaignOffer ? 'The saved snapshot keeps its original ranking and explanations. Product details use the current catalog, and the server rechecks price before purchase.' : 'Recommendation reasons are calculated from the profile and catalog in this browser. They are not server-saved campaign previews.'}</p>
          {campaignReadError && <div className="notice" role="status">{campaignReadError}</div>}
          {missingCampaignProducts.length > 0 && <div className="notice" role="status">Some saved campaign items are no longer in the current catalog and cannot be purchased from this page.</div>}
          {alternative && <div className="success-panel" role="status">{alternative}</div>}
          {!campaignReadReady ? <div className="panel loading-state" role="status">Checking saved campaign recommendations…</div> : displayedRecommendations.length ? <div className="products-grid">{displayedRecommendations.map(({ product, reason }) => (
            <ProductCard
              key={product.id}
              product={product}
              reason={reason}
              onBuy={() => beginPurchase(product, 'order')}
              buyDisabledReason={getBudgetDisabledReason(product.priceCents, customer.budgetCents, customer.name) ?? (canPurchase ? undefined : persona !== customerId ? 'Select this customer persona to approve a purchase.' : 'Purchase writes require the isolated persisted demo database.')}
              onFindAlternative={() => {
                const currentIndex = ranked.findIndex((item) => item.product.id === product.id);
                const candidate = ranked[currentIndex + 1]?.product;
                if (!candidate) {
                  setAlternative('No lower-ranked in-budget alternative is available in the current catalog.');
                  return;
                }
                setAlternative('Alternative from the current catalog: ' + candidate.name + ' at $' + (candidate.priceCents / 100).toFixed(2) + '.');
                window.requestAnimationFrame(() => document.getElementById('product-' + candidate.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
              }}
            />
          ))}</div> : <p className="empty-state">No in-budget recommendations are available.</p>}

          {storedAttempt && (
            <section className="panel workflow-followup" id="request-followup">
              <div className="eyebrow">PREVIOUS SIMULATED REQUEST</div>
              <h2>{storedAttempt.caseId ? lastRun?.state === 'completed' ? 'Operator receipt recorded' : 'Order request status' : 'Latest simulated request'}</h2>
              {purchaseResult?.humanCase && <p>This request needs an operator; no completed receipt was returned.</p>}
              <div className="workflow-ids"><span>Run <code>{storedAttempt.runId}</code></span>{storedAttempt.caseId && <span>Case <code>{storedAttempt.caseId}</code></span>}{lastRun?.receiptId && <span>Receipt <code>{lastRun.receiptId}</code></span>}</div>
              {lastRun?.events.some((event) => event.type === 'playbook_approved') && <p className="success-text">A manager approval is recorded on this run. A new request will need fresh consent.</p>}
              {lastRun?.events.some((event) => event.metadata?.sourceEventType === 'playbook_reused') && <p className="success-text">This request reused the approved store fulfillment playbook.</p>}
              {runError && <p className="error-text" role="alert">{runError}</p>}
              {storedAttempt.caseId && (
                <div className="retry-control">
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => { if (retryProduct) beginPurchase(retryProduct, 'retry'); }}
                    disabled={!canPurchase || !approvedReuseAvailable || !retryProduct || Boolean(retryBudgetReason)}
                    title={retryBudgetReason ?? (!approvedReuseAvailable ? 'The linked run has not recorded an independent manager approval yet.' : undefined)}
                  >
                    Request again with fresh consent
                  </button>
                  {retryBudgetReason
                    ? <small className="muted-small">{retryBudgetReason}</small>
                    : !approvedReuseAvailable && <small className="muted-small">A manager must approve the proposed playbook before automatic reuse can be requested.</small>}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {selectedProduct && customer && (
          <dialog ref={confirmationDialog} className="confirmation-modal" aria-labelledby="purchase-title" aria-describedby="purchase-description" onClose={() => setSelectedProduct(null)}>
            <button className="modal-close" type="button" onClick={() => setSelectedProduct(null)} disabled={submitting}>Close</button>
            <div className="eyebrow">CUSTOMER CONFIRMATION</div>
            <h2 id="purchase-title">{purchaseMode === 'retry' ? 'Confirm a new simulated request' : 'Approve a simulated purchase'}</h2>
            <p id="purchase-description">{customer.name} · {currentSelectedProduct?.name ?? selectedProduct.name} · {'$' + ((currentSelectedProduct?.priceCents ?? selectedProduct.priceCents) / 100).toFixed(2)} · one item. The server will recheck its current catalog price. No real charge will occur.</p>
            <form onSubmit={submitPurchase}>
              <label className="confirmation-check">
                <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                <span>I approve this one-item simulated request up to {'$' + ((currentSelectedProduct?.priceCents ?? selectedProduct.priceCents) / 100).toFixed(2)}. The server will issue scoped consent for this customer and product.</span>
              </label>
              {selectedProductDisabledReason && <div className="notice" role="alert">{selectedProductDisabledReason}</div>}
              {actionError && <div className="error-banner" role="alert">{actionError}</div>}
              <div className="modal-actions">
                <button className="button button-secondary" type="button" onClick={() => setSelectedProduct(null)} disabled={submitting}>Cancel</button>
                <button className="button button-primary" type="submit" disabled={!confirmed || submitting || !canPurchase || Boolean(selectedProductDisabledReason)}>
                  <ShieldCheck size={15} /> {submitting ? 'Creating consent and request…' : purchaseMode === 'retry' ? 'Confirm and retry' : 'Confirm and place simulated order'}
                </button>
              </div>
            </form>
          </dialog>
      )}
      {purchaseResult && (
        <section ref={resultPanel} className="panel result-panel" aria-live="polite">
          {purchaseResult.receipt ? (
            <>
              <div className="eyebrow">SIMULATED ORDER RECEIPT</div>
              <h2>{reusedPlaybook ? 'Approved workflow completed the request' : 'Simulated order completed'}</h2>
              <p>Receipt {purchaseResult.receipt.id} · {'$' + (purchaseResult.receipt.totalCents / 100).toFixed(2)} · {purchaseResult.receipt.kind.replaceAll('_', ' ')}.</p>
              <div className="workflow-ids"><span>Run <code>{purchaseResult.run.id}</code></span>{purchaseResult.orderId && <span>Order <code>{purchaseResult.orderId}</code></span>}</div>
            </>
          ) : purchaseResult.humanCase ? (
            <>
              <div className="eyebrow">OPERATOR FOLLOW-UP REQUIRED</div>
              <h2>The request is with a human operator</h2>
              <p>{purchaseResult.humanCase.summary}</p>
              <p>No completed receipt was returned. Continue in the Operator Inbox.</p>
              <div className="workflow-ids"><span>Run <code>{purchaseResult.run.id}</code></span><span>Case <code>{purchaseResult.humanCase.id}</code></span>{purchaseResult.orderId && <span>Order <code>{purchaseResult.orderId}</code></span>}</div>
              <a className="inline-link" href="/operator">Open Operator Inbox <ArrowRight size={14} /></a>
            </>
          ) : (
            <>
              <div className="eyebrow">REQUEST STATUS</div>
              <h2>{purchaseResult.run.state}</h2>
              <p>The API returned no receipt, so this is not reported as a completed order.</p>
              <div className="workflow-ids"><span>Run <code>{purchaseResult.run.id}</code></span></div>
            </>
          )}
        </section>
      )}
    </>
  );
}
