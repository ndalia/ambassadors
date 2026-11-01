'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, errorMessage, getZapierCustomerSource, isStaffPersona } from '../lib/api-client';
import type { Customer, ZapierCustomerSource as Source, ZapierCustomerUpdateReceipt } from '../contracts';
import styles from './ZapierCustomerSource.module.css';

const fieldNames = { preferredStyles: 'Preferred styles', preferredColors: 'Preferred colors', size: 'Size', budgetCents: 'Budget', beauty: 'Skincare preferences' };
const reasons: Record<NonNullable<ZapierCustomerUpdateReceipt['reason']>, string> = {
  SOURCE_EVENT_NOT_NEWER: 'This source update is not newer than the last applied source event.',
  REVISION_MISMATCH: 'Customer context changed after the revision used by this event.',
  CONTEXT_CHANGED_AFTER_EVENT: 'A newer customer context edit takes precedence over this source event.',
  EVENT_TIME_IN_FUTURE: 'The source timestamp is in the future.',
};
const outcomeNames = { applied: 'Applied', ignored_stale: 'Ignored stale update', conflict: 'Conflict' };

export function ZapierCustomerSource({ customer }: { customer: Customer }) {
  const { persona } = useDemoSession();
  const [source, setSource] = useState<Source | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef(false);
  const sequence = useRef(0);
  const scope = persona + ':' + customer.id;
  const currentScope = useRef(scope); currentScope.current = scope;
  const refresh = useCallback(async () => {
    if (!isStaffPersona(persona) || document.hidden) return;
    const request = ++sequence.current; setLoading(true);
    try {
      const response = await getZapierCustomerSource(customer.id);
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      setSource(response.data); setUnavailable(false); setError(null);
    } catch (reason) {
      if (!active.current || currentScope.current !== scope || request !== sequence.current) return;
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { setUnavailable(true); setSource(null); setError(null); }
      else setError(errorMessage(reason));
    } finally { if (active.current && currentScope.current === scope && request === sequence.current) setLoading(false); }
  }, [customer.id, persona, scope]);
  useEffect(() => {
    active.current = true; setSource(null); setUnavailable(false); setError(null); setNotice(null); void refresh();
    return () => { active.current = false; sequence.current++; };
  }, [refresh]);
  const polling = source !== null && !unavailable;
  useEffect(() => {
    if (!polling) return;
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    return () => window.clearInterval(interval);
  }, [polling, refresh]);
  async function copy(text: string, label: string) {
    try { await navigator.clipboard.writeText(text); if (active.current && currentScope.current === scope) setNotice(label + ' copied.'); }
    catch { if (active.current && currentScope.current === scope) setError('Could not copy automatically. Select and copy the displayed text.'); }
  }
  if (!isStaffPersona(persona)) return null;
  const current = source?.customerId === customer.id ? source : null;
  const sample = current ? JSON.stringify({ eventId: '<stable source event ID>', customerId: current.customerId, occurredAt: '<source updated_at with timezone>', expectedRevision: current.revision, patch: customer.beauty ? { beauty: { routineInterests: customer.beauty.routineInterests, productPreferences: customer.beauty.productPreferences }, budgetCents: customer.budgetCents } : { preferredStyles: customer.preferredStyles, preferredColors: customer.preferredColors, size: customer.size, budgetCents: customer.budgetCents } }, null, 2) : '';
  return <section className={styles.panel} aria-label="Zapier customer source"><header className={styles.heading}><div><div className="eyebrow">CUSTOMER DATA SOURCE</div><h2>Updates from Zapier</h2><p>Source preferences update this customer's context and next recommendations.</p></div><button className="button button-secondary" type="button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={13} />Refresh source</button></header>
    {error && <p className="error-text" role="alert">{error}</p>}{notice && <p className={styles.result} role="status">{notice}</p>}
    {unavailable ? <p className={styles.empty}>Zapier customer updates are not enabled in this workspace.</p> : !current ? <p className={styles.empty} role="status">{loading ? 'Loading source status…' : 'Source status is unavailable.'}</p> : <>
      <div className={styles.status}><span className={styles.badge}>{current.enabled ? current.configured ? 'Adapter ready' : 'Token required' : 'Adapter disabled'}</span><span>Current context revision {current.revision}</span></div>
      {persona === 'manager_demo' && <details className={styles.setup}><summary>Zapier setup and customer mapping</summary><dl><div><dt>Update endpoint · POST</dt><dd><code>{current.endpoint}</code></dd></div><div><dt>Read current revision · GET</dt><dd><code>{current.revisionEndpoint}</code></dd></div><div><dt>Authentication</dt><dd>Bearer token · {current.configured ? 'configured on the server' : 'not configured'}</dd></div><div><dt>Customer mapping ID</dt><dd><code>{current.customerId}</code></dd></div></dl><div className={styles.actions}><button className="button button-secondary" type="button" onClick={() => void copy(current.customerId, 'Customer mapping ID')}><Copy size={13} />Copy customer ID</button></div><p>Use an authenticated, reachable server URL in Zapier. Read the current revision before submitting an update.</p><p>Map <code>occurredAt</code> to the source record's <code>updated_at</code> with a timezone, rather than the time the Zap runs. Use a stable source event ID. Replace the source placeholders and map each patch field to fresh source values; this sample uses the profile loaded in the editor.</p><pre className={styles.sample} aria-label="Zapier sample JSON">{sample}</pre><button className="button button-secondary" type="button" onClick={() => void copy(sample, 'Sample JSON')}><Copy size={13} />Copy sample JSON</button><p>{customer.beauty ? 'Only routine interests, product preferences and budget are shown in this template. Benefit eligibility is managed separately by the brand.' : 'Only preferred styles, preferred colors, size and budget can change through this connection.'}</p></details>}
      <div className={styles.receipts}><h3>Recent customer updates</h3>{current.receipts.length ? current.receipts.map((receipt) => <article className={styles.receipt} key={receipt.id}><header><strong>{outcomeNames[receipt.status]}</strong><span>{new Date(receipt.receivedAt).toLocaleString()}</span></header><p>Event <code>{receipt.eventId}</code></p>{receipt.reason && <p className={receipt.status === 'conflict' ? styles.conflict : undefined}>{reasons[receipt.reason]}</p>}<dl><div><dt>Applied fields</dt><dd>{receipt.appliedFields.length ? receipt.appliedFields.map((field) => fieldNames[field]).join(', ') : 'None'}</dd></div><div><dt>Context revision</dt><dd>{receipt.revision} · event expected {receipt.expectedRevision}</dd></div><div><dt>Source updated</dt><dd>{new Date(receipt.occurredAt).toLocaleString()}</dd></div>{receipt.appliedAt && <div><dt>Applied</dt><dd>{new Date(receipt.appliedAt).toLocaleString()}</dd></div>}</dl>{receipt.status === 'conflict' && <p className={styles.conflict}>Review the current customer context and reconcile this event explicitly. Do not automatically retry it against a newer revision.</p>}</article>) : <p className={styles.empty}>No source events have been recorded for {customer.name.split(' ')[0]}.</p>}</div><Link className="inline-link" href={'/customers/' + encodeURIComponent(current.customerId)}>View current relationship and recommendations →</Link><p className={styles.empty}>Incoming updates do not replace unsaved changes in this editor.</p>
    </>}
  </section>;
}
