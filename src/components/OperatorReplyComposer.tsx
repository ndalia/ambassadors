'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, createIdempotencyKey, errorMessage, getCustomerReplyResponse, isStaffPersona, sendCustomerReplyResponse } from '../lib/api-client';
import type { CustomerReplyResponse, CustomerReplyResponseWorkspace } from '../contracts';
import styles from './OperatorReplyComposer.module.css';

type Command = { text: string; expectedReplyVersion: number; idempotencyKey: string };
const statusNames: Record<CustomerReplyResponse['status'], string> = { queued: 'Queued', running: 'Sending', accepted: 'Accepted by Telegram', failed: 'Failed', skipped: 'Skipped', needs_attention: 'Needs attention' };
const reasonNames: Record<string, string> = {
  OPERATOR_REQUIRED: 'An Operator can send this support response.', RESPONSE_EXISTS: 'A response is already recorded for this incoming message.', SOURCE_UNAVAILABLE: 'The original customer message is no longer available for a threaded response.',
  CONTACT_CHANGED: 'The original Telegram connection has changed.', CONSENT_WITHDRAWN: 'The customer has withdrawn permission.', MESSAGING_DISABLED: 'The customer has turned messaging off.', TRANSPORT_DISABLED: 'Support responses are currently disabled.',
  PROVIDER_REJECTED: 'Telegram did not accept this response.', PROVIDER_OUTCOME_UNKNOWN: 'The send outcome is uncertain and needs operator review.',
  LEASE_EXPIRED_BEFORE_SEND: 'Delivery preparation was interrupted before sending. The saved response remains queued.', LEASE_EXPIRED_AFTER_RESERVATION: 'Delivery was interrupted after the send was reserved; its outcome needs review.',
};
function safeReason(code: string | null, fallback: string) { return code ? reasonNames[code] ?? fallback : fallback; }
function dateLabel(value: string | null) { if (!value) return 'Not recorded'; const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Time not reported' : date.toLocaleString(); }

export function OperatorReplyComposer({ replyId, customerId }: { replyId: string; customerId: string }) {
  const { persona } = useDemoSession();
  const [workspace, setWorkspace] = useState<CustomerReplyResponseWorkspace | null>(null);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<Command | null>(null);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const active = useRef(false);
  const busyRef = useRef(false);
  const sequence = useRef(0);
  const keys = useRef(new Map<string, string>());
  const scope = persona + ':' + customerId + ':' + replyId;
  const currentScope = useRef(scope); currentScope.current = scope;
  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona) || document.hidden || busyRef.current) return;
    const request = ++sequence.current;
    try {
      const result = await getCustomerReplyResponse(replyId);
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      if (result.data.replyId !== replyId || result.data.customerId !== customerId) throw new ApiError('INVALID_RESPONSE', 'The response status did not match this customer reply.');
      setWorkspace((previous) => ({ ...result.data, response: result.data.response ?? previous?.response ?? null })); setUnavailable(false); setReadError(null); setConflict(false);
      if (result.data.response) setSendError(null);
    } catch (reason) {
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') setUnavailable(true);
      else setReadError(errorMessage(reason));
    }
  }, [persona, replyId, customerId, scope]);
  useEffect(() => { active.current = true; busyRef.current = false; setWorkspace(null); setText(''); setPending(null); setBusy(false); setReadError(null); setSendError(null); setConflict(false); setUnavailable(false); void refresh(); return () => { active.current = false; sequence.current++; }; }, [refresh]);
  const polling = workspace !== null && !unavailable;
  useEffect(() => {
    if (!polling) return;
    const interval = window.setInterval(() => { void refresh(); }, 3000);
    return () => window.clearInterval(interval);
  }, [polling, refresh]);
  async function send(replay?: Command) {
    if (persona !== 'operator_demo' || busyRef.current || !workspace || workspace.response || (!replay && (!workspace.canRespond || pending || conflict || text.trim().length === 0 || text.length > 4096))) return;
    let command = replay;
    if (!command) {
      const signature = JSON.stringify([workspace.replyVersion, text]);
      let key = keys.current.get(signature); if (!key) { key = createIdempotencyKey('support-response'); keys.current.set(signature, key); }
      command = { text, expectedReplyVersion: workspace.replyVersion, idempotencyKey: key };
    }
    busyRef.current = true; sequence.current++; setBusy(true); setSendError(null);
    try {
      const result = await sendCustomerReplyResponse(replyId, command);
      if (!active.current || currentScope.current !== scope) return;
      if (result.data.replyId !== replyId || result.data.customerId !== customerId) throw new ApiError('INVALID_RESPONSE', 'The queued response did not match this customer reply.');
      setWorkspace((previous) => previous ? { ...previous, canRespond: false, response: result.data } : previous); setPending(null); setConflict(false);
    } catch (reason) {
      if (!active.current || currentScope.current !== scope) return;
      const uncertain = !(reason instanceof ApiError) || ['NETWORK_ERROR', 'INVALID_RESPONSE', 'HTTP_ERROR'].includes(reason.code);
      setPending(uncertain ? command : null); setConflict(reason instanceof ApiError && reason.code === 'CONFLICT');
      setSendError(uncertain ? 'The queue result is not confirmed. Check its status or recover this same request.' : reason instanceof ApiError && reason.code === 'CONFLICT' ? 'The reply or response state changed. Refresh response status before continuing.' : errorMessage(reason));
    } finally { if (active.current && currentScope.current === scope) { busyRef.current = false; setBusy(false); } }
  }
  if (!isStaffPersona(persona)) return null;
  const response = workspace?.response;
  const ready = persona === 'operator_demo' && workspace?.canRespond && !response && !pending && !busy && !conflict && text.trim().length > 0 && text.length <= 4096;
  return <section className={styles.section} aria-label="Operator support response"><header className={styles.heading}><div><div className="eyebrow">CONTINUE THE CONVERSATION</div><h3>Support response</h3><p>A personal response in the customer's Telegram thread.</p></div><button className="button button-secondary" type="button" disabled={busy} onClick={() => void refresh()}><RefreshCw size={13} />Refresh response status</button></header>
    {readError && <p className={styles.error} role="alert">{readError}</p>}{sendError && <p className={styles.error} role="alert">{sendError}</p>}
    {unavailable && !response ? <p className={styles.message}>Support responses are not available in this workspace.</p> : !workspace ? <p className={styles.message} role="status">{readError ? 'Response status is unavailable. Refresh to try again.' : 'Loading response status…'}</p> : response ? <article className={styles.record} aria-label="Recorded support response"><header><strong className={styles.status}>{statusNames[response.status]}</strong><span>By {response.createdBy === 'operator_demo' ? 'Operator' : response.createdBy}</span></header><blockquote>{response.text}</blockquote>{response.reasonCode && <p className={styles.message}>{safeReason(response.reasonCode, response.status === 'needs_attention' ? 'The send outcome needs review.' : 'This response could not complete under the current support messaging policy.')}</p>}{response.status === 'needs_attention' && <p className={styles.attention}>Check the recorded outcome before any further action. This response will not be sent again automatically.</p>}<dl><div><dt>Queued</dt><dd>{dateLabel(response.createdAt)}</dd></div><div><dt>Updated</dt><dd>{dateLabel(response.updatedAt)}</dd></div>{response.acceptedAt && <div><dt>Accepted</dt><dd>{dateLabel(response.acceptedAt)}</dd></div>}<div><dt>Response</dt><dd>{response.id}</dd></div></dl>{response.status === 'accepted' && <p className={styles.message}>Telegram accepted this response. Delivery or reading is not confirmed.</p>}</article> : <>
      {pending && <div className={styles.uncertain}><p>The original text and request are held until the enqueue outcome is confirmed. Recovery reuses that request and cannot create a second response.</p><button className="button button-secondary" type="button" disabled={busy} onClick={() => void send(pending)}>{busy ? 'Recovering request…' : 'Recover same request'}</button></div>}
      {persona === 'operator_demo' ? workspace.canRespond || pending ? <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void send(); }}><label>Reply in Telegram<textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={4096} required disabled={busy || Boolean(pending) || conflict} placeholder="Write a helpful support response for this customer." /></label><div className={styles.actions}><small>{text.length}/4096 · sends to this incoming message</small><button className="button button-primary" type="submit" disabled={!ready}><Send size={14} />{busy ? 'Queueing response…' : 'Send support response'}</button></div><p className={styles.message}>Sending does not resolve the incoming reply or change customer preferences.</p></form> : <p className={styles.message}>{safeReason(workspace.blockedReason, 'A response cannot be sent under the current support messaging policy.')}</p> : <p className={styles.message}>Read-only. An Operator can send a support response.</p>}
    </>}
  </section>;
}
