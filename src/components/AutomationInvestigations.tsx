'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationReviewFilter, AutomationReviewItem, AutomationReviewList, AutomationReviewReceipt, AutomationReviewPhase } from '../contracts';
import { acknowledgeAutomationReview, ApiError, createIdempotencyKey, errorMessage, getAutomationReview, getAutomationReviews, isStaffPersona, isUncertainMutationError } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import { workflowName } from '../lib/client/workflow-jobs';
import styles from './AutomationInvestigations.module.css';

type Command = { expectedSourceVersion: number; expectedReviewVersion: 0; notes: string; idempotencyKey: string };
type JournalEntry = { draft: string; pending: Command | null; receipt: AutomationReviewReceipt | null; error: string | null; conflict: boolean };
type Journal = Record<string, JournalEntry>;
const emptyEntry: JournalEntry = { draft: '', pending: null, receipt: null, error: null, conflict: false };
const identity = (item: Pick<AutomationReviewItem, 'sourceKind' | 'sourceId' | 'customerId'>) => JSON.stringify([item.sourceKind, item.sourceId, item.customerId]);
const reviewIdentity = (item: Pick<AutomationReviewItem, 'sourceKind' | 'sourceId' | 'customerId' | 'reviewPhase'>) => identity(item) + ':' + item.reviewPhase;
const phaseNames: Record<AutomationReviewPhase, string> = { preparing: 'Preparation', reasoning: 'Reasoning', delivery: 'Delivery' };
const sourceNames = { purchase_workflow: 'Checkout workflow', telegram_refresh: 'Telegram refresh', merchant_notification: 'Store purchase', manual_experience: 'Manual experience' };
const workflowNames = { purchase_confirmation: workflowName('purchase_confirmation'), personalized_followup: workflowName('personalized_followup'), shipment_recovery_offer: workflowName('shipment_recovery_offer'), shipment_delay_update: workflowName('shipment_delay_update'), recommendation_refresh: 'Fresh recommendations', customer_experience: 'Customer experience' };
const sourceName = (item: AutomationReviewItem) => item.workflowId === 'shipment_delay_update' ? item.sourceKind === 'merchant_notification' ? 'Merchant shipment update' : 'Shipment report workflow' : sourceNames[item.sourceKind];
const reasons: Record<string, string> = { CONTACT_UNBOUND: 'No verified Telegram chat was available for this workflow.', CONTACT_POLICY: 'The customer’s message preferences excluded this workflow when the purchase completed.', PROVIDER_OUTCOME_UNKNOWN: 'The provider outcome is uncertain.', LEASE_EXPIRED_AFTER_RESERVATION: 'Processing stopped after a provider action was reserved.', REASONING_FAILED: 'Personalized reasoning did not complete.', DELIVERY_FAILED: 'Complete message acceptance is not confirmed.', INTERNAL_ERROR: 'Processing needs investigation.', CONTACT_CHANGED: 'The customer chat changed.', CONSENT_REQUIRED: 'Customer permission is required.', PROMOTIONS_DISABLED: 'This customer wants order updates only.', MESSAGING_DISABLED: 'This customer has turned off messages.', REQUEST_EXPIRED: 'The notification window expired.', TRANSPORT_DISABLED: 'Message sending is disabled.', WORKFLOW_DISABLED: 'This workflow is disabled.', PROVIDER_REJECTED: 'The provider rejected the message.' };
const dateLabel = (value: string | null) => !value || Number.isNaN(Date.parse(value)) ? 'Time not reported' : new Date(value).toLocaleString();
export function automationOutcomeLabel(item: AutomationReviewItem): string {
  if (item.effectiveOutcome === 'accepted') return 'Accepted by Telegram';
  if (item.effectiveOutcome === 'failed') return 'Execution failure confirmed';
  if (item.state === 'accepted') return 'Recorded accepted · verification unavailable';
  if (item.state === 'failed') return 'Recorded failed · complete outcome unconfirmed';
  if (item.state === 'needs_attention') return item.review.status === 'acknowledged' ? 'Manager reviewed · outcome still unknown' : 'Needs investigation · outcome unknown';
  return { queued: 'Queued', running: 'Processing', skipped: 'Skipped', cancelled: 'Cancelled' }[item.state] ?? 'Outcome unconfirmed';
}
export function AutomationInvestigations() {
  const { persona, selectedCustomerId, busy: switching } = useDemoSession();
  const [allCustomers, setAllCustomers] = useState(false);
  const [filter, setFilter] = useState<AutomationReviewFilter>('unreviewed');
  const [journal, setJournal] = useState<Journal>({});
  const updateEntry = useCallback((key: string, patch: Partial<JournalEntry>) => setJournal((current) => ({ ...current, [key]: { ...(current[key] ?? emptyEntry), ...patch } })), []);
  if (!isStaffPersona(persona)) return null;
  const customerId = allCustomers ? undefined : selectedCustomerId || undefined;
  return <section className={styles.panel} aria-label="Automation investigations"><header className={styles.heading}><div><div className="eyebrow">AUTOMATION OVERSIGHT</div><h2>Investigations</h2><p>Review uncertain workflow outcomes. Manager acknowledgment records an investigation without changing execution.</p></div><label>Customer scope<select aria-label="Investigation customer scope" value={allCustomers ? 'all' : 'selected'} onChange={(event) => setAllCustomers(event.target.value === 'all')}><option value="selected">Selected customer</option><option value="all">All customers</option></select></label></header>
    {!allCustomers && !selectedCustomerId ? <p className={styles.note}>Choose a customer to review their automation activity.</p> : <InvestigationSession key={JSON.stringify([persona, customerId, filter])} customerId={customerId} manager={persona === 'manager_demo' && !switching} filter={filter} onFilter={setFilter} journal={journal} updateEntry={updateEntry} />}
  </section>;
}
function InvestigationSession({ customerId, manager, filter, onFilter, journal, updateEntry }: { customerId?: string; manager: boolean; filter: AutomationReviewFilter; onFilter: (value: AutomationReviewFilter) => void; journal: Journal; updateEntry: (key: string, patch: Partial<JournalEntry>) => void }) {
  const [list, setList] = useState<AutomationReviewList | null>(null);
  const [selected, setSelected] = useState<AutomationReviewItem | null>(null);
  const [detail, setDetail] = useState<AutomationReviewItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const alive = useRef(false); const inFlight = useRef(false); const queued = useRef(false); const busy = useRef(false); const sequence = useRef(0);
  const currentSelection = useRef(selected); currentSelection.current = selected;
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  const refresh = useCallback(async (explicit = false) => {
    if (document.hidden || inFlight.current || busy.current) { if (explicit) queued.current = true; return; }
    inFlight.current = true; queued.current = false; const request = ++sequence.current; const target = currentSelection.current; setLoading(true);
    try {
      const results = await Promise.allSettled([getAutomationReviews(customerId, filter), target ? getAutomationReview(target.sourceKind, target.sourceId) : Promise.resolve(null)]);
      if (!alive.current || request !== sequence.current) return;
      if (results[0].status === 'fulfilled') { setList(results[0].value.data); setError(null); } else setError(errorMessage(results[0].reason));
      if (target && currentSelection.current && identity(target) === identity(currentSelection.current)) {
        const result = results[1];
        if (result.status === 'fulfilled' && result.value) {
          if (result.value.data.customerId !== target.customerId || (customerId && result.value.data.customerId !== customerId)) throw new ApiError('INVALID_RESPONSE', 'The investigation does not match the selected customer.');
          setDetail(result.value.data); setDetailError(null); updateEntry(reviewIdentity(result.value.data), { conflict: false });
        } else if (result.status === 'rejected') setDetailError(errorMessage(result.reason));
      }
    } catch (reason) { if (alive.current && request === sequence.current) setDetailError(errorMessage(reason)); }
    finally {
      inFlight.current = false;
      if (alive.current) { setLoading(false); if (queued.current && !busy.current && !document.hidden) { queued.current = false; void refreshLatest.current(true); } }
    }
  }, [customerId, filter, updateEntry]);
  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true; void refresh(true); const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  useEffect(() => { if (selected) void refresh(true); }, [selected, refresh]);
  async function acknowledge(replay?: Command, replayKey?: string) {
    const target = detail;
    if (!manager || !target || busy.current) return;
    const key = replayKey ?? reviewIdentity(target); const entry = journal[key] ?? emptyEntry;
    const expectedPhase = key.slice(key.lastIndexOf(':') + 1) as AutomationReviewPhase;
    if (!key.startsWith(identity(target) + ':') || !(expectedPhase in phaseNames)) return;
    if (!replay && (!target.review.canAcknowledge || target.review.version !== 0 || target.state !== 'needs_attention' || target.effectiveOutcome !== null || entry.pending || entry.receipt || entry.conflict || entry.draft.trim().length < 10 || entry.draft.trim().length > 2000)) return;
    const command = replay ?? { expectedSourceVersion: target.sourceVersion, expectedReviewVersion: 0 as const, notes: entry.draft.trim(), idempotencyKey: createIdempotencyKey('automation-investigation') };
    busy.current = true; sequence.current++; setBusyKey(key); updateEntry(key, { pending: command, error: null });
    try {
      const result = await acknowledgeAutomationReview(target.sourceKind, target.sourceId, command);
      if (result.data.customerId !== target.customerId || result.data.reviewPhase !== expectedPhase) throw new ApiError('INVALID_RESPONSE', 'The investigation receipt does not match this customer.');
      updateEntry(key, { pending: null, receipt: result.data, error: null, conflict: false });
    } catch (reason) {
      const uncertain = isUncertainMutationError(reason); const conflict = reason instanceof ApiError && reason.code === 'CONFLICT';
      updateEntry(key, { pending: uncertain ? command : null, conflict, error: uncertain ? 'The investigation record is not confirmed. Recover the same request to check its saved result.' : conflict ? 'The automation outcome or review changed. Refreshing the current record before another decision.' : errorMessage(reason) });
    } finally {
      busy.current = false;
      if (alive.current) { setBusyKey(null); void refreshLatest.current(true); }
    }
  }
  const selectedKey = selected ? identity(selected) : null;
  const current = detail && selectedKey === identity(detail) ? detail : null;
  const editorKey = current ? reviewIdentity(current) : null;
  const entry = editorKey ? journal[editorKey] ?? emptyEntry : emptyEntry;
  const previousPending = current ? Object.entries(journal).filter(([key, value]) => key.startsWith(identity(current) + ':') && key !== editorKey && value.pending) : [];
  const previousReviews = current?.reviewHistory.filter((receipt) => receipt.id !== current.review.receiptId) ?? [];
  const previousSaved = current ? Object.entries(journal).filter(([key, value]) => key.startsWith(identity(current) + ':') && key !== editorKey && value.receipt && !current.reviewHistory.some((receipt) => receipt.id === value.receipt!.id)) : [];
  const formAllowed = manager && current?.review.canAcknowledge && current.review.version === 0 && current.state === 'needs_attention' && current.effectiveOutcome === null && !entry.receipt;
  return <><div className={styles.toolbar}><div className="segmented" role="group" aria-label="Investigation filters">{(['unreviewed', 'reviewed', 'all'] as const).map((value) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => onFilter(value)}>{value === 'unreviewed' ? 'Needs review' : value === 'reviewed' ? 'Reviewed' : 'All activity'}{list && value !== 'reviewed' && ' · ' + (value === 'unreviewed' ? list.counts.needsReview : list.counts.activity)}</button>)}</div><button type="button" className="button button-secondary" disabled={loading} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh investigations'}</button></div>
    {error && <p role="alert" className={styles.error}>{error}{list ? ' The last successful snapshot remains below.' : ' Investigation activity is unavailable.'}</p>}
    {!list ? <p className={styles.note} role="status">{loading ? 'Loading investigations…' : 'No verified investigation snapshot is available.'}</p> : <><p className={styles.note}>Showing oldest {Math.min(list.items.length, 50)} of {list.total} matching records · limit {list.limit}. Reviewed uncertainty: {list.counts.reviewedAttention}.</p><div className={styles.rows}>{list.items.slice(0, 50).map((item) => <button className={styles.row} type="button" key={identity(item)} aria-pressed={selectedKey === identity(item)} aria-label={'Inspect automation ' + item.sourceKind + ' ' + item.sourceId + ' for ' + item.customerName} onClick={() => { setSelected(item); setDetail(null); setDetailError(null); }}><span><strong>{item.customerName} · {workflowNames[item.workflowId]}</strong><small>{sourceName(item)} · {item.step} · source v{item.sourceVersion}</small></span><span><strong>{automationOutcomeLabel(item)}</strong><small>{item.reasonCode ? reasons[item.reasonCode] ?? 'Review the recorded outcome.' : 'Recorded automation activity'}</small><small>Updated {dateLabel(item.updatedAt)}</small></span></button>)}</div>{!list.items.length && <p className={styles.note}>No matching automation activity in this customer scope.</p>}</>}
    {selected && <section className={styles.detail} aria-label="Selected automation investigation"><header><h3>{selected.customerName} · {workflowNames[selected.workflowId]}</h3><button type="button" className="button button-secondary" onClick={() => { setSelected(null); setDetail(null); }}>Close investigation</button></header>{detailError && <p className={styles.error} role="alert">{detailError} Current review authority is unavailable.</p>}{!current ? <p role="status">Loading the current automation record…</p> : <><strong>{automationOutcomeLabel(current)}</strong>{current.reasonCode && <p>{reasons[current.reasonCode] ?? 'Review the recorded processing outcome.'}</p>}<dl><div><dt>Source</dt><dd>{sourceName(current)} · <code>{current.sourceId}</code> · version {current.sourceVersion}</dd></div><div><dt>Review phase</dt><dd>{phaseNames[current.reviewPhase]}</dd></div><div><dt>Stage</dt><dd>{current.step}{current.attempt !== null && <> · attempt {current.attempt}</>}</dd></div><div><dt>Updated</dt><dd>{dateLabel(current.updatedAt)}</dd></div></dl>
      {current.review.status === 'acknowledged' && <div className={styles.audit} aria-label="Recorded automation investigation"><strong>Manager investigation recorded · {phaseNames[current.reviewPhase]}</strong><p>{current.review.notes}</p><small>{current.review.reviewedBy === 'manager_demo' ? 'Manager' : 'Team member'} · {dateLabel(current.review.reviewedAt)}</small></div>}
      {entry.receipt && <p className={styles.note}>Saved investigation receipt <code>{entry.receipt.id}</code>. The current outcome is read separately.</p>}
      {manager && entry.error && <p className={styles.error} role="alert">{entry.error}</p>}{manager && entry.pending && <div className={styles.audit}><p>The original notes, versions and request are held until the result is confirmed.</p><button className="button button-secondary" type="button" disabled={Boolean(busyKey)} onClick={() => void acknowledge(entry.pending!, editorKey!)}>{busyKey ? 'Recovering investigation…' : 'Recover investigation record'}</button></div>}
      {previousReviews.length > 0 && <section className={styles.audit} aria-label="Earlier phase investigations"><strong>Earlier phase investigations</strong>{previousReviews.slice(0, 3).map((receipt) => <article key={receipt.id}><h4>{phaseNames[receipt.reviewPhase]} · source version {receipt.sourceVersion}</h4><p>{receipt.notes}</p><small>{receipt.reviewedBy === 'manager_demo' ? 'Manager' : 'Team member'} · {dateLabel(receipt.reviewedAt)}</small></article>)}</section>}
      {previousSaved.map(([key, previous]) => <p className={styles.note} key={key}>Saved earlier {phaseNames[previous.receipt!.reviewPhase].toLowerCase()} investigation receipt <code>{previous.receipt!.id}</code>. Current-phase authority is read separately.</p>)}
      {manager && previousPending.map(([key, previous]) => <div className={styles.audit} key={key}><p>An earlier {phaseNames[key.slice(key.lastIndexOf(':') + 1) as AutomationReviewPhase].toLowerCase()} investigation request is still unconfirmed. Its original notes, versions and key are preserved.</p>{previous.error && <p className={styles.error}>{previous.error}</p>}<button className="button button-secondary" type="button" disabled={Boolean(busyKey)} onClick={() => void acknowledge(previous.pending!, key)}>Recover earlier {phaseNames[key.slice(key.lastIndexOf(':') + 1) as AutomationReviewPhase].toLowerCase()} investigation</button></div>)}
      {formAllowed ? <form onSubmit={(event) => { event.preventDefault(); void acknowledge(); }}><label>Investigation notes<textarea value={entry.draft} onChange={(event) => updateEntry(editorKey!, { draft: event.target.value })} minLength={10} maxLength={2000} required disabled={Boolean(busyKey) || Boolean(entry.pending) || entry.conflict || Boolean(detailError)} placeholder="Describe the evidence checked and any follow-up needed." /></label><button className="button button-primary" type="submit" disabled={Boolean(busyKey) || Boolean(entry.pending) || entry.conflict || Boolean(detailError) || entry.draft.trim().length < 10 || entry.draft.trim().length > 2000}>{busyKey ? 'Recording investigation…' : 'Acknowledge investigation'}</button><p>Acknowledgment records this investigation. It leaves the execution outcome unchanged and does not authorize another send.</p></form> : !manager && current.state === 'needs_attention' && current.effectiveOutcome === null && current.review.status !== 'acknowledged' && current.review.blockedReason === 'MANAGER_REQUIRED' ? <p>Read-only. A Manager can acknowledge this investigation.</p> : null}
    </>}</section>}
  </>;
}
