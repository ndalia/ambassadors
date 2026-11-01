'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Megaphone } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import {
  ApiError,
  createIdempotencyKey,
  errorMessage,
  getCatalog,
  getCampaignRecommendations,
  getCustomers,
  isSentCampaignConflict,
  isStaffPersona,
  launchCampaign,
  notifyWorkflowChanged,
  previewCampaign,
  type DataMode,
} from '@/lib/api-client';
import type { CampaignLaunchReceipt, Customer, Product, RecommendationSet } from '@/contracts';

type PreviewState = { result?: RecommendationSet; busy?: boolean; error?: string };
const LAUNCHED_KEY = 'ambassadors.fall-edit.launch-received';

export default function Campaigns() {
  const { authMode, persona } = useDemoSession();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [campaignId, setCampaignId] = useState('fall-edit');
  const skincare = campaignId === 'dew-drop';
  const campaignTitle = skincare ? 'The Dew Drop' : 'The Fall Edit';
  const launchedKey = campaignId === 'dew-drop' ? 'ambassadors.dew-drop.launch-received' : LAUNCHED_KEY;
  const [products, setProducts] = useState<Product[]>([]);
  const [previews, setPreviews] = useState<Record<string, PreviewState>>({});
  const [launchReceipt, setLaunchReceipt] = useState<CampaignLaunchReceipt | null>(null);
  const [dataMode, setDataMode] = useState<DataMode>('unknown');
  const [loading, setLoading] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [previewingAll, setPreviewingAll] = useState(false);
  const [launchSeenInBrowser, setLaunchSeenInBrowser] = useState(false);
  const [campaignAlreadySent, setCampaignAlreadySent] = useState(false);
  const [readbackWarning, setReadbackWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const launchKey = useRef<string | null>(null);

  useEffect(() => {
    if (!isStaffPersona(persona)) {
      setCustomers([]);
      setProducts([]);
      setPreviews({});
      setLaunchReceipt(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([getCustomers(), getCatalog()])
      .then(async ([customerResult, catalogResult]) => {
        if (!active) return;
        const activeCampaignId = customerResult.data.some(customer => customer.beauty) ? 'dew-drop' : 'fall-edit';
        const activeLaunchKey = activeCampaignId === 'dew-drop' ? 'ambassadors.dew-drop.launch-received' : LAUNCHED_KEY;
        setCampaignId(activeCampaignId);
        setCustomers(customerResult.data);
        setProducts(catalogResult.data);
        const mode = customerResult.dataMode === 'seeded' || catalogResult.dataMode === 'seeded'
          ? 'seeded'
          : customerResult.dataMode === 'live_demo' && catalogResult.dataMode === 'live_demo'
            ? 'live_demo'
            : 'unknown';
        setDataMode(mode);
        setPreviews({});
        setLaunchReceipt(null);
        setReadbackWarning(null);
        try {
          setLaunchSeenInBrowser(window.localStorage.getItem(activeLaunchKey) === 'true');
        } catch {
          setLaunchSeenInBrowser(false);
        }
        launchKey.current = null;

        if (mode === 'live_demo') {
          const savedPreviews = await Promise.all(customerResult.data.map(async (customer) => {
            try {
              const response = await getCampaignRecommendations(activeCampaignId, customer.id);
              return { customerId: customer.id, preview: { result: response.data } as PreviewState };
            } catch (reason) {
              if (reason instanceof ApiError && ['NOT_FOUND', 'UNAUTHORIZED'].includes(reason.code)) return null;
              if (reason instanceof ApiError && reason.code === 'INVALID_RESPONSE') return { unavailable: true };
              return { error: errorMessage(reason) };
            }
          }));
          if (!active) return;
          setPreviews(Object.fromEntries(savedPreviews.flatMap((item) =>
            item && 'preview' in item ? [[item.customerId, item.preview]] : [],
          )));
          if (savedPreviews.some((item) => item && 'unavailable' in item)) {
            setReadbackWarning('Saved campaign recommendations could not be read; this page will show only previews loaded or created during this visit.');
          }
          const readError = savedPreviews.find((item) => item && 'error' in item);
          if (readError && 'error' in readError && readError.error) setError(readError.error);
        }
      })
      .catch((reason) => { if (active) setError(errorMessage(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [persona]);

  async function handlePreview(customerId: string) {
    if (launchSeenInBrowser || campaignAlreadySent || launchReceipt) return;
    const previous = previews[customerId];
    setPreviews((current) => ({ ...current, [customerId]: { ...previous, busy: true } }));
    try {
      const response = await previewCampaign({ campaignId, customerId });
      setPreviews((current) => ({ ...current, [customerId]: { result: response.data } }));
      if (response.dataMode !== 'unknown') setDataMode(response.dataMode);
    } catch (reason) {
      // The preview endpoint only conflicts once the campaign has launched; keep the saved snapshot and lock the controls.
      if (reason instanceof ApiError && reason.code === 'CONFLICT') {
        setCampaignAlreadySent(true);
        setPreviews((current) => ({ ...current, [customerId]: { result: previous?.result } }));
        return;
      }
      setPreviews((current) => ({ ...current, [customerId]: { error: errorMessage(reason) } }));
    }
  }

  async function handlePreviewAll() {
    if (previewingAll || loading || launchSeenInBrowser || campaignAlreadySent || launchReceipt) return;
    setPreviewingAll(true);
    try { await Promise.all(customers.map(customer => handlePreview(customer.id))); }
    finally { setPreviewingAll(false); }
  }

  async function handleLaunch() {
    if (launchSeenInBrowser || campaignAlreadySent || launchReceipt) return;
    setLaunching(true);
    setError(null);
    launchKey.current ??= createIdempotencyKey(campaignId);
    try {
      const response = await launchCampaign({
        campaignId,
        idempotencyKey: launchKey.current,
      });
      setLaunchReceipt(response.data);
      setLaunchSeenInBrowser(true);
      try { window.localStorage.setItem(launchedKey, 'true'); } catch { /* current page state still prevents a repeat */ }
      notifyWorkflowChanged();
    } catch (reason) {
      if (isSentCampaignConflict(reason, campaignId)) {
        setCampaignAlreadySent(true);
        return;
      }
      setError(errorMessage(reason));
    } finally {
      setLaunching(false);
    }
  }

  const canWrite = dataMode === 'live_demo';
  const previewsComplete = customers.length > 0 && customers.every((customer) => Boolean(previews[customer.id]?.result));
  const launchBlocked = launchSeenInBrowser || campaignAlreadySent || Boolean(launchReceipt);

  return (
    <>
      <PageTitle
        eyebrow="PROACTIVE OUTBOUND"
        title={skincare ? "Campaign launch" : "Campaigns that feel one-to-one."}
        description={skincare ? (authMode === 'supabase' ? "Review customer offers and save the launch." : "Review customer offers and save the launch. Send personal edits from Conversations.") : "Preview distinct recommendations for each customer, then record a simulated campaign launch."}
      />
      {!persona && <div className="notice" role="status">Choose Operator or Manager under View as to load campaign data.</div>}
      {persona && !isStaffPersona(persona) && <div className="notice" role="status">Choose Operator or Manager under View as to prepare a campaign.</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {isStaffPersona(persona) && (
        <>
          <div className="data-toolbar">
            <span className={dataMode === 'live_demo' ? 'source-badge live' : 'source-badge'}>
              {dataMode === 'live_demo' ? skincare ? 'Connected catalog' : 'Persisted local demo catalog' : dataMode === 'seeded' ? 'Seeded sample catalog · preview and launch disabled' : 'Waiting for data source'}
            </span>
          </div>
          {readbackWarning && <div className="notice" role="status">{readbackWarning}</div>}
          {campaignAlreadySent && <div className="notice" role="status">{campaignTitle} has already been sent, so previews are frozen and it cannot be launched again. No new launch was recorded. The saved campaign recommendations are shown below.</div>}
          {launchSeenInBrowser && !launchReceipt && <div className="notice" role="status">{skincare ? 'Launch already recorded in this workspace. Saved customer offers remain available below.' : 'This browser already received a simulated launch response. This view does not include campaign launch readback, so previews and launch stay disabled after refresh.'}</div>}
          {launchSeenInBrowser && !skincare && <div className="muted-small campaign-readback-note">If another browser launched {campaignTitle}, reset only the isolated UI demo seed before starting this campaign again.</div>}
          {loading ? <div className="panel loading-state" role="status">Loading campaign customers and catalog…</div> : (
            <section className="panel">
              <div className="campaign-brief">
                <div>
                  <div className="eyebrow">{skincare ? 'PRODUCT LAUNCH' : 'Preset simulated campaign'}</div>
                  <h2>{campaignTitle}</h2>
                  <p>{skincare ? (authMode === 'supabase' ? 'Prepare a personal offer for each customer. Recording this launch saves the offers. Customer messaging is unavailable in this workspace.' : 'Prepare a personal offer for each customer. Recording this launch saves the offers; messages are sent separately from Conversations.') : 'Fresh picks, personalized for each customer. Launching records a simulated campaign event; it does not send email.'}</p>
                  <div className="chip-row"><span className="chip">New arrivals</span><span className="chip">Personalized by history</span><span className="chip">Inventory-aware</span></div>
                </div>
                <ol className="step-list" aria-label="Campaign progress">
                  <li className={previewsComplete || launchBlocked ? 'done' : 'current'}>
                    <span>1</span><div><strong>Preview each customer</strong><small>{customers.filter((customer) => previews[customer.id]?.result).length} of {customers.length || 3} previewed</small></div>
                  </li>
                  <li className={launchBlocked ? 'done' : previewsComplete ? 'current' : ''}>
                    <span>2</span><div><strong>{skincare ? 'Record launch' : 'Record simulated launch'}</strong><small>{launchReceipt ? 'Receipt returned' : launchBlocked ? 'Already launched' : 'Idempotent, one-time'}</small></div>
                  </li>
                  <li className={launchBlocked ? 'current' : ''}>
                    <span>3</span><div><strong>Customers see offers</strong><small>Open a customer experience</small></div>
                  </li>
                </ol>
              </div>
              {skincare && <div className="launch-row"><button className="button button-secondary" type="button" disabled={!canWrite || previewingAll || loading || launchBlocked} onClick={() => void handlePreviewAll()}>{previewingAll ? 'Preparing all offers…' : 'Preview all customers'}</button></div>}
              {!customers.length && <p className="empty-state">No campaign customers are available.</p>}
              <div className="campaign-previews">
                {customers.map((customer) => {
                  const preview = previews[customer.id];
                  return (
                    <article className="campaign-customer" key={customer.id}>
                      <div className="campaign-customer-heading">
                        <div><strong>{customer.name}</strong><small>{(customer.beauty?.routineInterests ?? customer.preferredStyles).join(' · ') + ' · Budget $' + (customer.budgetCents / 100).toFixed(0)}</small></div>
                        <button
                          className="button button-secondary"
                          type="button"
                          onClick={() => void handlePreview(customer.id)}
                          disabled={!canWrite || preview?.busy || previewingAll || launchBlocked}
                          title={!canWrite ? 'Recommendation previews are persisted writes and require the isolated demo database.' : launchBlocked ? 'This campaign has already launched; the API does not allow another preview.' : undefined}
                        >
                          {preview?.busy ? 'Previewing…' : preview?.result ? 'Refresh preview' : 'Preview recommendations'}
                        </button>
                      </div>
                      {preview?.error && <p className="error-text" role="alert">{preview.error}</p>}
                      {!preview?.result && !preview?.error && <p className="muted-small campaign-placeholder">{canWrite ? 'Not previewed yet. Previews are ranked and saved by the server.' : 'Preview unavailable until the isolated demo database is connected.'}</p>}
                      {preview?.result && (
                        <>
                          <p className="muted-small">Generated {new Date(preview.result.generatedAt).toLocaleString()} · showing {Math.min(3, preview.result.recommendations.length)} of {preview.result.recommendations.length} saved recommendations.</p>
                          {!preview.result.recommendations.length && <p className="empty-state">No recommendations matched this preview.</p>}
                          <ol className="recommendation-list">
                            {preview.result.recommendations.slice(0, 3).map((item) => {
                              const product = products.find((candidate) => candidate.id === item.productId);
                              return <li key={item.productId}>
                                <div><strong>{product?.name ?? item.productId}</strong><small>{item.reason}</small></div>
                                <span>{product ? '$' + (product.priceCents / 100).toFixed(2) : ''} · {item.score}</span>
                              </li>;
                            })}
                          </ol>
                          <Link className="inline-link" href={'/customers/' + customer.id}>Open customer experience <ArrowUpRight size={14} /></Link>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
              <div className="launch-row">
                <button className="button button-primary" type="button" onClick={() => void handleLaunch()} disabled={!canWrite || !previewsComplete || launching || previewingAll || launchBlocked}>
                  <Megaphone size={16} /> {launching ? 'Recording launch…' : launchReceipt ? 'Campaign recorded' : campaignAlreadySent ? 'Campaign already sent' : skincare ? 'Record launch' : 'Launch simulated campaign'}
                </button>
                {!canWrite && <span className="muted-small">Connect the isolated demo database to enable persisted previews and launch.</span>}
                {canWrite && !previewsComplete && <span className="muted-small">Preview every customer before launching.</span>}
              </div>
              {launchReceipt && <div className="success-panel" role="status">
                <strong>{skincare ? 'Launch recorded.' : 'Simulated campaign launch recorded.'}</strong>
                <p>Campaign <code>{launchReceipt.campaignId}</code> · {launchReceipt.customersTargeted} customers targeted · {launchReceipt.eventIds.length} persisted event IDs · no messages were sent.</p>
                {skincare && authMode !== 'supabase' && <Link href="/agent-lab" className="inline-link">Send personal edits <ArrowUpRight size={14} /></Link>}
                <ul className="receipt-ids">{launchReceipt.eventIds.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
              </div>}
            </section>
          )}
        </>
      )}
    </>
  );
}
