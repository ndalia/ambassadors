'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FulfillmentApproval, FulfillmentApprovalReceipt } from '../contracts';
import { ApiError, createIdempotencyKey, errorMessage } from '../lib/api-client';
import { approvePortalFulfillment, getPortalFulfillmentApprovals } from '../lib/client/portal-api';
import { fulfillmentBlockedReason } from '../lib/client/fulfillment-approval';
import { productVisuals } from '../fixtures/product-visuals';
import styles from './PortalFulfillmentApprovals.module.css';

type ApprovalCommand = { caseId: string; customerId: string; expectedConsentReference: string; approved: true; idempotencyKey: string; orderId: string; totalCents: number; productName: string; quantity: number };
function scopeOf(item: FulfillmentApproval) { return JSON.stringify([item.caseId, item.orderId, item.customerId, item.product.id, item.product.name, item.product.color, item.quantity, item.unitPriceCents, item.totalCents, item.location, item.consentReference, item.expiresAt, item.approvalStatus]); }
function dateLabel(value: string | null) { if (!value) return 'Not recorded'; const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Time not reported' : date.toLocaleString(); }

export function PortalFulfillmentApprovals({ customerId }: { customerId: string }) {
  const [cases, setCases] = useState<FulfillmentApproval[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [known, setKnown] = useState(false);
  const [checked, setChecked] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ApprovalCommand | null>(null);
  const [receipt, setReceipt] = useState<FulfillmentApprovalReceipt | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const active = useRef(false);
  const currentCustomer = useRef(customerId); currentCustomer.current = customerId;
  const sequence = useRef(0);
  const busyRef = useRef(false);
  const inFlight = useRef<{ customerId: string; request: number } | null>(null);
  const queuedRefresh = useRef<string | null>(null);
  const blocked = useRef(false);
  const disabled = useRef(false);
  const keys = useRef(new Map<string, string>());
  const anchors = useRef(new Map<string, HTMLElement>());
  const scrolled = useRef<string | null>(null);
  const refresh = useCallback(async (explicit = false): Promise<void> => {
    if (!active.current || currentCustomer.current !== customerId) return;
    if (explicit) blocked.current = false;
    if (inFlight.current) { if (explicit) queuedRefresh.current = customerId; return; }
    if (document.hidden || busyRef.current || blocked.current || disabled.current) return;
    queuedRefresh.current = null;
    const request = ++sequence.current; const owner = { customerId, request }; inFlight.current = owner;
    try {
      const result = await getPortalFulfillmentApprovals(customerId);
      if (!active.current || currentCustomer.current !== customerId || request !== sequence.current) return;
      setCases(result.cases); setAvailable(true); setKnown(true); setReadError(null); setNow(Date.now());
    } catch (reason) {
      if (!active.current || currentCustomer.current !== customerId || request !== sequence.current) return;
      setKnown(false);
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { disabled.current = true; setAvailable(false); }
      else { setAvailable(true); setReadError(errorMessage(reason)); if (reason instanceof ApiError && reason.code === 'UNAUTHORIZED') blocked.current = true; }
    } finally {
      if (inFlight.current === owner) {
        inFlight.current = null;
        if (active.current && currentCustomer.current === customerId && !busyRef.current && queuedRefresh.current === customerId) { queuedRefresh.current = null; void refresh(true); }
      }
    }
  }, [customerId]);
  useEffect(() => {
    active.current = true; blocked.current = false; disabled.current = false; busyRef.current = false; inFlight.current = null; queuedRefresh.current = null;
    setCases([]); setAvailable(null); setKnown(false); setChecked({}); setBusy(false); setReadError(null); setError(null); setPending(null); setReceipt(null); keys.current.clear(); scrolled.current = null;
    void refresh();
    const interval = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 5000);
    return () => { active.current = false; sequence.current++; window.clearInterval(interval); };
  }, [refresh]);
  useEffect(() => {
    const target = cases.find((item) => window.location.hash === '#fulfillment-' + encodeURIComponent(item.caseId));
    if (target && scrolled.current !== target.caseId) { anchors.current.get(target.caseId)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); scrolled.current = target.caseId; }
  }, [cases]);
  async function approve(item?: FulfillmentApproval, replay?: ApprovalCommand) {
    if (busyRef.current) return;
    let command = replay;
    if (!command) {
      if (!item || !known || pending || item.customerId !== customerId || !item.canApprove || item.approvalStatus !== 'expired' || !item.consentReference || checked[item.caseId] !== scopeOf(item)) return;
      const scope = scopeOf(item); let key = keys.current.get(scope); if (!key) { key = createIdempotencyKey('fulfillment-approval'); keys.current.set(scope, key); }
      command = { caseId: item.caseId, customerId, expectedConsentReference: item.consentReference, approved: true, idempotencyKey: key, orderId: item.orderId, totalCents: item.totalCents, productName: item.product.name, quantity: item.quantity };
    }
    if (command.customerId !== customerId) return;
    busyRef.current = true; sequence.current++; setBusy(true); setError(null); setKnown(false); setChecked({});
    let refreshAfter = false;
    try {
      const { caseId, customerId: actor, expectedConsentReference, approved, idempotencyKey } = command;
      const result = await approvePortalFulfillment(caseId, { customerId: actor, expectedConsentReference, approved, idempotencyKey });
      if (!active.current || currentCustomer.current !== customerId) return;
      if (result.orderId !== command.orderId || result.totalCents !== command.totalCents) throw new ApiError('INVALID_RESPONSE', 'The approval record did not match the existing order and total.');
      setReceipt(result); setPending(null); refreshAfter = true;
    } catch (reason) {
      if (!active.current || currentCustomer.current !== customerId) return;
      const uncertain = !(reason instanceof ApiError) || ['NETWORK_ERROR', 'INVALID_RESPONSE', 'HTTP_ERROR'].includes(reason.code);
      setPending(uncertain ? command : null); setError(uncertain ? 'The approval result is not confirmed. Recover the same request to check its original record.' : errorMessage(reason));
      refreshAfter = !uncertain;
    } finally { if (active.current && currentCustomer.current === customerId) { busyRef.current = false; setBusy(false); if (refreshAfter) void refresh(true); } }
  }
  if (available !== true && !receipt && !pending) return null;
  if (!cases.length && !readError && !error && !receipt && !pending) return null;
  return <section className={styles.panel} aria-label="Pending fulfillment approvals"><header className={styles.heading}><div><div className="shop-eyebrow">YOUR EXISTING REQUEST</div><h2>A quick confirmation for our team.</h2><p>Confirm the item, quantity and total again so our team can finish a pending store fulfillment. Your approval lasts 15 minutes.</p></div><button className={styles.refresh} type="button" disabled={busy} onClick={() => void refresh(true)}>Refresh approvals</button></header>
    {readError && <p className={styles.error} role="alert">{readError} Current approval status is not confirmed.</p>}{error && <p className={styles.error} role="alert">{error}</p>}
    {receipt && <div className={styles.record} role="status"><strong>Approval record saved · ${(receipt.totalCents / 100).toFixed(2)}</strong><p>This records your permission. It does not complete fulfillment or create another order.</p><details><summary>Approval record</summary><p>Record {receipt.id} · order {receipt.orderId}</p></details></div>}
    {pending && <div className={styles.pending}><strong>{pending.productName} · quantity {pending.quantity} · ${(pending.totalCents / 100).toFixed(2)}</strong><p>Your original approval request is held until its outcome is confirmed. Recovery reuses that request and does not extend its approval period.</p><button className={styles.recover} type="button" disabled={busy} onClick={() => void approve(undefined, pending)}>{busy ? 'Recovering approval…' : 'Recover approval record'}</button></div>}
    {cases.map((item) => { const scope = scopeOf(item); const visual = productVisuals[item.product.id]; const activeApproval = item.approvalStatus === 'active' && Boolean(item.expiresAt) && Date.parse(item.expiresAt!) > now; const canApprove = known && item.canApprove && item.approvalStatus === 'expired' && Boolean(item.consentReference) && !busy && !pending; return <article className={styles.card} key={item.caseId} id={'fulfillment-' + item.caseId} ref={(node) => { if (node) anchors.current.set(item.caseId, node); else anchors.current.delete(item.caseId); }}><div className={styles.photo}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" />}</div><div className={styles.copy}><h3>{item.product.name}</h3><p>{item.product.color} · quantity {item.quantity} · {item.location}</p><div className={styles.amount}><strong>${(item.totalCents / 100).toFixed(2)}</strong><span>Existing order total</span></div>{known && activeApproval ? <p className={styles.status}>{item.blockedReason && item.blockedReason !== 'ACTIVE_APPROVAL' ? 'Your approval remains active, but fulfillment is blocked.' : 'Current approval is active until ' + dateLabel(item.expiresAt) + '. Fulfillment is still with our team.'}</p> : !known ? <p className={styles.status}>Approval status is not confirmed. Refresh before approving.</p> : item.approvalStatus === 'active' ? <p className={styles.status}>The approval period has ended. Refresh to check this request.</p> : <><p className={styles.status}>{item.approvalStatus === 'expired' ? 'Your earlier approval has expired.' : item.approvalStatus === 'missing' ? 'This request needs a team review before approval.' : 'Approval status is not confirmed.'}</p></>}{item.blockedReason && item.blockedReason !== 'ACTIVE_APPROVAL' && <p>{fulfillmentBlockedReason(item.blockedReason)}</p>}{item.approvalStatus === 'expired' && <><label className={styles.check}><input type="checkbox" checked={checked[item.caseId] === scope} disabled={!canApprove} onChange={(event) => setChecked((values) => ({ ...values, [item.caseId]: event.target.checked ? scope : undefined }))} /><span>I approve fulfillment of this existing {item.product.name} request, quantity {item.quantity}, for ${(item.totalCents / 100).toFixed(2)}.</span></label><button className={styles.approve} type="button" disabled={!canApprove || checked[item.caseId] !== scope} onClick={() => void approve(item)}>{busy ? 'Recording approval…' : 'Approve existing request'}</button></>}<p className={styles.note}>Only the item, quantity and total shown are covered. Our team completes fulfillment separately.</p></div></article>; })}
  </section>;
}
