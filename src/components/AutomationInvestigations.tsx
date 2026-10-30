'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationReviewFilter, AutomationReviewItem, AutomationReviewList, AutomationReviewReceipt, AutomationReviewPhase, TelegramRecommendationRequestDisposition } from '../contracts';
import { acknowledgeAutomationReview, ApiError, createIdempotencyKey, errorMessage, getAutomationReview, getAutomationReviews, isStaffPersona, isUncertainMutationError, releaseTelegramFeedbackRefresh } from '../lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import { workflowName } from '../lib/client/workflow-jobs';
import styles from './AutomationInvestigations.module.css';

type Command = { expectedSourceVersion: number; expectedReviewVersion: 0; notes: string; idempotencyKey: string };
type JournalEntry = { draft: string; pending: Command | null; receipt: AutomationReviewReceipt | null; error: string | null; conflict: boolean };
type Journal = Record<string, JournalEntry>;
type ReleaseCommand = { customerId: string; sourceId: string; expectedVersion: number; idempotencyKey: string };
type ReleaseEntry = { pending: ReleaseCommand | null; receipt: TelegramRecommendationRequestDisposition | null; error: string | null; conflict: boolean };
type ReleaseJournal = Record<string, ReleaseEntry>;
type ReleasePatch = Partial<ReleaseEntry> | ((current: ReleaseEntry) => Partial<ReleaseEntry>);
const emptyEntry: JournalEntry = { draft: '', pending: null, receipt: null, error: null, conflict: false };
const emptyRelease: ReleaseEntry = { pending: null, receipt: null, error: null, conflict: false };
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
  const [releaseJournal, setReleaseJournal] = useState<ReleaseJournal>({});
  const updateEntry = useCallback((key: string, patch: Partial<JournalEntry>) => setJournal((current) => ({ ...current, [key]: { ...(current[key] ?? emptyEntry), ...patch } })), []);
  const updateRelease = useCallback((key: string, patch: ReleasePatch) => setReleaseJournal((current) => { const entry = current[key] ?? emptyRelease; return { ...current, [key]: { ...entry, ...(typeof patch === 'function' ? patch(entry) : patch) } }; }), []);
  if (!isStaffPersona(persona)) return null;
  const customerId = allCustomers ? undefined : selectedCustomerId || undefined;
  return <section className={styles.panel} aria-label="Automation investigations"><header className={styles.heading}><div><div className="eyebrow">AUTOMATION OVERSIGHT</div><h2>Investigations</h2><p>Review uncertain workflow outcomes. Manager acknowledgment records an investigation without changing execution.</p></div><label>Customer scope<select aria-label="Investigation customer scope" value={allCustomers ? 'all' : 'selected'} onChange={(event) => setAllCustomers(event.target.value === 'all')}><option value="selected">Selected customer</option><option value="all">All customers</option></select></label></header>
    {!allCustomers && !selectedCustomerId ? <p className={styles.note}>Choose a customer to review their automation activity.</p> : <InvestigationSession key={JSON.stringify([persona, customerId, filter])} customerId={customerId} manager={persona === 'manager_demo' && !switching} filter={filter} onFilter={setFilter} journal={journal} updateEntry={updateEntry} releaseJournal={releaseJournal} updateRelease={updateRelease} />}
  </section>;
}
function InvestigationSession({ customerId, manager, filter, onFilter, journal, updateEntry, releaseJournal, updateRelease }: { customerId?: string; manager: boolean; filter: AutomationReviewFilter; onFilter: (value: AutomationReviewFilter) => void; journal: Journal; updateEntry: (key: string, patch: Partial<JournalEntry>) => void; releaseJournal: ReleaseJournal; updateRelease: (key: string, patch: ReleasePatch) => void }) {
  const [list, setList] = useState<AutomationReviewList | null>(null);
  const [selected, setSelected] = useState<AutomationReviewItem | null>(null);
  const [detail, setDetail] = useState<AutomationReviewItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [releaseReview, setReleaseReview] = useState<{ key: string; version: number } | null>(null);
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
          setDetail(result.value.data); setDetailError(null); updateEntry(reviewIdentity(result.value.data), { conflict: false }); updateRelease(identity(result.value.data), { conflict: false });
        } else if (result.status === 'rejected') setDetailError(errorMessage(result.reason));
      }
    } catch (reason) { if (alive.current && request === sequence.current) setDetailError(errorMessage(reason)); }
    finally {
      inFlight.current = false;
      if (alive.current) { setLoading(false); if (queued.current && !busy.current && !document.hidden) { queued.current = false; void refreshLatest.current(true); } }
    }
  }, [customerId, filter, updateEntry, updateRelease]);
  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true; void refresh(true); const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(true); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  useEffect(() => { if (selected) void refresh(true); }, [selected, refresh]);
  async function acknowledge(replay?: Command, replayKey?: string) {
    const target = detail;
    if (!manager || !target || busy.current || !currentSelection.current || identity(target) !== identity(currentSelection.current) || (!replay && detailError)) return;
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
  async function releaseRequest(replay?: ReleaseCommand) {
    const target = detail;
    if (!manager || !target || target.sourceKind !== 'telegram_refresh' || busy.current || !currentSelection.current || identity(target) !== identity(currentSelection.current)) return;
    const key = identity(target); const saved = releaseJournal[key] ?? emptyRelease;
    if (replay && (replay.customerId !== target.customerId || replay.sourceId !== target.sourceId)) return;
    if (!replay && (detailError || !target.freshRequest?.canRelease || target.freshRequest.disposition || saved.pending || saved.receipt || saved.conflict
      || releaseReview?.key !== key || releaseReview.version !== target.sourceVersion)) return;
    const command = replay ?? { customerId: target.customerId, sourceId: target.sourceId, expectedVersion: target.sourceVersion, idempotencyKey: `telegram-request-release-${target.sourceId}-${target.sourceVersion}` };
    busy.current = true; sequence.current++; setBusyKey('release:' + key); updateRelease(key, { pending: command, error: null });
    try {
      const result = await releaseTelegramFeedbackRefresh(command.customerId, command.sourceId, command.expectedVersion, command.idempotencyKey);
      updateRelease(key, { pending: null, receipt: result.data.disposition, error: null, conflict: false });
      if (alive.current) setReleaseReview(null);
    } catch (reason) {
      const uncertain = isUncertainMutationError(reason); const conflict = reason instanceof ApiError && reason.code === 'CONFLICT';
      updateRelease(key, current => current.receipt || !current.pending || current.pending.customerId !== command.customerId || current.pending.sourceId !== command.sourceId || current.pending.expectedVersion !== command.expectedVersion || current.pending.idempotencyKey !== command.idempotencyKey ? {} : { pending: uncertain ? command : null, conflict, error: uncertain ? 'The release is not confirmed. Recover the original request to check its saved result.' : conflict ? 'The request changed. Checking its current record before another decision.' : errorMessage(reason) });
    } finally {
      busy.current = false;
      if (alive.current) { setBusyKey(null); void refreshLatest.current(true); }
    }
  }
  const selectedKey = selected ? identity(selected) : null;
  const current = detail && selectedKey === identity(detail) ? detail : null;
  const editorKey = current ? reviewIdentity(current) : null;
  const entry = editorKey ? journal[editorKey] ?? emptyEntry : emptyEntry;
  const releaseKey = current ? identity(current) : null;
  const releaseEntry = releaseKey ? releaseJournal[releaseKey] ?? emptyRelease : emptyRelease;
  const disposition = current?.freshRequest?.disposition ?? releaseEntry.receipt;
  const previousPending = current ? Object.entries(journal).filter(([key, value]) => key.startsWith(identity(current) + ':') && key !== editorKey && value.pending) : [];
  const previousReviews = current?.reviewHistory.filter((receipt) => receipt.id !== current.review.receiptId) ?? [];
  const previousSaved = current ? Object.entries(journal).filter(([key, value]) => key.startsWith(identity(current) + ':') && key !== editorKey && value.receipt && !current.reviewHistory.some((receipt) => receipt.id === value.receipt!.id)) : [];
  const formAllowed = manager && current?.review.canAcknowledge && current.review.version === 0 && current.state === 'needs_attention' && current.effectiveOutcome === null && !entry.receipt;
  const canRelease = manager && current?.freshRequest?.canRelease && !current.freshRequest.disposition && !releaseEntry.pending && !releaseEntry.receipt && !releaseEntry.conflict;
  return <><div className={styles.toolbar}><div className="segmented" role="group" aria-label="Investigation filters">{(['unreviewed', 'blocked_requests', 'reviewed', 'all'] as const).map((value) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => onFilter(value)}>{value === 'unreviewed' ? 'Needs review' : value === 'blocked_requests' ? 'Blocked requests' : value === 'reviewed' ? 'Reviewed' : 'All activity'}{list && value !== 'reviewed' && ' · ' + (value === 'unreviewed' ? list.counts.needsReview : value === 'blocked_requests' ? list.counts.blockedRequests ?? 'Unavailable' : list.counts.activity)}</button>)}</div><button type="button" className="button button-secondary" disabled={loading || Boolean(busyKey)} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh investigations'}</button></div>
    {filter === 'blocked_requests' && <p className={styles.note}>Requests blocking another fresh recommendation request, including reviewed uncertainty and known execution failures. Releasing a request does not retry it.</p>}
    {error && <p role="alert" className={styles.error}>{error}{list ? ' The last successful snapshot remains below.' : ' Investigation activity is unavailable.'}</p>}
    {!list ? <p className={styles.note} role="status">{loading ? 'Loading investigations…' : 'No verified investigation snapshot is available.'}</p> : <><p className={styles.note}>Showing oldest {Math.min(list.items.length, 50)} of {list.total} matching records · limit {list.limit}. Reviewed uncertainty: {list.counts.reviewedAttention}.</p><div className={styles.rows}>{list.items.slice(0, 50).map((item) => <button className={styles.row} type="button" key={identity(item)} aria-pressed={selectedKey === identity(item)} aria-label={'Inspect automation ' + item.sourceKind + ' ' + item.sourceId + ' for ' + item.customerName} onClick={() => { setSelected(item); setDetail(null); setDetailError(null); }}><span><strong>{item.customerName} · {workflowNames[item.workflowId]}</strong><small>{sourceName(item)} · {item.step} · source v{item.sourceVersion}</small></span><span><strong>{automationOutcomeLabel(item)}</strong><small>{item.reasonCode ? reasons[item.reasonCode] ?? 'Review the recorded outcome.' : 'Recorded automation activity'}</small><small>Updated {dateLabel(item.updatedAt)}</small></span></button>)}</div>{!list.items.length && <p className={styles.note}>No matching automation activity in this customer scope.</p>}</>}
    {selected && <section className={styles.detail} aria-label="Selected automation investigation"><header><h3>{selected.customerName} · {workflowNames[selected.workflowId]}</h3><button type="button" className="button button-secondary" onClick={() => { setSelected(null); setDetail(null); }}>Close investigation</button></header>{detailError && <p className={styles.error} role="alert">{detailError} Current review authority is unavailable.</p>}{!current ? <p role="status">Loading the current automation record…</p> : <><strong>{automationOutcomeLabel(current)}</strong>{current.reasonCode && <p>{reasons[current.reasonCode] ?? 'Review the recorded processing outcome.'}</p>}<dl><div><dt>Source</dt><dd>{sourceName(current)} · <code>{current.sourceId}</code> · version {current.sourceVersion}</dd></div><div><dt>Review phase</dt><dd>{phaseNames[current.reviewPhase]}</dd></div><div><dt>Stage</dt><dd>{current.step}{current.attempt !== null && <> · attempt {current.attempt}</>}</dd></div><div><dt>Updated</dt><dd>{dateLabel(current.updatedAt)}</dd></div></dl>
      {current.review.status === 'acknowledged' && <div className={styles.audit} aria-label="Recorded automation investigation"><strong>Manager investigation recorded · {phaseNames[current.reviewPhase]}</strong><p>{current.review.notes}</p><small>{current.review.reviewedBy === 'manager_demo' ? 'Manager' : 'Team member'} · {dateLabel(current.review.reviewedAt)}</small></div>}
      {(current.freshRequest || releaseEntry.pending || disposition) && <section className={styles.audit} aria-label="Fresh recommendation request admission"><strong>Fresh recommendation request</strong>{current.freshRequest && <p>Fixed processing deadline: {dateLabel(current.freshRequest.expiresAt)}.</p>}
        {disposition && <div aria-label="Recorded request release"><strong>Manager release recorded</strong><p>Future processing of this request is closed. Earlier messages may still arrive or be confirmed. This action sent nothing; the original button remains used.</p><small>Receipt <code>{disposition.id}</code> · {dateLabel(disposition.createdAt)}</small><small>Original source version {disposition.originalVersion} · {disposition.originalStep} · {disposition.originalReasonCode ? reasons[disposition.originalReasonCode] ?? disposition.originalReasonCode.replaceAll('_', ' ').toLowerCase() : 'No reason recorded'}</small><p>The current execution outcome is read separately above.</p></div>}
        {manager && releaseEntry.error && <p className={styles.error} role="alert">{releaseEntry.error}</p>}
        {manager && releaseEntry.pending && <><p>The original customer, request, version and key are held until the release result is confirmed.</p><button className="button button-secondary" type="button" disabled={Boolean(busyKey)} onClick={() => void releaseRequest(releaseEntry.pending!)}>{busyKey === 'release:' + releaseKey ? 'Saving release…' : 'Recover request release'}</button></>}
        {canRelease && (releaseReview?.key === releaseKey ? <div className={styles.releaseReview} role="group" aria-label="Review allowing a new request"><strong>Allow a new request?</strong><p>This closes future processing of this request and sends nothing. Earlier messages may still arrive or be confirmed. The original button remains used.</p><p>If no unused card is available, the customer can Reply to an accepted bot message so an operator can explicitly start a new customer experience.</p>{releaseReview.version !== current.sourceVersion && <p className={styles.error}>The source changed. Cancel and review its current record.</p>}<div className={styles.actions}><button type="button" className="button button-primary" disabled={Boolean(busyKey) || Boolean(detailError) || releaseReview.version !== current.sourceVersion} onClick={() => void releaseRequest()}>{busyKey === 'release:' + releaseKey ? 'Saving release…' : 'Confirm allow a new request'}</button><button type="button" className="button button-secondary" disabled={Boolean(busyKey)} onClick={() => setReleaseReview(null)}>Cancel request release</button></div></div> : <button type="button" className="button button-secondary" disabled={Boolean(busyKey) || Boolean(detailError)} onClick={() => setReleaseReview({ key: releaseKey!, version: current.sourceVersion })}>Allow a new request</button>)}
        {!manager && current.freshRequest?.releaseBlockedReason === 'MANAGER_REQUIRED' && <p>Read-only. A Manager can allow a new request without retrying this one.</p>}
      </section>}
      {entry.receipt && <p className={styles.note}>Saved investigation receipt <code>{entry.receipt.id}</code>. The current outcome is read separately.</p>}
      {manager && entry.error && <p className={styles.error} role="alert">{entry.error}</p>}{manager && entry.pending && <div className={styles.audit}><p>The original notes, versions and request are held until the result is confirmed.</p><button className="button button-secondary" type="button" disabled={Boolean(busyKey)} onClick={() => void acknowledge(entry.pending!, editorKey!)}>{busyKey === editorKey ? 'Recovering investigation…' : 'Recover investigation record'}</button></div>}
      {previousReviews.length > 0 && <section className={styles.audit} aria-label="Earlier phase investigations"><strong>Earlier phase investigations</strong>{previousReviews.slice(0, 3).map((receipt) => <article key={receipt.id}><h4>{phaseNames[receipt.reviewPhase]} · source version {receipt.sourceVersion}</h4><p>{receipt.notes}</p><small>{receipt.reviewedBy === 'manager_demo' ? 'Manager' : 'Team member'} · {dateLabel(receipt.reviewedAt)}</small></article>)}</section>}
      {previousSaved.map(([key, previous]) => <p className={styles.note} key={key}>Saved earlier {phaseNames[previous.receipt!.reviewPhase].toLowerCase()} investigation receipt <code>{previous.receipt!.id}</code>. Current-phase authority is read separately.</p>)}
      {manager && previousPending.map(([key, previous]) => <div className={styles.audit} key={key}><p>An earlier {phaseNames[key.slice(key.lastIndexOf(':') + 1) as AutomationReviewPhase].toLowerCase()} investigation request is still unconfirmed. Its original notes, versions and key are preserved.</p>{previous.error && <p className={styles.error}>{previous.error}</p>}<button className="button button-secondary" type="button" disabled={Boolean(busyKey)} onClick={() => void acknowledge(previous.pending!, key)}>Recover earlier {phaseNames[key.slice(key.lastIndexOf(':') + 1) as AutomationReviewPhase].toLowerCase()} investigation</button></div>)}
      {formAllowed ? <form onSubmit={(event) => { event.preventDefault(); void acknowledge(); }}><label>Investigation notes<textarea value={entry.draft} onChange={(event) => updateEntry(editorKey!, { draft: event.target.value })} minLength={10} maxLength={2000} required disabled={Boolean(busyKey) || Boolean(entry.pending) || entry.conflict || Boolean(detailError)} placeholder="Describe the evidence checked and any follow-up needed." /></label><button className="button button-primary" type="submit" disabled={Boolean(busyKey) || Boolean(entry.pending) || entry.conflict || Boolean(detailError) || entry.draft.trim().length < 10 || entry.draft.trim().length > 2000}>{busyKey === editorKey ? 'Recording investigation…' : 'Acknowledge investigation'}</button><p>Acknowledgment records this investigation. It leaves the execution outcome unchanged and does not authorize another send.</p></form> : !manager && current.state === 'needs_attention' && current.effectiveOutcome === null && current.review.status !== 'acknowledged' && current.review.blockedReason === 'MANAGER_REQUIRED' ? <p>Read-only. A Manager can acknowledge this investigation.</p> : null}
    </>}</section>}
  </>;
}
