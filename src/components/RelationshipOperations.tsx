'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, errorMessage, getRelationshipOutcomes, isStaffPersona } from '../lib/api-client';
import type { RelationshipAttentionItem, RelationshipOutcomes } from '../contracts';
import styles from './RelationshipOperations.module.css';

const titles = { incoming_reply: 'Customer reply awaiting review', operator_response: 'Support response needs attention', recovery_offer: 'Recovery offer awaiting approval', fulfillment_case: 'Fulfillment case needs an Operator' };
const reasonNames: Record<string, string> = { PROVIDER_OUTCOME_UNKNOWN: 'Send outcome needs review', LEASE_EXPIRED_AFTER_RESERVATION: 'Send was interrupted after reservation', PROVIDER_REJECTED: 'Telegram rejected the response', CONTACT_CHANGED: 'Original Telegram connection changed', CONSENT_WITHDRAWN: 'Customer permission was withdrawn', MESSAGING_DISABLED: 'Customer messaging is off', TRANSPORT_DISABLED: 'Support sending is disabled' };
function dateLabel(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Time not reported' : date.toLocaleString(); }
function ageLabel(value: string, asOf: string) { const minutes = Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(value)) / 60000)); return !Number.isFinite(minutes) ? 'Time not reported' : minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} hr` : `${Math.floor(minutes / 1440)} d`; }

export function RelationshipOperations() {
  const { authMode, persona, selectCustomer } = useDemoSession();
  const router = useRouter();
  const [outcomes, setOutcomes] = useState<RelationshipOutcomes | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const active = useRef(false);
  const currentPersona = useRef(persona); currentPersona.current = persona;
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona) || document.hidden || inFlight.current) return;
    inFlight.current = true; const request = ++sequence.current; setLoading(true);
    try {
      const result = await getRelationshipOutcomes();
      if (!active.current || currentPersona.current !== persona || request !== sequence.current) return;
      setOutcomes(result.data); setError(null);
    } catch (reason) { if (active.current && currentPersona.current === persona && request === sequence.current) setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Relationship outcomes are not configured for this workspace.' : errorMessage(reason)); }
    finally { inFlight.current = false; if (active.current && currentPersona.current === persona && request === sequence.current) setLoading(false); }
  }, [persona]);
  useEffect(() => {
    active.current = true; void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    return () => { active.current = false; sequence.current++; window.clearInterval(interval); };
  }, [refresh]);
  async function openItem(item: RelationshipAttentionItem) {
    if (opening) return;
    setOpening(item.id); setActionError(null);
    try {
      const selected = await selectCustomer(item.customerId);
      if (!active.current || currentPersona.current !== persona) return;
      if (!selected) { setActionError('This customer could not be opened.'); return; }
      if (item.kind === 'recovery_offer') router.push('/approvals');
      else if (item.kind === 'fulfillment_case') router.push('/operator?' + new URLSearchParams({ caseId: item.referenceId }).toString());
      else { const replyId = item.kind === 'operator_response' ? item.referenceId : item.id; router.push('/customer-replies?' + new URLSearchParams({ customerId: item.customerId, replyId }).toString()); }
    } catch (reason) { if (active.current && currentPersona.current === persona) setActionError(errorMessage(reason)); }
    finally { if (active.current && currentPersona.current === persona) setOpening(null); }
  }
  if (!isStaffPersona(persona)) return null;
  return <section className={styles.panel} aria-label="Relationship operations"><header className={styles.heading}><div><div className="eyebrow">SALES · MARKETING · SUPPORT</div><h2>Relationship operations</h2><p>Recorded outcomes in the last 24 hours, with current work kept separate.</p>{authMode !== 'supabase' && <a className="inline-link" href="/customer-replies/queue">View all-customer reply queue →</a>}</div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={14} />Refresh outcomes</button></header>
    {error && <p className={styles.error} role="alert">{error}{outcomes ? ' The last successful snapshot remains below.' : ' Counts are unavailable.'}</p>}{actionError && <p className={styles.error} role="alert">{actionError}</p>}
    {!outcomes ? <p className={styles.empty} role="status">{loading ? 'Loading recorded relationship outcomes…' : 'No verified snapshot is available.'}</p> : <>
      <p className={styles.note}>Snapshot {dateLabel(outcomes.asOf)} · since {dateLabel(outcomes.windowStart)}</p><div className={styles.columns}><section className={styles.sales}><h3>Sales · last 24 hours</h3><dl><div><dt>Completed orders</dt><dd>{outcomes.sales.completedOrders}</dd></div></dl></section><section><h3>Marketing · last 24 hours</h3><dl><div><dt>Promotions accepted</dt><dd>{outcomes.marketing.promotionsAccepted}</dd></div><div><dt>Follow-ups accepted</dt><dd>{outcomes.marketing.followupsAccepted}</dd></div></dl></section><section><h3>Support · last 24 hours</h3><dl><div><dt>Customer replies received</dt><dd>{outcomes.support.repliesReceived}</dd></div><div><dt>Customer replies resolved</dt><dd>{outcomes.support.repliesResolved}</dd></div><div><dt>Operator responses accepted</dt><dd>{outcomes.support.operatorRepliesAccepted}</dd></div><div><dt>Recovery purchases completed</dt><dd>{outcomes.support.recoveryPurchasesCompleted}</dd></div></dl></section></div><p className={styles.note}>Recovery purchases are also included in completed orders. Message counts reflect provider acceptance, not delivery or reading.</p>
      <h3 className={styles.sectionTitle}>Current backlog</h3><p className={styles.note}>Includes older work that is still open.</p><dl className={styles.backlog}><div><dt>Open fulfillment cases</dt><dd>{outcomes.backlog.fulfillmentCases}</dd></div><div><dt>Unresolved replies</dt><dd>{outcomes.backlog.unresolvedReplies}</dd></div><div><dt>Responses queued or sending</dt><dd>{outcomes.backlog.pendingResponses}</dd></div><div><dt>Response outcomes needing review</dt><dd>{outcomes.backlog.responseAttention}</dd></div><div><dt>Reviewed · send outcome still unknown</dt><dd>{outcomes.backlog.acknowledgedResponseUncertainty}</dd></div><div><dt>Recovery approvals pending</dt><dd>{outcomes.backlog.pendingRecoveryApprovals}</dd></div></dl>
      <h3 className={styles.sectionTitle}>Needs attention</h3>{outcomes.attention.length ? <ul className={styles.attention}>{outcomes.attention.slice(0, 5).map((item) => <li key={item.kind + ':' + item.id}><div><strong>{item.customerName} · {titles[item.kind]}</strong><span>{item.reasonCode ? reasonNames[item.reasonCode] ?? 'Review the saved outcome before continuing.' : item.status === 'reviewed' ? 'Reviewed · awaiting resolution' : item.kind === 'recovery_offer' ? 'Manager decision required' : item.kind === 'fulfillment_case' ? item.status === 'in_progress' ? 'Fulfillment in progress' : 'Operator fulfillment required' : 'Open customer reply'}</span><small>{ageLabel(item.createdAt, outcomes.asOf)} · {dateLabel(item.createdAt)}</small></div>{(authMode !== 'supabase' || item.kind === 'recovery_offer' || item.kind === 'fulfillment_case' || item.kind === 'incoming_reply') && <button className="button button-secondary" type="button" disabled={Boolean(opening)} onClick={() => void openItem(item)}>{opening === item.id ? 'Opening…' : item.kind === 'recovery_offer' ? 'Review offer' : item.kind === 'operator_response' ? 'Review response' : item.kind === 'fulfillment_case' ? 'Open case' : 'Open reply'}<ArrowRight size={13} /></button>}</li>)}</ul> : <p className={styles.empty}>No attention items are recorded.</p>}
    </>}
  </section>;
}
