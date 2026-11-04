'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePortalAccount } from '@/components/PortalSessionGate';
import { createIdempotencyKey, errorMessage, getBrowserSessionRevision, isUncertainMutationError } from '@/lib/api-client';
import {
  createCustomerSmsTask,
  enqueueCustomerSmsNotification,
  getCustomerSmsPreferences,
  grantCustomerSmsConsent,
  revokeCustomerSmsConsent,
} from '@/lib/client/portal-sms';
import type { CustomerSmsPreferences, SmsNotificationReceipt } from '@/contracts/portal-sms';
import styles from './CustomerSmsConsentPanel.module.css';

type Action = 'loading' | 'grant' | 'revoke' | 'queue' | 'retry' | null;
type QueueAttempt = {
  scope: string;
  customerId: string;
  contactId: string;
  consentId: string;
  taskKey: string;
  notificationKey: string;
  taskId: string | null;
  notificationPending: boolean;
};

function receiptMessage(receipt: SmsNotificationReceipt): string {
  switch (receipt.state) {
    case 'ready': return 'The SMS request is recorded; delivery is not confirmed.';
    case 'claimed': return 'The SMS request is being processed; delivery is not confirmed.';
    case 'sending': return 'The SMS request is being processed; delivery is not confirmed.';
    case 'retry': return 'A retry is pending. Delivery is not confirmed.';
    case 'accepted': return 'The SMS request was accepted. Delivery is not confirmed.';
    case 'delivered': return 'The SMS receipt records delivery.';
    case 'failed': return 'The SMS request failed.';
    case 'suppressed': return 'The SMS request was suppressed.';
    case 'delivery_conflict': return 'The delivery receipt needs review.';
    case 'unknown': return 'The delivery status is unknown.';
  }
}

function consentState(consent: CustomerSmsPreferences['consent'] | undefined): 'active' | 'revoked' | 'used' | 'expired' | null {
  if (!consent) return null;
  if (consent.revoked) return 'revoked';
  if (consent.used) return 'used';
  if (Date.parse(consent.expiresAt) <= Date.now()) return 'expired';
  return 'active';
}

export function CustomerSmsConsentPanel({ customerId }: { customerId: string }) {
  const account = usePortalAccount();
  const mode = account.mode;
  const accountBusy = Boolean(account.busy);
  const revision = getBrowserSessionRevision();
  const scope = customerId + ':' + mode + ':' + revision;
  const currentScope = useRef(scope); currentScope.current = scope;
  const activeCustomer = useRef(customerId); activeCustomer.current = customerId;
  const active = useRef(false);
  const generation = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const busyRef = useRef<Action>(null);
  const idempotencyKeys = useRef(new Map<string, string>());
  const queueAttempt = useRef<QueueAttempt | null>(null);
  const [snapshot, setSnapshot] = useState<CustomerSmsPreferences | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [checked, setChecked] = useState(false);
  const [queuedTaskId, setQueuedTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async (clearNotice = true) => {
    if (mode !== 'supabase' || accountBusy || busyRef.current) return;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    const requestGeneration = ++generation.current;
    const requestRevision = getBrowserSessionRevision();
    const requestScope = currentScope.current;
    const current = () => active.current && requestGeneration === generation.current && currentScope.current === requestScope
      && activeCustomer.current === customerId && requestRevision === getBrowserSessionRevision() && !controller.signal.aborted;
    busyRef.current = 'loading'; setAction('loading'); setChecked(false); setError(null);
    try {
      const result = await getCustomerSmsPreferences(controller.signal);
      if (!current()) return;
      setSnapshot(result.data); if (clearNotice) setNotice(null);
    } catch (reason) {
      if (current()) setError(errorMessage(reason));
    } finally {
      if (current()) { busyRef.current = null; setAction(null); }
    }
  }, [accountBusy, customerId, mode, revision]);

  useEffect(() => {
    active.current = true;
    generation.current++;
    readController.current?.abort();
    actionController.current?.abort();
    busyRef.current = null;
    idempotencyKeys.current.clear();
    queueAttempt.current = null;
    setSnapshot(null); setAction(null); setChecked(false); setQueuedTaskId(null); setError(null); setNotice(null);
    if (mode === 'supabase' && !accountBusy) void refresh();
    return () => {
      active.current = false;
      generation.current++;
      readController.current?.abort();
      actionController.current?.abort();
      busyRef.current = null;
    };
  }, [accountBusy, mode, customerId, refresh, revision]);

  async function act(kind: 'grant' | 'revoke' | 'queue' | 'retry') {
    const contact = snapshot?.contact;
    const consent = snapshot?.consent;
    if (mode !== 'supabase' || accountBusy || busyRef.current || !snapshot) return;
    const pending = queueAttempt.current;
    const retry = kind === 'retry';
    const pendingMatchesScope = Boolean(pending && pending.scope === currentScope.current && pending.customerId === customerId
      && pending.taskId && pending.notificationPending);
    if (retry && !pendingMatchesScope) return;
    if (kind === 'grant' && (!contact || !snapshot.canGrant || contact.optedOut || !checked)) return;
    if (kind === 'revoke' && (!consent || consent.revoked)) return;
    const grantIsCurrent = Boolean(consent && !consent.revoked && !consent.used && Date.parse(consent.expiresAt) > Date.now());
    if (kind === 'queue' && (!contact || !consent || !snapshot.canGrant || snapshot.configuration !== 'server_configured'
      || contact.optedOut || consent.contactId !== contact.id || Date.parse(contact.verifiedUntil) <= Date.now() || !grantIsCurrent || pendingMatchesScope)) return;
    const requestGeneration = ++generation.current;
    const requestScope = currentScope.current;
    const requestRevision = getBrowserSessionRevision();
    const controller = new AbortController();
    actionController.current?.abort(); actionController.current = controller;
    readController.current?.abort();
    const current = () => active.current && requestGeneration === generation.current && currentScope.current === requestScope
      && activeCustomer.current === customerId && requestRevision === getBrowserSessionRevision() && !controller.signal.aborted;
    const queue = retry ? queueAttempt.current : kind === 'queue' && contact && consent ? (() => {
      const existing = queueAttempt.current;
      if (existing && existing.scope === requestScope && existing.customerId === customerId
        && existing.contactId === contact.id && existing.consentId === consent.id) return existing;
      const next: QueueAttempt = {
        scope: requestScope,
        customerId,
        contactId: contact.id,
        consentId: consent.id,
        taskKey: 'sms-task-' + consent.id,
        notificationKey: 'sms-notify-' + consent.id,
        taskId: null,
        notificationPending: false,
      };
      queueAttempt.current = next;
      return next;
    })() : null;
    const keyScope = kind === 'grant' || kind === 'revoke' ? kind + ':' + customerId + ':' + (kind === 'grant' ? contact!.id : consent!.id) : '';
    const idempotencyKey = kind === 'queue' || retry ? undefined : idempotencyKeys.current.get(keyScope) ?? createIdempotencyKey('sms-' + kind);
    if (idempotencyKey) idempotencyKeys.current.set(keyScope, idempotencyKey);
    busyRef.current = kind; setAction(kind); setError(null); setNotice(null);
    try {
      if (kind === 'grant') {
        await grantCustomerSmsConsent({ contactId: contact!.id, expiresInSeconds: 3600, idempotencyKey: idempotencyKey! }, controller.signal);
      } else if (kind === 'revoke') {
        await revokeCustomerSmsConsent(consent!.id, { idempotencyKey: idempotencyKey! }, controller.signal);
      } else {
        let taskId = queue!.taskId;
        if (!taskId && !retry) {
          const task = await createCustomerSmsTask(customerId, queue!.taskKey, controller.signal);
          if (!current()) return;
          taskId = task.data.id;
          queue!.taskId = taskId;
        }
        if (!taskId) return;
        queue!.notificationPending = true;
        const notification = await enqueueCustomerSmsNotification(taskId, { idempotencyKey: queue!.notificationKey, expectedConsentId: queue!.consentId }, controller.signal);
        if (!current()) return;
        setQueuedTaskId(notification.data.taskId);
      }
      if (!current()) return;
      if (kind !== 'queue' && !retry) idempotencyKeys.current.delete(keyScope);
      else queueAttempt.current = null;
      if (kind !== 'queue' && !retry) setQueuedTaskId(null);
      setChecked(false);
      setNotice(kind === 'grant' ? 'SMS consent is saved for one demo notification.' : kind === 'revoke'
        ? 'SMS consent is revoked.' : retry
          ? 'Existing SMS request found. Check the latest status below. Requesting this SMS does not place an order.'
          : 'SMS request recorded. Check the latest status below. Requesting this SMS does not place an order.');
      busyRef.current = null; setAction(null);
      await refresh(false);
    } catch (reason) {
      if (current()) {
        if ((kind === 'queue' || retry) && queue?.taskId) {
          queue.notificationPending = isUncertainMutationError(reason);
          if (!queue.notificationPending) queueAttempt.current = null;
        }
        setError(errorMessage(reason) + ((kind === 'queue' || retry) && queue?.taskId && queue.notificationPending
          ? ' Check the existing request to retry the same task.' : kind === 'queue' ? ' Retry keeps the same task and request keys.' : ' Retry keeps the same request key.'));
      }
    } finally {
      if (current()) { busyRef.current = null; setAction(null); }
    }
  }

  if (mode !== 'supabase') return <section className={styles.panel} aria-labelledby="sms-consent-title"><header className={styles.header}><div><div className="shop-eyebrow">YOUR SMS CHOICES</div><h2 id="sms-consent-title">A quiet line for one demo notification.</h2><p>SMS consent controls are available after hosted sign-in. Local demo sessions do not represent a customer contact.</p></div></header><p className={styles.hint} role="status">No SMS contact or provider is enabled in this local setup.</p></section>;

  const contact = snapshot?.contact;
  const consent = snapshot?.consent;
  const state = consentState(consent);
  const canGrant = Boolean(snapshot?.configuration === 'server_configured' && snapshot.canGrant && contact && !contact.optedOut && !accountBusy);
  const contactVerified = Boolean(contact && Date.parse(contact.verifiedUntil) > Date.now());
  const pendingQueue = queueAttempt.current;
  const canRetry = Boolean(pendingQueue && pendingQueue.scope === scope && pendingQueue.customerId === customerId && pendingQueue.taskId && pendingQueue.notificationPending);
  const canQueue = Boolean(!canRetry && snapshot?.configuration === 'server_configured' && snapshot.canGrant && contactVerified && contact
    && !contact.optedOut && consent?.contactId === contact.id && state === 'active');
  const loading = action === 'loading';
  const controlsDisabled = Boolean(action) || accountBusy;
  const taskLinkId = queuedTaskId ?? snapshot?.latestReceipt?.taskId ?? null;
  const taskLink = taskLinkId ? `/shop/${encodeURIComponent(customerId)}?taskId=${encodeURIComponent(taskLinkId)}` : null;
  return <section className={styles.panel} aria-labelledby="sms-consent-title" aria-busy={Boolean(action)}>
    <header className={styles.header}><div><div className="shop-eyebrow">YOUR SMS CHOICES</div><h2 id="sms-consent-title">A quiet line for one demo notification.</h2><p>SMS consent is separate from your relationship preferences and purchase approval. Nothing is sent automatically.</p></div><button className={styles.refresh} type="button" disabled={controlsDisabled} onClick={() => void refresh()}>Refresh SMS status</button></header>
    {accountBusy && <p className={styles.hint} role="status">Restoring your customer session…</p>}
    {!snapshot && !error && !accountBusy && <p className={styles.hint} role="status">Loading your SMS status…</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {snapshot?.configuration === 'disabled' && <p className={styles.hint} role="status">SMS notifications are disabled for this workspace.</p>}
    {snapshot?.configuration === 'configuration_incomplete' && <p className={styles.hint} role="status">SMS notifications are not configured for this workspace.</p>}
    {snapshot?.configuration === 'server_configured' && !contact && <p className={styles.hint} role="status">No verified SMS contact is available for this customer.</p>}
    {contact && <div className={styles.contact}><strong>SMS contact · {contact.maskedPhone}</strong><p>Contact confirmation valid until {new Date(contact.verifiedUntil).toLocaleString()}{Date.parse(contact.verifiedUntil) <= Date.now() ? ' (expired).' : '.'}</p>{contact.optedOut && <p className={styles.warning}>SMS is opted out. STOP means there is no renewal here.</p>}</div>}
    {snapshot?.configuration === 'server_configured' && contact && !contact.optedOut && <>
      {state === 'active' && consent && <p className={styles.status} role="status">One demo notification is authorized through {new Date(consent.expiresAt).toLocaleString()}.</p>}
      {state === 'used' && <p className={styles.hint} role="status">This one-time demo notification consent has been used.</p>}
      {state === 'expired' && <p className={styles.hint} role="status">The previous SMS consent has expired.</p>}
      {state === 'revoked' && <p className={styles.hint} role="status">The previous SMS consent was revoked.</p>}
      {canGrant && <label className={styles.choice}><input type="checkbox" checked={checked} disabled={controlsDisabled} onChange={(event) => setChecked(event.target.checked)} /><span>I want one demo notification by SMS, for up to one hour. This replaces a previous grant and cancels unsent notification work. STOP means no renewal.</span></label>}
    </>}
    {(canGrant || consent && !consent.revoked) && <div className={styles.actions}>{canGrant && <button className={styles.button} type="button" disabled={!checked || controlsDisabled} onClick={() => void act('grant')}>{action === 'grant' ? 'Saving consent…' : 'Grant SMS consent'}</button>}{consent && !consent.revoked && <button className={styles.danger} type="button" disabled={controlsDisabled} onClick={() => void act('revoke')}>{action === 'revoke' ? 'Revoking…' : 'Revoke SMS consent'}</button>}</div>}
    {canQueue && <div className={styles.queue}><p className={styles.hint}>Request one demo SMS. Requesting this SMS does not place an order.</p><button className={styles.button} type="button" disabled={controlsDisabled} onClick={() => void act('queue')}>{action === 'queue' ? 'Recording SMS request…' : 'Request one demo SMS'}</button></div>}
    {canRetry && <div className={styles.queue}><p className={styles.hint}>A previous SMS request may already be recorded. Check it without creating another task or request.</p><button className={styles.button} type="button" disabled={controlsDisabled} onClick={() => void act('retry')}>{action === 'retry' ? 'Checking existing SMS request…' : 'Check existing SMS request'}</button></div>}
    {taskLink && <p className={styles.status}><a className={styles.taskLink} href={taskLink}>Open your recommendation card</a></p>}
    {snapshot?.latestReceipt && <div className={styles.receipt} aria-label="Latest SMS receipt"><h3>Latest SMS receipt</h3><p>{receiptMessage(snapshot.latestReceipt)}</p></div>}
    {notice && <p className={styles.status} role="status">{notice}</p>}
    {loading && <p className={styles.hint} role="status">Checking current SMS status…</p>}
  </section>;
}
