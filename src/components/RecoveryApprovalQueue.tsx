'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, createIdempotencyKey, decideRecoveryOffer, errorMessage, getRecoveryCases, notifyWorkflowChanged, revokeRecoveryOffer } from '../lib/api-client';
import type { RecoveryCase, RecoveryOffer } from '../contracts';
import { productVisuals } from '../fixtures/product-visuals';
import styles from './RecoveryApprovalQueue.module.css';

export function recoveryReviewScope(offer: RecoveryOffer): string { return JSON.stringify([offer.id, offer.version, offer.status, offer.product.id, offer.catalogPriceCents, offer.priceCents, offer.expiresAt]); }
export function RecoveryApprovalQueue() {
  const { persona, workspaceRole } = useDemoSession();
  const [cases, setCases] = useState<RecoveryCase[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewed, setReviewed] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const alive = useRef(false);
  const currentPersona = useRef(persona); currentPersona.current = persona;
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!persona || document.hidden || busyRef.current) return;
    const request = ++sequence.current;
    try {
      const result = await getRecoveryCases();
      if (!alive.current || currentPersona.current !== persona || request !== sequence.current) return;
      setCases(result.data.cases); setAvailable(true); setError(null);
    } catch (reason) { if (alive.current && currentPersona.current === persona && request === sequence.current) { if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') setAvailable(false); else { setAvailable(true); setError(errorMessage(reason)); } } }
  }, [persona]);
  useEffect(() => {
    alive.current = true; setCases([]); setAvailable(null); void refresh();
    return () => { alive.current = false; sequence.current++; };
  }, [refresh]);
  useEffect(() => {
    if (available !== true) return;
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const changed = () => { void refresh(); };
    document.addEventListener('visibilitychange', changed);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', changed); };
  }, [available, refresh]);
  useEffect(() => {
    if (available !== null) return;
    const changed = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, [available, refresh]);
  async function decide(recoveryCase: RecoveryCase, decision: 'approve' | 'reject' | 'revoke') {
    const offer = recoveryCase.offer;
    if (!offer || workspaceRole !== 'manager' || !persona || busyRef.current || reviewed[offer.id] !== recoveryReviewScope(offer) || (notes[offer.id] ?? '').trim().length < 10) return;
    if (decision === 'revoke' ? offer.status !== 'approved' : offer.status !== 'proposed' || offer.proposedBy === persona) return;
    const reviewNotes = notes[offer.id].trim();
    if (reviewNotes.length > 2000) return;
    const actor = persona;
    const scope = JSON.stringify([offer.id, offer.version, decision, reviewNotes]);
    let idempotencyKey = keys.current.get(scope); if (!idempotencyKey) { idempotencyKey = createIdempotencyKey('recovery-review'); keys.current.set(scope, idempotencyKey); }
    busyRef.current = true; sequence.current++; setBusy(offer.id); setError(null); setNotice(null);
    try {
      const response = decision === 'revoke' ? await revokeRecoveryOffer(offer.id, { expectedVersion: offer.version, reviewNotes, idempotencyKey }) : await decideRecoveryOffer(offer.id, { decision, expectedVersion: offer.version, reviewNotes, idempotencyKey });
      if (!alive.current || currentPersona.current !== actor) return;
      setCases((value) => value.map((item) => item.id === response.data.recoveryCase.id ? response.data.recoveryCase : item));
      setReviewed((value) => ({ ...value, [offer.id]: undefined }));
      setNotice('Offer decision recorded: ' + (response.data.recoveryCase.offer?.status ?? response.data.recoveryCase.state) + '.'); notifyWorkflowChanged();
    } catch (reason) { if (alive.current && currentPersona.current === actor) setError(errorMessage(reason)); }
    finally { busyRef.current = false; if (alive.current && currentPersona.current === actor) setBusy(null); }
  }
  if (available !== true) return null;
  const pending = cases.filter((item) => item.offer && ['proposed', 'approved'].includes(item.offer.status));
  const awaitingCount = pending.filter(item => item.offer?.status === 'proposed').length;
  return <section className={styles.queue} aria-label="Shipment recovery reviews"><header className={styles.heading}><div><div className="eyebrow">GOODWILL OFFER REVIEW</div><h2>{awaitingCount} shipment recovery {awaitingCount === 1 ? 'offer' : 'offers'} awaiting review</h2><p>Approve a fixed one-item offer, or revoke an approved offer before redemption. A notification never grants purchase consent.</p></div><button className="button button-secondary" disabled={Boolean(busy)} onClick={() => void refresh()}>Refresh offers</button></header>
    {error && <p className={styles.error} role="alert">{error}</p>}{notice && <p className={styles.result} role="status">{notice}</p>}{!pending.length && <p>No proposed or approved recovery offers are recorded.</p>}
    {pending.map((item) => { const offer = item.offer!; const visual = productVisuals[offer.product.id]; const scope = recoveryReviewScope(offer); const canReview = workspaceRole === 'manager' && (offer.status === 'approved' || offer.proposedBy !== persona); const ready = canReview && !busy && reviewed[offer.id] === scope && (notes[offer.id] ?? '').trim().length >= 10 && (notes[offer.id] ?? '').trim().length <= 2000; return <article className={styles.card} key={offer.id}><div className={styles.product}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} loading="lazy" />}<div><small>{item.customerName} · {offer.status} · version {offer.version}</small><h3>{offer.product.name}</h3><p>Catalog ${(offer.catalogPriceCents / 100).toFixed(2)} · fixed {offer.discountPercent}% goodwill · quantity {offer.qty}</p><strong>Customer total ${(offer.priceCents / 100).toFixed(2)}</strong><small>Expires {new Date(offer.expiresAt).toLocaleString()}</small></div></div><div className={styles.evidence}><strong>ORIGINAL ORDER · {item.order.productName}</strong><p>{item.order.orderId} · reported by {item.reportedBy}</p><p>{item.delayEvidence}</p><p>Proposed by {offer.proposedBy}{offer.approvedBy ? ' · approved by ' + offer.approvedBy : ''}</p>{offer.reviewNotes && <p>Previous review: {offer.reviewNotes}</p>}</div>
      {canReview ? <form className={styles.form} onSubmit={(event) => { event.preventDefault(); if (ready) void decide(item, offer.status === 'approved' ? 'revoke' : 'approve'); }}><label>Manager review notes<textarea value={notes[offer.id] ?? ''} onChange={(event) => setNotes((value) => ({ ...value, [offer.id]: event.target.value }))} minLength={10} maxLength={2000} required disabled={Boolean(busy)} /></label><label className={styles.check}><input type="checkbox" checked={reviewed[offer.id] === scope} disabled={Boolean(busy)} onChange={(event) => setReviewed((value) => ({ ...value, [offer.id]: event.target.checked ? scope : undefined }))} /><span>I reviewed this item, total, evidence, and expiry. This is an additional purchase; the original order is not replaced or cancelled.</span></label><div className={styles.actions}>{offer.status === 'proposed' && <button className="button button-secondary" type="button" disabled={!ready} onClick={() => void decide(item, 'reject')}>Reject offer</button>}<button className="button button-primary" type="submit" disabled={!ready}>{busy === offer.id ? 'Recording decision…' : offer.status === 'approved' ? 'Revoke offer' : 'Approve offer'}</button></div></form> : <p>{workspaceRole === 'manager' ? 'The proposer cannot approve this offer. A different manager must review it.' : 'Read-only. A manager applies this decision.'}</p>}<a className="inline-link" href={'/workflows/recovery/' + encodeURIComponent(item.id)}>Inspect workflow detail →</a></article>; })}
  </section>;
}
