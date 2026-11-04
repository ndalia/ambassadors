'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePortalAccount } from '@/components/PortalSessionGate';
import { createIdempotencyKey, errorMessage, getBrowserSessionRevision } from '@/lib/api-client';
import {
  getCustomerSmsPreferences,
  grantCustomerSmsConsent,
  revokeCustomerSmsConsent,
} from '@/lib/client/portal-sms';
import type { CustomerSmsPreferences, SmsNotificationReceipt } from '@/contracts/portal-sms';
import styles from './CustomerSmsConsentPanel.module.css';

type Action = 'loading' | 'grant' | 'revoke' | null;

function receiptMessage(receipt: SmsNotificationReceipt): string {
  switch (receipt.state) {
    case 'ready': return 'The notification is ready; no delivery is recorded.';
    case 'claimed': return 'The notification is queued for processing.';
    case 'sending': return 'A sending attempt is recorded. Delivery is not confirmed.';
    case 'retry': return 'A retry is pending. Delivery is not confirmed.';
    case 'accepted': return 'The SMS provider accepted the notification. Delivery is not confirmed.';
    case 'delivered': return 'The SMS receipt records delivery.';
    case 'failed': return 'The SMS notification failed.';
    case 'suppressed': return 'The SMS notification was suppressed.';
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
  const [snapshot, setSnapshot] = useState<CustomerSmsPreferences | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [checked, setChecked] = useState(false);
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
    setSnapshot(null); setAction(null); setChecked(false); setError(null); setNotice(null);
    if (mode === 'supabase' && !accountBusy) void refresh();
    return () => {
      active.current = false;
      generation.current++;
      readController.current?.abort();
      actionController.current?.abort();
      busyRef.current = null;
    };
  }, [accountBusy, mode, customerId, refresh, revision]);

  async function act(kind: 'grant' | 'revoke') {
    const contact = snapshot?.contact;
    const consent = snapshot?.consent;
    if (mode !== 'supabase' || accountBusy || busyRef.current || !snapshot) return;
    if (kind === 'grant' && (!contact || !snapshot.canGrant || contact.optedOut || !checked)) return;
    if (kind === 'revoke' && (!consent || consent.revoked)) return;
    const requestGeneration = ++generation.current;
    const requestScope = currentScope.current;
    const requestRevision = getBrowserSessionRevision();
    const controller = new AbortController();
    actionController.current?.abort(); actionController.current = controller;
    readController.current?.abort();
    const current = () => active.current && requestGeneration === generation.current && currentScope.current === requestScope
      && activeCustomer.current === customerId && requestRevision === getBrowserSessionRevision() && !controller.signal.aborted;
    const keyScope = kind + ':' + customerId + ':' + (kind === 'grant' ? contact!.id : consent!.id);
    const idempotencyKey = idempotencyKeys.current.get(keyScope) ?? createIdempotencyKey('sms-' + kind);
    idempotencyKeys.current.set(keyScope, idempotencyKey);
    busyRef.current = kind; setAction(kind); setError(null); setNotice(null);
    try {
      if (kind === 'grant') {
        await grantCustomerSmsConsent({ contactId: contact!.id, expiresInSeconds: 3600, idempotencyKey }, controller.signal);
      } else {
        await revokeCustomerSmsConsent(consent!.id, { idempotencyKey }, controller.signal);
      }
      if (!current()) return;
      idempotencyKeys.current.delete(keyScope); setChecked(false);
      setNotice(kind === 'grant' ? 'SMS consent is saved for one demo notification.' : 'SMS consent is revoked.');
      busyRef.current = null; setAction(null);
      await refresh(false);
    } catch (reason) {
      if (current()) setError(errorMessage(reason) + ' Retry keeps the same request key.');
    } finally {
      if (current()) { busyRef.current = null; setAction(null); }
    }
  }

  if (mode !== 'supabase') return <section className={styles.panel} aria-labelledby="sms-consent-title"><header className={styles.header}><div><div className="shop-eyebrow">YOUR SMS CHOICES</div><h2 id="sms-consent-title">A quiet line for one demo notification.</h2><p>SMS consent controls are available after hosted sign-in. Local demo sessions do not represent a customer contact.</p></div></header><p className={styles.hint} role="status">No SMS contact or provider is enabled in this local setup.</p></section>;

  const contact = snapshot?.contact;
  const consent = snapshot?.consent;
  const state = consentState(consent);
  const canGrant = Boolean(snapshot?.configuration === 'server_configured' && snapshot.canGrant && contact && !contact.optedOut && !accountBusy);
  const loading = action === 'loading';
  const controlsDisabled = Boolean(action) || accountBusy;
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
    {snapshot?.latestReceipt && <div className={styles.receipt} aria-label="Latest SMS receipt"><h3>Latest SMS receipt</h3><p>{receiptMessage(snapshot.latestReceipt)}</p></div>}
    {notice && <p className={styles.status} role="status">{notice}</p>}
    {loading && <p className={styles.hint} role="status">Checking current SMS status…</p>}
  </section>;
}
