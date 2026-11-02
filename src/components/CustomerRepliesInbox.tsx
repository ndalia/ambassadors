'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { PageTitle } from './PageTitle';
import { ReplyContextPanel, replyContextKey, type ReplyContextOperation, type ReplyContextOperationUpdate } from './ReplyContextPanel';
import { OperatorReplyComposer } from './OperatorReplyComposer';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, createIdempotencyKey, errorMessage, getCustomerReplies, isStaffPersona, reviewCustomerReply } from '../lib/api-client';
import type { CustomerReply } from '../contracts';
import styles from './CustomerRepliesInbox.module.css';

type Review = { id: string; status: 'reviewed' | 'resolved'; notes: string; expectedVersion: number; idempotencyKey: string };
const sourceNames: Record<CustomerReply['source']['kind'], string> = { recommendation: 'Personal recommendation', product_card: 'Product card', order_confirmation: 'Order confirmation', recovery_offer: 'Shipment recovery offer', shipment_delay_update: 'Shipment delay update', operator_reply: 'Operator response', merchant_order_confirmation: 'Merchant purchase confirmation', merchant_shipment_delay_update: 'Merchant shipment update' };

export function CustomerRepliesInbox({ requestedReplyId, contextOperations, updateContextOperation }: { requestedReplyId?: string; contextOperations: Record<string, ReplyContextOperation | undefined>; updateContextOperation: (key: string, update: ReplyContextOperationUpdate) => void }) {
  const { authMode, persona, selectedCustomerId, customers, selectCustomer } = useDemoSession();
  const router = useRouter();
  const [replies, setReplies] = useState<CustomerReply[]>([]);
  const [contextReplyId, setContextReplyId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<CustomerReply['status']>('open');
  const [available, setAvailable] = useState<boolean | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Review | null>(null);
  const [conflict, setConflict] = useState(false);
  const [requestedMissing, setRequestedMissing] = useState(false);
  const requestedHandled = useRef(false);
  const active = useRef(false);
  const scope = persona + ':' + selectedCustomerId;
  const currentScope = useRef(scope); currentScope.current = scope;
  const sequence = useRef(0);
  const busyRef = useRef(false);
  const keys = useRef(new Map<string, string>());
  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona) || !selectedCustomerId || document.hidden || busyRef.current) return;
    const request = ++sequence.current;
    try {
      const response = await getCustomerReplies(selectedCustomerId);
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      setReplies(response.data.replies); setAvailable(true); setLoaded(true); setError(null); setConflict(false);
      if (requestedReplyId && !requestedHandled.current) {
        requestedHandled.current = true;
        const requested = response.data.replies.find((reply) => reply.id === requestedReplyId);
        if (requested) { setSelectedId(requested.id); setFilter(requested.status); setRequestedMissing(false); }
        else { setSelectedId(null); setRequestedMissing(true); setNotice('That reply was not found for the selected customer. Choose a reply from the inbox.'); }
      } else setSelectedId((id) => response.data.replies.some((reply) => reply.id === id) ? id : null);
    } catch (reason) {
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      setLoaded(true);
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') setAvailable(false);
      else { setAvailable(true); setError(errorMessage(reason)); }
    }
  }, [persona, selectedCustomerId, scope, requestedReplyId]);
  useEffect(() => { active.current = true; void refresh(); return () => { active.current = false; sequence.current++; }; }, [refresh]);
  useEffect(() => {
    if (available !== true || pending || conflict) return;
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    return () => window.clearInterval(interval);
  }, [available, pending, conflict, refresh]);

  const visible = replies.filter((reply) => reply.status === filter);
  const selected = requestedMissing ? undefined : visible.find((reply) => reply.id === selectedId) ?? visible[0];
  async function submit(status: Review['status'], retry?: Review) {
    if (persona !== 'operator_demo' || busyRef.current || (!retry && (pending || conflict || !selected || selected.status === 'resolved'))) return;
    const text = (selected && notes[selected.id] || '').trim();
    if (!retry && (text.length < 10 || text.length > 2000)) return;
    let operation = retry;
    if (!operation) {
      if (!selected) return;
      const signature = JSON.stringify([selected.id, selected.version, status, text]);
      let key = keys.current.get(signature); if (!key) { key = createIdempotencyKey('reply-review'); keys.current.set(signature, key); }
      operation = { id: selected.id, expectedVersion: selected.version, status, notes: text, idempotencyKey: key };
    }
    busyRef.current = true; sequence.current++; setBusy(true); setError(null); setNotice(null);
    try {
      const { id, ...input } = operation;
      const response = await reviewCustomerReply(id, input);
      if (!active.current || currentScope.current !== scope) return;
      setReplies((items) => items.map((reply) => reply.id === response.data.id ? response.data : reply));
      setPending(null); setConflict(false); setSelectedId(response.data.id); setFilter(response.data.status); setNotice('Reply ' + response.data.status + '. Your review is recorded.');
      setNotes((drafts) => ({ ...drafts, [response.data.id]: '' }));
    } catch (reason) {
      if (!active.current || currentScope.current !== scope) return;
      const unknown = !(reason instanceof ApiError) || ['NETWORK_ERROR', 'INVALID_RESPONSE', 'HTTP_ERROR'].includes(reason.code);
      setPending(unknown ? operation : null); setConflict(reason instanceof ApiError && reason.code === 'CONFLICT');
      setError(unknown ? 'The review outcome is not confirmed. Retry the same review to recover its saved result.' : errorMessage(reason));
    } finally { busyRef.current = false; if (active.current && currentScope.current === scope) setBusy(false); }
  }
  async function copyReply(reply: CustomerReply) {
    try { await navigator.clipboard.writeText(reply.text); if (active.current && currentScope.current === scope) setNotice('Reply copied. Review it before saving customer context.'); }
    catch { if (active.current && currentScope.current === scope) setError('Could not copy automatically. Select and copy the reply text.'); }
  }
  async function openContext(reply: CustomerReply) {
    setError(null);
    if (await selectCustomer(reply.customerId)) router.push('/customers');
    else if (active.current && currentScope.current === scope) setError('The customer context could not be opened.');
  }
  const customerName = customers.find((customer) => customer.id === selectedCustomerId)?.name ?? selectedCustomerId;
  const canReview = persona === 'operator_demo' && !busy && !pending && !conflict && (selected?.status === 'open' || selected?.status === 'reviewed');
  const notesReady = selected && (notes[selected.id] ?? '').trim().length >= 10 && (notes[selected.id] ?? '').trim().length <= 2000;
  return <>
    <PageTitle eyebrow="CUSTOMER REPLIES" title="Hear what happens next." description="Read customer replies in the context of the recommendation or order they answered. Review the response, then decide what should change." />
    {authMode !== 'supabase' && <p><a className="inline-link" href="/customer-replies/queue">View replies across all customers →</a></p>}
    {!isStaffPersona(persona) ? <p className="notice" role="status">Choose Operator or Manager under Role to view customer replies.</p> : available === false ? <p className={styles.empty}>Customer replies are not enabled in this workspace.</p> : <>
      <div className={styles.toolbar}><p>Telegram replies for <strong>{customerName}</strong></p><button className="button button-secondary" type="button" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} />Refresh replies</button></div>
      {error && <div className="error-banner" role="alert">{error}{conflict && <p>Refresh replies before making another review.</p>}</div>}{notice && <p className="success-text" role="status">{notice}</p>}
      {pending && <div className="notice"><p>The original review details are held until its outcome is confirmed.</p><button className="button button-secondary" type="button" disabled={busy} onClick={() => void submit(pending.status, pending)}>{busy ? 'Recovering review…' : 'Retry same review'}</button></div>}
      {!loaded && <p className="loading-state" role="status">Loading customer replies…</p>}
      {loaded && <div className={styles.layout}><section className="panel" aria-label="Reply inbox"><div className="eyebrow">INCOMING FROM TELEGRAM</div><h2>Customer replies</h2><div className="segmented" role="group" aria-label="Filter replies">{(['open', 'reviewed', 'resolved'] as const).map((status) => <button key={status} type="button" aria-pressed={filter === status} onClick={() => { setRequestedMissing(false); setFilter(status); setSelectedId(null); }}>{status[0].toUpperCase() + status.slice(1)} · {replies.filter((reply) => reply.status === status).length}</button>)}</div><div className={styles.list}>{visible.map((reply) => <button type="button" className={styles.item} key={reply.id} aria-pressed={selected?.id === reply.id} onClick={() => { setRequestedMissing(false); setSelectedId(reply.id); setNotice(null); }}><strong>{reply.customerName}</strong><span>{reply.text}</span><small>{sourceNames[reply.source.kind]} · {new Date(reply.receivedAt).toLocaleString()}</small></button>)}</div>{!visible.length && <p className="empty-state">No {filter} replies for this customer. In Telegram, use Reply on a message from your Ambassador. That message identifies the customer; a new unthreaded message is not assigned.</p>}</section>
        {selected && <section className={'panel ' + styles.detail} aria-label="Selected customer reply"><header><div><div className="eyebrow">{new Date(selected.receivedAt).toLocaleString()}</div><h2>{selected.customerName}</h2></div><span className={styles.status}>{selected.status}</span></header><blockquote className={styles.message}>{selected.text}</blockquote><div className={styles.source}><strong>In reply to · {sourceNames[selected.source.kind]}</strong><span>Matched to this customer's recorded outgoing message.</span><code>Receipt {selected.source.id}</code>{selected.source.referenceId && <code>Reference {selected.source.referenceId}</code>}</div><div className={styles.actions}><button className="button button-secondary" type="button" onClick={() => void copyReply(selected)}><Copy size={14} />Copy reply</button><button className="button button-secondary" type="button" onClick={() => void openContext(selected)}><ExternalLink size={14} />Open customer context</button><button className="button button-secondary" type="button" onClick={() => setContextReplyId(selected.id)}>{persona === 'operator_demo' ? 'Use reply in customer context' : 'View reply context'}</button></div><p className="muted-small">Copying or reviewing a reply does not change preferences or messaging permission. Use reply in customer context to review and save specific changes with this message as evidence.</p>
          {selected.reviewedAt && <div className={styles.audit}><strong>Last review · {selected.reviewedBy === 'operator_demo' ? 'Operator' : selected.reviewedBy}</strong><p>{selected.reviewNotes}</p><small>{new Date(selected.reviewedAt).toLocaleString()} · version {selected.version}</small></div>}
          {persona === 'operator_demo' && selected.status !== 'resolved' ? <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void submit('reviewed'); }}><label>Operator review notes<textarea value={notes[selected.id] ?? ''} onChange={(event) => setNotes((drafts) => ({ ...drafts, [selected.id]: event.target.value }))} minLength={10} maxLength={2000} required disabled={!canReview} placeholder="Record what the customer needs and what you reviewed." /></label><small>Record the outcome here. No message will be sent.</small><div className={styles.actions}><button className="button button-secondary" type="submit" disabled={!canReview || !notesReady}>{busy ? 'Saving review…' : 'Mark reviewed'}</button><button className="button button-primary" type="button" disabled={!canReview || !notesReady} onClick={() => void submit('resolved')}>Resolve reply</button></div></form> : <p className="muted-small">{selected.status === 'resolved' ? 'This reply is resolved. Its message and review remain in the record.' : 'Read-only. Switch to Operator to record a review.'}</p>}
          {contextReplyId === selected.id && <ReplyContextPanel key={'context:' + scope + ':' + selected.id} reply={selected} customerId={selectedCustomerId} operation={contextOperations[replyContextKey(selectedCustomerId, selected.id)]} updateOperation={(update) => updateContextOperation(replyContextKey(selectedCustomerId, selected.id), update)} />}
          {authMode !== 'supabase' && <OperatorReplyComposer key={scope + ':' + selected.id} replyId={selected.id} customerId={selected.customerId} />}
        </section>}
      </div>}
    </>}
  </>;
}
