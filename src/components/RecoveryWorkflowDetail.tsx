'use client';

import Link from 'next/link';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDemoSession } from './DemoSessionProvider';
import { ApiError, errorMessage, getBrowserSessionRevision, isStaffPersona } from '../lib/api-client';
import { getRecoveryWorkflowEventsPage, getRecoveryWorkflowPage, RECOVERY_WORKFLOW_PAGE_SIZE } from '../lib/client/recovery-workflow';
import type { WorkflowJob, WorkflowJobEvent } from '../contracts';
import type { RecoveryWorkflowDelivery, RecoveryWorkflowEventsPage, RecoveryWorkflowItem, RecoveryWorkflowPage } from '../contracts/recovery-workflow';
import styles from './RecoveryWorkflowDetail.module.css';

type JobFilter = 'all' | 'attention';

function dateLabel(value: string | null | undefined): string {
  if (!value) return 'Not reported';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Not reported';
}

function money(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function stateLabel(value: WorkflowJob['state']): string {
  return { queued: 'Queued', running: 'Running', accepted: 'Accepted', skipped: 'Skipped', failed: 'Failed', needs_attention: 'Needs attention', cancelled: 'Cancelled' }[value];
}

function stepLabel(value: WorkflowJob['step']): string {
  return value.replaceAll('_', ' ');
}

function orderStateLabel(value: RecoveryWorkflowPage['currentOrderStatus']): string {
  return { pending: 'Pending', needs_human: 'Needs human review', simulated_completed: 'Simulated completed', failed: 'Failed' }[value];
}

function offerStateLabel(value: string): string {
  return value[0].toUpperCase() + value.slice(1);
}

function deliveryStateLabel(delivery: RecoveryWorkflowDelivery | null): string {
  if (!delivery) return 'No delivery receipt';
  return { sending: 'Provider send pending', accepted: 'Provider accepted', failed: 'Provider rejected', unknown: 'Provider outcome unknown' }[delivery.status];
}

function workflowLabel(id: WorkflowJob['workflowId']): string {
  return id === 'shipment_delay_update' ? 'Shipment delay update' : id === 'shipment_recovery_offer' ? 'Shipment recovery offer' : id === 'purchase_confirmation' ? 'Order confirmation' : 'Personalized follow-up';
}

function sourceVersionLabel(job: WorkflowJob): string {
  if (job.workflowId === 'shipment_delay_update' && job.sourceReportVersion !== undefined) return 'Source report version ' + job.sourceReportVersion;
  if (job.workflowId === 'shipment_recovery_offer' && job.sourceOfferVersion !== undefined) return 'Source offer version ' + job.sourceOfferVersion;
  return 'Source receipt ' + job.sourceReceiptId;
}

function identityForSession(authMode: string | undefined, actorId: string, role: string, expiresAt: string | number | undefined, caseId: string): string {
  return [authMode ?? 'unknown', actorId, role, expiresAt ?? '', caseId, getBrowserSessionRevision()].join(':');
}

function DeliveryReceipt({ delivery }: { delivery: RecoveryWorkflowDelivery | null }) {
  if (!delivery) return <span className={styles.muted}>No delivery receipt</span>;
  return <div className={styles.receipt} aria-label="Redacted delivery receipt">
    <strong>{deliveryStateLabel(delivery)}</strong>
    <span>Receipt <code>{delivery.id}</code></span>
    {delivery.messageId && <span>Provider message <code>{delivery.messageId}</code></span>}
    {delivery.providerStatus && <span>Provider status <code>{delivery.providerStatus}</code></span>}
    {delivery.errorCode && <span>Error <code>{delivery.errorCode}</code></span>}
    <small>Provider acceptance does not confirm customer delivery, reading, or a commerce outcome.</small>
  </div>;
}

function JobRow({ item, selected, onSelect }: { item: RecoveryWorkflowItem; selected: boolean; onSelect: () => void }) {
  const { job } = item;
  return <tr className={selected ? styles.selectedRow : undefined}>
    <td><strong>{workflowLabel(job.workflowId)}</strong><small>{sourceVersionLabel(job)}</small></td>
    <td><span className={`${styles.state} ${styles[job.state] ?? ''}`}>{stateLabel(job.state)}</span><small>{stepLabel(job.step)} · attempt {job.attempt}</small></td>
    <td><small>Rule revision {job.ruleRevision}</small><small>Job version {job.version}</small></td>
    <td><DeliveryReceipt delivery={item.delivery} /></td>
    <td><button className="button button-tertiary" type="button" onClick={onSelect} aria-pressed={selected} aria-label={'Inspect ' + workflowLabel(job.workflowId) + ' job ' + job.id}>Inspect</button></td>
  </tr>;
}

function EventTimeline({ page, loading, error, onPrevious, onNext, canPrevious, onRefresh }: { page: RecoveryWorkflowEventsPage | null; loading: boolean; error: string | null; onPrevious: () => void; onNext: () => void; canPrevious: boolean; onRefresh: () => void }) {
  return <section className={styles.events} aria-labelledby="event-history-title">
    <div className={styles.sectionHeader}><div><div className="eyebrow">BOUNDED EVENT HISTORY</div><h2 id="event-history-title">Selected job events</h2></div><button className="button button-secondary" type="button" disabled={loading || !page} onClick={onRefresh}><RefreshCw size={13} />Refresh events</button></div>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!page && !error && <p className={styles.status} role="status">{loading ? 'Loading job events…' : 'Select a job to inspect its event history.'}</p>}
    {page && <>
      <p className={styles.muted}>Showing {page.events.items.length} of {page.events.total} events · timestamps are server-recorded.</p>
      {!page.events.items.length ? <p className={styles.empty}>No events have been recorded for this job.</p> : <ol className={styles.timeline}>{page.events.items.map((event: WorkflowJobEvent) => <li key={event.id}><div><strong>{event.type.replaceAll('_', ' ')}</strong><span>{stepLabel(event.step)}</span></div><p>{event.summary || 'No event summary was recorded.'}</p><time dateTime={event.timestamp}>{dateLabel(event.timestamp)}</time></li>)}</ol>}
      <div className={styles.pagination} aria-label="Job event pages"><button className="button button-secondary" type="button" disabled={!canPrevious || loading} onClick={onPrevious}><ChevronLeft size={14} />Previous</button><span>Page events · {page.events.total} total</span><button className="button button-secondary" type="button" disabled={!page.events.nextCursor || loading} onClick={onNext}>Next<ChevronRight size={14} /></button></div>
    </>}
  </section>;
}

export function RecoveryWorkflowDetail({ caseId }: { caseId: string }) {
  const { authMode, hostedSession, persona, workspaceRole, busy, restoring } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const staff = isStaffPersona(persona) && (workspaceRole === 'operator' || workspaceRole === 'manager');
  const scope = staff ? identityForSession(authMode, actorId, workspaceRole, hostedSession?.expiresAt, caseId) : 'none';
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const [filter, setFilter] = useState<JobFilter>('all');
  const [jobCursor, setJobCursor] = useState<string | undefined>();
  const [jobPrevious, setJobPrevious] = useState<(string | undefined)[]>([]);
  const [page, setPage] = useState<RecoveryWorkflowPage | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [eventsPage, setEventsPage] = useState<RecoveryWorkflowEventsPage | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventCursor, setEventCursor] = useState<string | undefined>();
  const [eventPrevious, setEventPrevious] = useState<(string | undefined)[]>([]);
  const pageSequence = useRef(0);
  const eventSequence = useRef(0);
  const pageController = useRef<AbortController | null>(null);
  const eventController = useRef<AbortController | null>(null);
  const selectedJobIdRef = useRef<string | null>(null);
  selectedJobIdRef.current = selectedJobId;
  const selectedJob = useMemo(() => page?.jobs.items.find(item => item.job.id === selectedJobId) ?? null, [page, selectedJobId]);

  const resetEvents = useCallback(() => {
    eventSequence.current++;
    eventController.current?.abort();
    eventController.current = null;
    setSelectedJobId(null);
    setEventsPage(null);
    setEventsError(null);
    setEventsLoading(false);
    setEventCursor(undefined);
    setEventPrevious([]);
  }, []);

  useEffect(() => {
    pageSequence.current++;
    pageController.current?.abort();
    pageController.current = null;
    resetEvents();
    setFilter('all');
    setJobCursor(undefined);
    setJobPrevious([]);
    setPage(null);
    setPageError(null);
    setLoading(false);
  }, [caseId, resetEvents, scope]);

  useEffect(() => {
    if (!staff || !caseId || busy || restoring) {
      pageController.current?.abort();
      pageController.current = null;
      setLoading(false);
      return;
    }
    const requestId = ++pageSequence.current;
    const controller = new AbortController();
    pageController.current?.abort();
    pageController.current = controller;
    setLoading(true);
    setPageError(null);
    void getRecoveryWorkflowPage(caseId, { state: filter, cursor: jobCursor, limit: RECOVERY_WORKFLOW_PAGE_SIZE }, controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== pageSequence.current || scopeRef.current !== scope) return;
      setPage(result.data);
      if (!result.data.jobs.items.some(item => item.job.id === selectedJobIdRef.current)) resetEvents();
    }).catch(reason => {
      if (!controller.signal.aborted && requestId === pageSequence.current && scopeRef.current === scope) setPageError(errorMessage(reason));
    }).finally(() => {
      if (pageController.current === controller) pageController.current = null;
      if (!controller.signal.aborted && requestId === pageSequence.current && scopeRef.current === scope) setLoading(false);
    });
    return () => {
      controller.abort();
      if (pageController.current === controller) pageController.current = null;
    };
  }, [busy, caseId, filter, jobCursor, refreshNonce, resetEvents, restoring, scope, staff]);

  useEffect(() => {
    if (!staff || !caseId || !selectedJobId || busy || restoring) {
      eventController.current?.abort();
      eventController.current = null;
      setEventsLoading(false);
      return;
    }
    const requestId = ++eventSequence.current;
    const controller = new AbortController();
    eventController.current?.abort();
    eventController.current = controller;
    setEventsLoading(true);
    setEventsError(null);
    void getRecoveryWorkflowEventsPage(caseId, selectedJobId, { cursor: eventCursor, limit: RECOVERY_WORKFLOW_PAGE_SIZE }, controller.signal).then(result => {
      if (controller.signal.aborted || requestId !== eventSequence.current || scopeRef.current !== scope) return;
      setEventsPage(result.data);
    }).catch(reason => {
      if (!controller.signal.aborted && requestId === eventSequence.current && scopeRef.current === scope) setEventsError(errorMessage(reason));
    }).finally(() => {
      if (eventController.current === controller) eventController.current = null;
      if (!controller.signal.aborted && requestId === eventSequence.current && scopeRef.current === scope) setEventsLoading(false);
    });
    return () => {
      controller.abort();
      if (eventController.current === controller) eventController.current = null;
    };
  }, [busy, caseId, eventCursor, restoring, scope, selectedJobId, staff]);

  function changeFilter(next: JobFilter) {
    if (next === filter) return;
    setFilter(next);
    setJobCursor(undefined);
    setJobPrevious([]);
    resetEvents();
  }

  function selectJob(id: string) {
    if (!page?.jobs.items.some(item => item.job.id === id)) return;
    setSelectedJobId(id);
    setEventsPage(null);
    setEventsError(null);
    setEventCursor(undefined);
    setEventPrevious([]);
  }

  function nextJobs() {
    if (!page?.jobs.nextCursor || loading) return;
    setJobPrevious(current => [...current, jobCursor]);
    setJobCursor(page.jobs.nextCursor!);
    resetEvents();
  }

  function previousJobs() {
    if (!jobPrevious.length || loading) return;
    setJobCursor(jobPrevious.at(-1));
    setJobPrevious(current => current.slice(0, -1));
    resetEvents();
  }

  function nextEvents() {
    if (!eventsPage?.events.nextCursor || eventsLoading) return;
    setEventPrevious(current => [...current, eventCursor]);
    setEventCursor(eventsPage.events.nextCursor!);
  }

  function previousEvents() {
    if (!eventPrevious.length || eventsLoading) return;
    setEventCursor(eventPrevious.at(-1));
    setEventPrevious(current => current.slice(0, -1));
  }

  if (restoring || !persona) return <main className={styles.page}><p className={styles.status} role="status">Restoring the staff session…</p></main>;
  if (!staff) return <main className={styles.page}><div className="error-banner" role="alert">A staff session is required to inspect recovery workflow detail.</div></main>;

  const recovery = page?.recoveryCase;
  const offer = recovery?.offer;
  const eligibility = page?.eligibility;
  return <main className={styles.page}>
    <header className={styles.header}><div><div className="eyebrow">SUPPORT · RECOVERY WORKFLOW</div><h1>Shipment recovery detail</h1><p>Source-backed evidence for one reported delay. Reads remain available after recovery execution is disabled.</p></div><div className={styles.headerActions}><Link className="button button-secondary" href="/workflows">Back to workflows</Link><button className="button button-secondary" type="button" disabled={loading || busy} onClick={() => setRefreshNonce(value => value + 1)}><RefreshCw size={13} />Refresh detail</button></div></header>
    {pageError && <div className="error-banner" role="alert">{pageError}</div>}
    {!page && !pageError && <p className={styles.status} role="status">{loading || busy ? 'Loading recovery workflow detail…' : 'No recovery workflow snapshot is available.'}</p>}
    {page && recovery && eligibility && <>
      <section className={styles.hero} aria-labelledby="case-title"><div><div className="eyebrow">REPORTED SHIPMENT DELAY</div><h2 id="case-title">{recovery.order.productName}</h2><p>Customer {recovery.customerName} · case <code>{recovery.id}</code></p></div><div className={styles.badges}><span className={styles.caseBadge}>{offerStateLabel(recovery.state)}</span><span>Case version {recovery.version}</span></div></section>
      <div className={styles.grid}>
        <section className={styles.panel} aria-labelledby="original-order-title"><div className="eyebrow">ORIGINAL ORDER</div><h2 id="original-order-title">Persisted order evidence</h2><dl className={styles.details}><div><dt>Product</dt><dd>{recovery.order.productName}</dd></div><div><dt>Order</dt><dd><code>{recovery.order.orderId}</code></dd></div><div><dt>Receipt</dt><dd><code>{recovery.order.receiptId}</code></dd></div><div><dt>Run</dt><dd><code>{recovery.order.runId}</code></dd></div><div><dt>Total</dt><dd>{money(recovery.order.totalCents)}</dd></div><div><dt>Purchased</dt><dd>{dateLabel(recovery.order.purchasedAt)}</dd></div><div><dt>Current order state</dt><dd>{orderStateLabel(page.currentOrderStatus)}</dd></div></dl></section>
        <section className={styles.panel} aria-labelledby="delay-title"><div className="eyebrow">TRIGGER EVIDENCE</div><h2 id="delay-title">Shipment delay reported</h2><p className={styles.evidence}>{recovery.delayEvidence}</p><dl className={styles.details}><div><dt>Reported by</dt><dd>{recovery.reportedBy}</dd></div><div><dt>Reported</dt><dd>{dateLabel(recovery.createdAt)}</dd></div><div><dt>Case updated</dt><dd>{dateLabel(recovery.updatedAt)}</dd></div></dl></section>
      </div>
      <section className={styles.panel} aria-labelledby="eligibility-title"><div className="eyebrow">CURRENT SERVER CHECK</div><h2 id="eligibility-title">Current eligibility</h2><div className={styles.eligibility}><strong>{eligibility.eligible === true ? 'Eligible for the current offer' : eligibility.eligible === false ? 'Not eligible for the current offer' : 'Eligibility is unavailable'}</strong><span>Checked {dateLabel(eligibility.checkedAt)}</span>{eligibility.offerId && <span>Offer <code>{eligibility.offerId}</code>{eligibility.offerVersion !== null ? ' · version ' + eligibility.offerVersion : ''}</span>}</div><p className={styles.muted}>This is a current/as-of server check. No exclusion reason is inferred here.</p></section>
      <section className={styles.panel} aria-labelledby="offer-title"><div className="eyebrow">MANAGER DECISION</div><h2 id="offer-title">Goodwill offer and approval boundary</h2>{!offer ? <p className={styles.empty}>No offer has been proposed for this recovery case.</p> : <div className={styles.offerGrid}><dl className={styles.details}><div><dt>Status</dt><dd>{offerStateLabel(offer.status)}</dd></div><div><dt>Offer version</dt><dd>{offer.version}</dd></div><div><dt>Product</dt><dd>{offer.product.name}</dd></div><div><dt>Catalog price</dt><dd>{money(offer.catalogPriceCents)}</dd></div><div><dt>Customer total</dt><dd>{money(offer.priceCents)} · fixed {offer.discountPercent}% goodwill · quantity {offer.qty}</dd></div><div><dt>Expires</dt><dd>{dateLabel(offer.expiresAt)}</dd></div></dl><div className={styles.decision}><strong>{offer.status === 'approved' || offer.status === 'redeemed' ? 'Approved' : offer.status === 'rejected' ? 'Rejected' : offer.status === 'revoked' ? 'Revoked' : 'Pending Manager decision'}</strong><p>Proposed by <code>{offer.proposedBy}</code>{offer.approvedBy ? <> · approved by <code>{offer.approvedBy}</code></> : null}</p>{offer.reviewNotes && <blockquote>{offer.reviewNotes}</blockquote>}{offer.redemption && <p>Redemption order <code>{offer.redemption.orderId}</code> · receipt <code>{offer.redemption.receiptId}</code> · {money(offer.redemption.totalCents)}</p>}<p className={styles.muted}>A recovery notification never grants purchase consent and does not replace the original order.</p></div></div>}</section>
      <section className={styles.panel} aria-labelledby="jobs-title"><div className={styles.sectionHeader}><div><div className="eyebrow">EXECUTION RECORDS</div><h2 id="jobs-title">Recovery workflow jobs</h2><p>Showing {page.jobs.items.length} of {page.jobs.total}{filter === 'attention' ? ' attention' : ''} jobs · {page.attentionCount} need attention.</p></div><div className={styles.filterGroup} role="group" aria-label="Job filters"><button type="button" aria-pressed={filter === 'all'} onClick={() => changeFilter('all')}>All jobs</button><button type="button" aria-pressed={filter === 'attention'} onClick={() => changeFilter('attention')}>Needs attention · {page.attentionCount}</button></div></div>{!page.jobs.items.length ? <p className={styles.empty}>No {filter === 'attention' ? 'attention ' : ''}jobs are recorded for this recovery case.</p> : <div className={styles.tableWrap}><table className={styles.table}><caption className="sr-only">Recovery workflow jobs</caption><thead><tr><th>Workflow / source</th><th>State / step</th><th>Versions</th><th>Delivery receipt</th><th><span className="sr-only">Inspect</span></th></tr></thead><tbody>{page.jobs.items.map(item => <JobRow key={item.job.id} item={item} selected={selectedJobId === item.job.id} onSelect={() => selectJob(item.job.id)} />)}</tbody></table></div>}<div className={styles.pagination} aria-label="Recovery workflow job pages"><button className="button button-secondary" type="button" disabled={!jobPrevious.length || loading} onClick={previousJobs}><ChevronLeft size={14} />Previous</button><span>Page {jobPrevious.length + 1} · {page.jobs.total} total</span><button className="button button-secondary" type="button" disabled={!page.jobs.nextCursor || loading} onClick={nextJobs}>Next<ChevronRight size={14} /></button></div></section>
      {selectedJob && <section className={styles.panel} aria-labelledby="selected-job-title"><div className={styles.selectedHeading}><div><div className="eyebrow">SELECTED JOB</div><h2 id="selected-job-title">{workflowLabel(selectedJob.job.workflowId)}</h2></div><span className={`${styles.state} ${styles[selectedJob.job.state] ?? ''}`}>{stateLabel(selectedJob.job.state)}</span></div><dl className={styles.details}><div><dt>Job ID</dt><dd><code>{selectedJob.job.id}</code></dd></div><div><dt>Rule revision</dt><dd>{selectedJob.job.ruleRevision}</dd></div><div><dt>Job version</dt><dd>{selectedJob.job.version}</dd></div><div><dt>Source report / offer</dt><dd>{selectedJob.job.sourceReportVersion !== undefined ? selectedJob.job.sourceReportVersion : selectedJob.job.sourceOfferVersion !== undefined ? selectedJob.job.sourceOfferVersion : 'Not reported'}</dd></div><div><dt>Source case</dt><dd><code>{selectedJob.job.sourceCaseId ?? 'Not reported'}</code></dd></div><div><dt>Source receipt</dt><dd><code>{selectedJob.job.sourceReceiptId}</code></dd></div><div><dt>Delivery receipt</dt><dd><code>{selectedJob.delivery?.id ?? selectedJob.job.deliveryReceiptId ?? 'Not recorded'}</code></dd></div><div><dt>Created / updated</dt><dd>{dateLabel(selectedJob.job.createdAt)} · {dateLabel(selectedJob.job.updatedAt)}</dd></div></dl>{(selectedJob.job.reasonCode || selectedJob.job.reason) && <div className={styles.reason}>{selectedJob.job.reasonCode && <code>{selectedJob.job.reasonCode}</code>}{selectedJob.job.reason && <p>{selectedJob.job.reason}</p>}</div>}<DeliveryReceipt delivery={selectedJob.delivery} /></section>}
      <EventTimeline page={eventsPage} loading={eventsLoading} error={eventsError} canPrevious={Boolean(eventPrevious.length)} onPrevious={previousEvents} onNext={nextEvents} onRefresh={() => { setEventCursor(undefined); setEventPrevious([]); setEventsPage(null); setEventsError(null); }} />
      <footer className={styles.footer}><Link href={'/customers/' + encodeURIComponent(recovery.customerId)}>Customer relationship</Link><Link href="/approvals">Manager approvals</Link><span>As of {dateLabel(page.asOf)} · read-only detail</span></footer>
    </>}
  </main>;
}
