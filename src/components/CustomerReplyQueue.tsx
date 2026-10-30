'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { CustomerReply } from '../contracts';
import { getCustomerReplies, isStaffPersona } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import { PageTitle } from './PageTitle';
import styles from './CustomerReplyQueue.module.css';

type Filter = 'unresolved' | CustomerReply['status'] | 'all';
const sourceNames: Record<CustomerReply['source']['kind'], string> = { recommendation: 'Personal recommendation', product_card: 'Product card', order_confirmation: 'Order confirmation', recovery_offer: 'Shipment recovery offer', shipment_delay_update: 'Shipment delay update', operator_reply: 'Operator response', merchant_order_confirmation: 'Merchant purchase confirmation', merchant_shipment_delay_update: 'Merchant shipment update' };
const labels: Record<Filter, string> = { unresolved: 'Unresolved', open: 'Open', reviewed: 'Reviewed', resolved: 'Resolved', all: 'All replies' };
export function CustomerReplyQueue() {
  const { persona, workspaceRole } = useDemoSession();
  return <><PageTitle eyebrow="CUSTOMER REPLIES" title="Replies across your customers." description="Find unresolved conversations, then open the customer's inbox to review the original context." />{isStaffPersona(persona) ? <QueueSession key={persona + ':' + workspaceRole} /> : <p className="notice" role="status">Choose Operator or Manager to view the reply queue.</p>}</>;
}
function QueueSession() {
  const { selectCustomer } = useDemoSession();
  const router = useRouter();
  const scopeGeneration = useRef(0);
  const openingRef = useRef(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState(false);
  const [snapshot, setSnapshot] = useState<{ replies: CustomerReply[]; readAt: string } | null>(null);
  const [filter, setFilter] = useState<Filter>('unresolved');
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    let active = true;
    scopeGeneration.current++;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true; setLoading(true);
      try {
        const result = await getCustomerReplies();
        const replies = result.data?.replies;
        if (!Array.isArray(replies) || replies.some((reply) => !reply || !['open', 'reviewed', 'resolved'].includes(reply.status) || typeof reply.id !== 'string' || !reply.id || typeof reply.customerId !== 'string' || !reply.customerId || typeof reply.customerName !== 'string' || typeof reply.text !== 'string' || !reply.source || !Object.hasOwn(sourceNames, reply.source.kind) || typeof reply.receivedAt !== 'string' || !Number.isFinite(Date.parse(reply.receivedAt))) || new Set(replies.map((reply) => reply.id)).size !== replies.length) throw new Error('Unreadable reply queue.');
        if (active) { setSnapshot({ replies, readAt: new Date().toISOString() }); setFailed(false); }
      } catch { if (active) setFailed(true); }
      finally { pending = false; if (active) setLoading(false); }
    }
    refreshRef.current = refresh;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; scopeGeneration.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, []);
  function replyHref(reply: CustomerReply) { return '/customer-replies?' + new URLSearchParams({ customerId: reply.customerId, replyId: reply.id }).toString(); }
  async function openReply(reply: CustomerReply) {
    if (openingRef.current) return;
    openingRef.current = true; setOpening(reply.id); setOpenError(false);
    const generation = scopeGeneration.current;
    try {
      const selected = await selectCustomer(reply.customerId);
      if (generation !== scopeGeneration.current) return;
      if (selected) router.push(replyHref(reply)); else setOpenError(true);
    } catch { if (generation === scopeGeneration.current) setOpenError(true); }
    finally { openingRef.current = false; if (generation === scopeGeneration.current) setOpening(null); }
  }
  function navigate(event: MouseEvent<HTMLAnchorElement>, reply: CustomerReply) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); void openReply(reply);
  }
  const replies = snapshot?.replies ?? [];
  const counts = { open: replies.filter((reply) => reply.status === 'open').length, reviewed: replies.filter((reply) => reply.status === 'reviewed').length, resolved: replies.filter((reply) => reply.status === 'resolved').length, unresolved: replies.filter((reply) => reply.status !== 'resolved').length, all: replies.length };
  const visible = replies.filter((reply) => filter === 'all' || (filter === 'unresolved' ? reply.status !== 'resolved' : reply.status === filter));
  return <section className={styles.panel} aria-label="All-customer reply queue"><header className={styles.heading}><div><h2>All-customer reply queue</h2><p>Read-only discovery. Review, response, and context changes stay in each customer's inbox.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refreshRef.current()}>{loading ? 'Refreshing queue…' : 'Refresh queue'}</button></header><p className={styles.note}><a className="inline-link" href="/customer-replies">Open selected customer inbox →</a></p>
    {openError && <p className="error-banner" role="alert">This customer's inbox could not be opened. Try the reply link again.</p>}
    {failed && <p className="error-banner" role="alert">The reply queue is unavailable.{snapshot ? ' Showing a historical snapshot; counts and statuses may have changed.' : ' No verified reply snapshot or counts are available.'}</p>}
    {!snapshot && !failed && <p role="status">Loading replies across all customers…</p>}
    {snapshot && <><p className={styles.note}>{failed ? 'Historical snapshot' : 'Complete all-customer snapshot'} · last successful read <time dateTime={snapshot.readAt}>{new Date(snapshot.readAt).toLocaleString()}</time>. Unresolved includes open and reviewed replies.</p><div className={styles.filters} role="group" aria-label="Reply status filters">{(['unresolved', 'open', 'reviewed', 'resolved', 'all'] as const).map((status) => <button type="button" className="button button-secondary" key={status} aria-pressed={filter === status} onClick={() => setFilter(status)}>{labels[status]} · {counts[status]}</button>)}</div><p className={styles.note} role="status">Showing {visible.length} {labels[filter].toLowerCase()} of {replies.length} total replies.</p>{visible.length ? <ul className={styles.list}>{visible.map((reply) => <li key={reply.id}><header><h3>{reply.customerName}</h3><span className={styles.status}>{labels[reply.status]}</span></header><p className={styles.message}>{reply.text}</p><p className={styles.note}>{sourceNames[reply.source.kind]} · <time dateTime={reply.receivedAt}>{new Date(reply.receivedAt).toLocaleString()}</time></p><a className="inline-link" href={replyHref(reply)} onClick={(event) => navigate(event, reply)} aria-disabled={Boolean(opening)}>{opening === reply.id ? 'Opening reply…' : 'Open reply for ' + reply.customerName + ' →'}</a></li>)}</ul> : <p className={styles.empty}>{replies.length ? 'No replies match this status filter.' : 'No customer replies are recorded in this workspace.'}</p>}</>}
  </section>;
}
