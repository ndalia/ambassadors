'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TelegramConnectionWorkspace, TelegramContactPurpose } from '../contracts';
import { ApiError, createIdempotencyKey, errorMessage } from '../lib/api-client';
import { confirmPortalTelegramLink, getPortalTelegramConnection, issuePortalTelegramLink, revokePortalTelegramContact, updatePortalTelegramPurpose } from '../lib/client/portal-api';
import styles from './TelegramConnectionPanel.module.css';

type LinkMemory = { id: string; url: string; expectedRevision: number | null };
export function telegramConnectionStage(workspace: TelegramConnectionWorkspace | null, memoryId: string | undefined, now: number): 'none' | 'expired' | 'verified' | 'waiting' | 'link_lost' {
  const pending = workspace?.pendingLink;
  if (!pending) return 'none';
  if (Date.parse(pending.expiresAt) <= now) return 'expired';
  if (pending.state === 'telegram_verified') return 'verified';
  return memoryId === pending.id ? 'waiting' : 'link_lost';
}
export function shouldPollTelegramConnection(workspace: TelegramConnectionWorkspace | null, now: number, visible: boolean, blocked: boolean): boolean {
  return visible && !blocked && Boolean(workspace?.pendingLink && Date.parse(workspace.pendingLink.expiresAt) > now);
}
export function telegramConnectionActionKey(keys: Map<string, string>, scope: string, fresh = false): string {
  if (fresh) keys.delete(scope);
  let key = keys.get(scope);
  if (!key) { key = createIdempotencyKey('telegram-contact'); keys.set(scope, key); }
  return key;
}
const purposeLabel = (purpose: TelegramContactPurpose) => purpose === 'transactional' ? 'Order updates only' : 'Order updates and personal recommendations';
const purposeOptions = <><option value="transactional">Order updates only</option><option value="transactional_and_proactive">Order updates and personal recommendations</option></>;

export function TelegramConnectionPanel({ customerId, onAvailability }: { customerId: string; onAvailability?: (available: boolean) => void }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const availabilityCallback = useRef(onAvailability); availabilityCallback.current = onAvailability;
  const [workspace, setWorkspace] = useState<TelegramConnectionWorkspace | null>(null);
  const [issueAttempted, setIssueAttempted] = useState(false);
  const [issueFailed, setIssueFailed] = useState(false);
  const [memory, setMemory] = useState<LinkMemory | null>(null);
  const [newPurpose, setNewPurpose] = useState<TelegramContactPurpose>('transactional');
  const [editPurpose, setEditPurpose] = useState<TelegramContactPurpose>('transactional');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const activeCustomer = useRef(customerId); activeCustomer.current = customerId;
  const alive = useRef(true);
  const busyRef = useRef(false);
  const inFlight = useRef<number | null>(null);
  const sequence = useRef(0);
  const keys = useRef(new Map<string, string>());
  const currentWorkspace = useRef(workspace); currentWorkspace.current = workspace;
  const automaticReadsBlocked = useRef(false);
  const applyWorkspace = useCallback((value: TelegramConnectionWorkspace) => {
    setWorkspace(value);
    setMemory((current) => current && value.pendingLink?.id === current.id ? current : null);
  }, []);
  const refresh = useCallback(async (explicit = false) => {
    if (explicit) automaticReadsBlocked.current = false;
    if (document.hidden || busyRef.current || inFlight.current !== null || automaticReadsBlocked.current) return;
    const request = ++sequence.current;
    inFlight.current = request;
    try {
      const value = await getPortalTelegramConnection(customerId);
      if (alive.current && activeCustomer.current === customerId && request === sequence.current) { applyWorkspace(value); setNow(Date.now()); setReadError(null); setAvailable(true); availabilityCallback.current?.(true); }
    } catch (reason) {
      if (alive.current && activeCustomer.current === customerId && request === sequence.current) {
        const unavailable = reason instanceof ApiError && reason.code === 'NOT_CONFIGURED';
        setReadError(unavailable ? 'Telegram connections are unavailable for this workspace.' : errorMessage(reason));
        availabilityCallback.current?.(false);
        if (unavailable) setAvailable(false);
        if (reason instanceof ApiError && ['UNAUTHORIZED', 'NOT_CONFIGURED'].includes(reason.code)) automaticReadsBlocked.current = true;
      }
    }
    finally { if (inFlight.current === request) inFlight.current = null; }
  }, [customerId, applyWorkspace]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      const time = Date.now();
      const expiresAt = currentWorkspace.current?.pendingLink?.expiresAt;
      if (expiresAt) setNow((previous) => previous < Date.parse(expiresAt) ? time : previous);
      if (shouldPollTelegramConnection(currentWorkspace.current, time, true, automaticReadsBlocked.current)) void refresh();
    }, 3000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; inFlight.current = null; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  useEffect(() => { if (workspace?.contact) setEditPurpose(workspace.contact.purpose); }, [workspace?.contact?.id, workspace?.contact?.revision]);
  const contact = workspace?.contact;
  const pending = workspace?.pendingLink;
  const revision = contact?.revision ?? null;
  const stage = telegramConnectionStage(workspace, memory?.id, now);
  async function act(action: 'issue' | 'confirm' | 'purpose' | 'revoke', fresh = false) {
    if (!workspace || busyRef.current || available !== true || readError) return;
    if (action === 'confirm' && (stage !== 'verified' || !pending)) return;
    if ((action === 'purpose' || action === 'revoke') && contact?.status !== 'active') return;
    const actor = customerId;
    const scope = JSON.stringify([actor, action, action === 'issue' ? newPurpose : action === 'confirm' ? pending?.id : contact?.id, revision, action === 'purpose' ? editPurpose : null]);
    const idempotencyKey = telegramConnectionActionKey(keys.current, scope, fresh);
    const current = () => alive.current && activeCustomer.current === actor;
    busyRef.current = true; sequence.current++; setBusy(action); setError(null); setNotice(null);
    try {
      if (action === 'issue') {
        setIssueAttempted(true);
        const issue = await issuePortalTelegramLink({ customerId: actor, purpose: newPurpose, expectedContactRevision: revision, idempotencyKey });
        if (!current()) return;
        setIssueFailed(false);
        setMemory({ id: issue.id, url: issue.deepLink, expectedRevision: revision });
        setWorkspace((value) => value ? { ...value, pendingLink: { id: issue.id, state: issue.state, purpose: newPurpose, expiresAt: issue.expiresAt } } : value);
        setNow(Date.now());
      } else {
        const value = action === 'confirm' ? await confirmPortalTelegramLink(pending!.id, { customerId: actor, expectedContactRevision: memory?.id === pending!.id ? memory.expectedRevision : revision, idempotencyKey }) : action === 'revoke' ? await revokePortalTelegramContact(contact!.id, { customerId: actor, expectedRevision: contact!.revision, idempotencyKey }) : await updatePortalTelegramPurpose(contact!.id, { customerId: actor, purpose: editPurpose, expectedRevision: contact!.revision, idempotencyKey });
        if (!current()) return;
        applyWorkspace(value);
        setNotice(action === 'confirm' ? 'Telegram is connected.' : action === 'revoke' ? 'Telegram is disconnected.' : 'Your message choice is saved.');
      }
    } catch (reason) {
      if (!current()) return;
      if (action === 'issue') setIssueFailed(true);
      if (reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { setAvailable(false); availabilityCallback.current?.(false); automaticReadsBlocked.current = true; setError('Telegram connections are unavailable for this workspace.'); return; }
      const details = reason instanceof ApiError && reason.details && typeof reason.details === 'object' ? reason.details as Record<string, unknown> : undefined;
      setError(reason instanceof ApiError && (reason.code === 'CREDENTIAL_ALREADY_ISSUED' || details?.reason === 'CREDENTIAL_ALREADY_ISSUED') ? 'This private link was already issued and cannot be shown again. Create a new link to continue.' : errorMessage(reason));
    } finally {
      busyRef.current = false;
      if (current()) { setBusy(null); void refresh(); }
    }
  }
  const actionBlocked = Boolean(busy || readError || available !== true);
  return <section className={styles.panel} aria-labelledby="telegram-connection-title">
    <header className={styles.header}><div><div className="shop-eyebrow">YOUR TELEGRAM CONNECTION</div><h2 id="telegram-connection-title">Keep the conversation close.</h2><p>Connect a private Telegram chat and choose what it can receive. Your message preferences below still apply.</p></div><button className={styles.refresh} type="button" disabled={Boolean(busy)} onClick={() => void refresh(true)}>Refresh connection</button></header>
    {!workspace && !readError && <p className={styles.hint} role="status">Loading your connection…</p>}
    {available !== false && workspace && <><div className={styles.contact}><strong>{contact?.status === 'active' ? contact.recipientLabel : 'Telegram disconnected'}</strong>{contact && <p>{contact.status === 'active' ? 'Connected · ' + purposeLabel(contact.purpose) : 'Disconnected'}</p>}{contact?.verifiedAt && <p>Verified {new Date(contact.verifiedAt).toLocaleDateString()}</p>}</div>
      {contact?.status === 'active' && <div className={styles.controls}><label>Messages this chat can receive<select value={editPurpose} disabled={actionBlocked} onChange={(event) => setEditPurpose(event.target.value as TelegramContactPurpose)}>{purposeOptions}</select></label><button className={styles.button} type="button" disabled={actionBlocked || editPurpose === contact.purpose} onClick={() => void act('purpose')}>{busy === 'purpose' ? 'Saving…' : 'Save message choice'}</button><button className={styles.danger} type="button" disabled={actionBlocked} onClick={() => void act('revoke')}>{busy === 'revoke' ? 'Disconnecting…' : 'Disconnect Telegram'}</button></div>}
      <div className={styles.pending}><h3>{pending ? stage === 'verified' ? 'Telegram verified. Finish here.' : stage === 'expired' ? 'This link has expired.' : 'Connect your private chat.' : contact?.status === 'active' ? 'Connect a different chat' : 'Connect Telegram'}</h3>
        {pending && <><p className={styles.hint}>Messages for this chat: {purposeLabel(pending.purpose)} · expires {new Date(pending.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>{stage === 'waiting' && <><p className={styles.hint}>Open Telegram and press Start. Return here to finish connecting.</p><a className={styles.primary} href={memory?.url} target="_blank" rel="noopener noreferrer">Open Telegram</a><p className={styles.hint} role="status">Waiting for verification…</p></>}{stage === 'link_lost' && <p className={styles.hint}>The private link is only available when it is first created. Create a new link to open Telegram from this page.</p>}{stage === 'verified' && <><p className={styles.status}>Telegram proof received. This new chat is not connected until you confirm.</p><button className={styles.primary} type="button" disabled={actionBlocked} onClick={() => void act('confirm')}>{busy === 'confirm' ? 'Connecting…' : 'Finish connecting'}</button></>}</>}
        <div className={styles.controls}><label>What would you like to receive?<select value={newPurpose} disabled={actionBlocked} onChange={(event) => setNewPurpose(event.target.value as TelegramContactPurpose)}>{purposeOptions}</select></label><button className={styles.button} type="button" disabled={actionBlocked} onClick={() => void act('issue', Boolean(pending) || issueAttempted)}>{busy === 'issue' ? 'Creating link…' : pending || issueAttempted ? 'Create a new link' : 'Create 10-minute link'}</button>{issueFailed && <button className={styles.button} type="button" disabled={actionBlocked} onClick={() => void act('issue')}>Retry previous request</button>}</div><p className={styles.hint}>Creating a link does not replace an active connection. Replacement happens only after verification and your confirmation.</p>
      </div></>}
    {readError && <p className={styles.error} role="alert">{readError}</p>}{notice && <p className={styles.status} role="status">{notice}</p>}{error && <p className={styles.error} role="alert">{error}</p>}
  </section>;
}
