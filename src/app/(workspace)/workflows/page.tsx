'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Bell, LifeBuoy, Megaphone, MessageCircle, Pause, Play, ShoppingBag, X } from 'lucide-react';
import { RecoveryCasePanel } from '@/components/RecoveryCasePanel';
import { AutomationInvestigations } from '@/components/AutomationInvestigations';
import { WorkflowRunInspector } from '@/components/WorkflowRunInspector';
import { PageTitle } from '@/components/PageTitle';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { createIdempotencyKey, errorMessage, getWorkflowWorkspace, getShipmentRecoveryPreview, runPromotionWorkflow, updateWorkflowDefinition } from '@/lib/api-client';
import { productVisuals } from '@/fixtures/product-visuals';
import type { ShipmentRecoveryPreview, WorkflowId, WorkflowRunResult, WorkflowWorkspace } from '@/contracts';

export default function WorkflowsPage() {
  const { persona, workspaceRole, selectedCustomerId, customers } = useDemoSession();
  const [workspace, setWorkspace] = useState<WorkflowWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<WorkflowId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const [promotionBusy, setPromotionBusy] = useState(false);
  const [promotionResults, setPromotionResults] = useState<Record<string, WorkflowRunResult>>({});
  const [promotionError, setPromotionError] = useState<string | null>(null);
  const [recoveryEnabled, setRecoveryEnabled] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [support, setSupport] = useState<ShipmentRecoveryPreview | null>(null);
  const [supportBusy, setSupportBusy] = useState(false);
  const [supportError, setSupportError] = useState<string | null>(null);
  const supportRequest = useRef(0);
  const selectedCustomer = customers.find((customer) => customer.id === selectedCustomerId);
  const currentPromotion = promotionResults[selectedCustomerId];
  const canApply = workspaceRole === 'manager';
  const refresh = useCallback(async () => {
    if (!persona) return;
    try { setWorkspace((await getWorkflowWorkspace()).data); setError(null); }
    catch (reason) { setError(errorMessage(reason)); }
  }, [persona]);
  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden && !saving) void refresh(); }, 5000);
    return () => window.clearInterval(interval);
  }, [refresh, saving]);


  useEffect(() => { supportRequest.current++; setSupportOpen(false); setSupport(null); setSupportError(null); setSupportBusy(false); }, [selectedCustomerId]);
  async function previewSupport() {
    if (!selectedCustomerId || supportBusy) return;
    const request = ++supportRequest.current;
    setSupportOpen(true); setSupportBusy(true); setSupportError(null); setSupport(null);
    try {
      const result = await getShipmentRecoveryPreview(selectedCustomerId);
      if (request === supportRequest.current && result.data.customerId === selectedCustomerId) setSupport(result.data);
    } catch (reason) { if (request === supportRequest.current) setSupportError(errorMessage(reason)); }
    finally { if (request === supportRequest.current) setSupportBusy(false); }
  }

  async function runPromotion(fresh = false) {
    if (!selectedCustomerId || promotionBusy) return;
    const scope = 'promotion-' + selectedCustomerId;
    if (fresh) {
      keys.current.delete(scope);
      setPromotionResults((current) => { const next = { ...current }; delete next[selectedCustomerId]; return next; });
    }
    let idempotencyKey = keys.current.get(scope);
    if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('promotion'); keys.current.set(scope, idempotencyKey); }
    setPromotionBusy(true); setPromotionError(null);
    try { const result = (await runPromotionWorkflow({ customerId: selectedCustomerId, idempotencyKey })).data; setPromotionResults((current) => ({ ...current, [result.customerId]: result })); if (result.status === 'skipped') keys.current.delete(scope); await refresh(); }
    catch (reason) { setPromotionError(errorMessage(reason)); }
    finally { setPromotionBusy(false); }
  }

  async function apply(id: WorkflowId, expectedRevision: number, enabled: boolean) {
    if (!canApply || saving) return;
    const scope = id + '-v' + expectedRevision + '-' + enabled;
    let idempotencyKey = keys.current.get(scope);
    if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('workflow'); keys.current.set(scope, idempotencyKey); }
    setSaving(id); setError(null); setNotice(null);
    try {
      const result = await updateWorkflowDefinition(id, { expectedRevision, enabled, idempotencyKey });
      setWorkspace((current) => current ? { ...current, workflows: current.workflows.map((workflow) => workflow.id === id ? result.data : workflow) } : current);
      setNotice(result.data.name + (result.data.enabled ? ' is active.' : ' is paused.'));
      await refresh();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setSaving(null); }
  }

  return <>
    <PageTitle eyebrow="WORKFLOWS" title="Define what happens next." description="One customer context across marketing, sales, and support. Every result improves the next recommendation." />
    {error && <div className="error-banner" role="alert">{error}</div>}{notice && <div className="workflow-notice" role="status">{notice}</div>}
    <section className="workflow-showcases" aria-label="Customer workflow examples">
      <article><div className="showcase-heading"><Megaphone size={21} /><span className="tag">Manual trigger</span></div><div className="eyebrow">01 · MARKETING</div><h2>A promotion that feels personal.</h2><div className="showcase-flow"><span>Promotion begins</span><ArrowRight size={14} /><strong>Recommendation cards in Telegram</strong></div><p>Run the promotion for {selectedCustomer?.name ?? 'the selected customer'}. Their preferences shape the edit; contact preferences decide whether it is sent.</p><button className="button button-primary" type="button" disabled={promotionBusy || !selectedCustomer || currentPromotion?.status === 'accepted'} onClick={() => void runPromotion()}>{promotionBusy ? 'Preparing and sending…' : currentPromotion?.status === 'accepted' ? 'Telegram accepted this promotion' : 'Send promotion for ' + (selectedCustomer?.name.split(' ')[0] ?? 'selected customer')}<ArrowRight size={13} /></button>{currentPromotion && <p className="showcase-result" role="status">{currentPromotion.status === 'accepted' ? 'Personalized product cards were accepted by Telegram.' : currentPromotion.reason ?? (currentPromotion.status === 'skipped' ? 'The customer’s contact preference prevented this send.' : 'The promotion could not be sent.')}{currentPromotion.receiptId && <small>Receipt {currentPromotion.receiptId}</small>}</p>}{currentPromotion?.status === 'failed' && <div className="promotion-new-attempt"><button className="button button-secondary" type="button" disabled={promotionBusy} onClick={() => void runPromotion(true)}>Start a new promotion <ArrowRight size={13} /></button><small>Previous attempt remains recorded.</small></div>}{promotionError && <p className="error-text" role="alert">{promotionError}</p>}</article>
      <article><div className="showcase-heading"><ShoppingBag size={21} /><span className="tag">Configured rules</span></div><div className="eyebrow">02 · SALES</div><h2>The relationship keeps going.</h2><div className="showcase-flow"><span>Purchase completes</span><ArrowRight size={14} /><strong>Confirmation + a relevant next step</strong></div><p>Confirm the order, then prepare a personalized follow-up when the customer has opted into recommendations.</p><a className="button button-secondary" href="#purchase-workflow-rules">Review purchase rules <ArrowRight size={13} /></a></article>
      <article><div className="showcase-heading"><LifeBuoy size={21} /><span className="tag">{recoveryEnabled ? 'Recovery case' : 'Recovery preview'}</span></div><div className="eyebrow">03 · SUPPORT</div><h2>A thoughtful response to a delay.</h2><div className="showcase-flow"><span>Shipment delay reported</span><ArrowRight size={14} /><strong>Matching alternatives + a goodwill proposal</strong></div><p>Review the customer's completed order, similar pieces in their style and color, and a proposed 10% goodwill offer requiring approval.</p><button className="button button-secondary" type="button" disabled={!selectedCustomer || supportBusy} onClick={() => recoveryEnabled ? document.getElementById('shipment-recovery-cases')?.scrollIntoView({ behavior: 'smooth' }) : void previewSupport()}>{recoveryEnabled ? 'Report shipment recovery' : 'Review shipment recovery'} <ArrowRight size={13} /></button></article>
    </section>
    <div className="workflow-learning-explainer"><strong>Customer activity improves the next recommendation.</strong><p>Purchase history, saved preferences, and messaging outcomes inform ranked alternatives and evidence-backed workflow proposals. Managers review each rule change before it goes live.</p></div>
    {supportOpen && <section className="panel shipment-recovery-preview"><div className="panel-heading"><div><div className="eyebrow">SUPPORT · SHIPMENT DELAY SCENARIO</div><h2>{support ? 'A recovery plan for ' + support.customerName.split(' ')[0] : 'Review a thoughtful next step'}</h2></div><button className="button button-secondary" type="button" onClick={() => setSupportOpen(false)}><X size={13} />Close preview</button></div>
      {supportBusy && <p className="loading-state" role="status">Loading the completed order and matching alternatives…</p>}{supportError && <div className="error-banner" role="alert">{supportError}</div>}
      {support && <>{support.state === 'needs_purchase' ? <div className="shipment-empty"><p>{support.message}</p><a className="button button-secondary" href={'/shop/' + encodeURIComponent(support.customerId)} target="_blank" rel="noreferrer">Complete a purchase in the storefront first <ArrowRight size={13} /></a></div> : <>
        {support.order && <div className="shipment-original-order"><div><small>ORIGINAL ORDER</small><strong>{support.order.productName}</strong><span>{support.order.color} · ${(support.order.totalCents / 100).toFixed(2)}</span></div><div><small>PURCHASED</small><span>{new Date(support.order.purchasedAt).toLocaleDateString()}</span><code>{support.order.orderId}</code></div></div>}
        <div className="shipment-message"><div className="eyebrow">MESSAGE PREVIEW</div><p>{support.message}</p></div>
        <div className="section-heading"><h2>Similar pieces, with their preferences in mind</h2><span className="tag">Goodwill offer · review required</span></div><div className="shipment-alternatives">{support.matches.map((match) => { const visual = productVisuals[match.product.id]; return <article key={match.product.id}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><h3>{match.product.name}</h3><p>{match.reason}</p><span>Catalog price ${(match.product.priceCents / 100).toFixed(2)}</span><strong>Proposed ${(match.suggestedPriceCents / 100).toFixed(2)}</strong><small>{match.suggestedDiscountPercent}% goodwill · for manager review</small></div></article>; })}</div>
        <p className="shipment-review-note">These alternatives and goodwill prices are proposals for manager review. No coupon or replacement order has been issued.</p>
      </>}</>}
    </section>}
    <RecoveryCasePanel key={selectedCustomerId + '-' + workspaceRole} onAvailability={setRecoveryEnabled} />
    <AutomationInvestigations />
    <WorkflowRunInspector />
    {!workspace ? <p className="loading-state" role="status">Loading workflow rules and activity…</p> : <>
      <div className="workflow-workspace" id="purchase-workflow-rules"><section className="workflow-definitions" aria-label="Workflow definitions">{workspace.workflows.map((workflow) => <article className="workflow-definition" key={workflow.id}><div className="workflow-definition-heading"><div className="workflow-action-icon">{workflow.id === 'purchase_confirmation' ? <Bell size={21} /> : <MessageCircle size={21} />}</div><div><h2>{workflow.name}</h2><p>{workflow.description}</p></div><span className={'workflow-state ' + (workflow.enabled ? 'active' : 'paused')}>{workflow.enabled ? 'Active' : 'Paused'}</span></div>
        <div className="workflow-rule"><div><span>WHEN</span><strong>A purchase completes</strong></div><ArrowRight size={17} /><div><span>THEN</span><strong>{workflow.id === 'purchase_confirmation' ? 'Send an order confirmation' : 'Prepare a personalized follow-up'}</strong></div></div>
        <div className="workflow-policy"><strong>Contact policy</strong><p>{workflow.contactPolicy === 'proactive_only' ? 'Only customers who opted into recommendations and updates.' : 'Customers who allow order updates or recommendations. Customers who choose no messages are excluded.'}</p></div>
        <div className="workflow-definition-footer"><span>Revision {workflow.revision} · updated {new Date(workflow.updatedAt).toLocaleDateString()}</span>{canApply ? <button className="button button-secondary" type="button" disabled={Boolean(saving)} onClick={() => void apply(workflow.id, workflow.revision, !workflow.enabled)}>{workflow.enabled ? <Pause size={13} /> : <Play size={13} />}{saving === workflow.id ? 'Applying…' : workflow.enabled ? 'Pause workflow' : 'Activate workflow'}</button> : <span>Manager role applies changes</span>}</div>
      </article>)}</section>
        <aside className="workflow-activity"><div className="eyebrow">LAST {workspace.signals.periodHours} HOURS</div><h2>Recorded activity</h2><dl><div><dt>Completed purchases</dt><dd>{workspace.signals.completedPurchases}</dd></div><div><dt>Confirmations accepted</dt><dd>{workspace.signals.confirmationsAccepted}</dd></div><div><dt>Follow-ups accepted</dt><dd>{workspace.signals.followupsAccepted}</dd></div><div><dt>Failed messages</dt><dd>{workspace.signals.failedDeliveries}</dd></div></dl><div className="workflow-contact-counts"><strong>Customer preferences</strong><div><span>Recommendations and updates</span><b>{workspace.signals.proactiveCustomers}</b></div><div><span>Order updates only</span><b>{workspace.signals.transactionalCustomers}</b></div><div><span>No messages</span><b>{workspace.signals.optedOutCustomers}</b></div></div><p>Message acceptance is recorded from the provider. It does not confirm delivery or reading.</p></aside>
      </div>
      <section className="workflow-proposals"><div className="section-heading"><div><div className="eyebrow">EVIDENCE-BASED CHANGES</div><h2>Proposed improvements</h2></div>{!canApply && <span className="muted-small">Manager review required to apply</span>}</div>{workspace.proposals.length ? <div className="workflow-proposal-grid">{workspace.proposals.map((proposal) => <article key={proposal.id}><h3>{proposal.title}</h3><p>{proposal.rationale}</p><div className="workflow-evidence">{proposal.evidence.map((evidence) => <div key={evidence.label}><strong>{evidence.count}</strong><span>{evidence.label}</span></div>)}</div>{canApply && <button className="button button-primary" type="button" disabled={Boolean(saving)} onClick={() => void apply(proposal.workflowId, proposal.expectedRevision, proposal.enabled)}>{saving === proposal.workflowId ? 'Applying…' : 'Apply proposed change'}<ArrowRight size={14} /></button>}</article>)}</div> : <p className="workflow-empty">No changes are proposed from the current activity.</p>}</section>
    </>}

  </>;
}
