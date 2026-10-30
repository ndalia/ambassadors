'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TelegramFeedbackRefreshCommand } from '../contracts';
import { ApiError, errorMessage, getTelegramFeedbackRefreshes, isStaffPersona, releaseTelegramFeedbackRefresh, type DemoPersona } from '../lib/api-client';
import { TelegramSentEdit } from './TelegramSentEdit';
import styles from './TelegramFeedbackRefreshStatus.module.css';

type Props = { customerId: string; persona: DemoPersona | null };
function dateLabel(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Time not reported' : date.toLocaleString(); }
export function isAcceptedTelegramRefresh(command: TelegramFeedbackRefreshCommand): boolean {
  return command.state === 'accepted' && Boolean(command.taskId) && Number.isSafeInteger(command.taskVersion) && command.taskVersion! >= 0 && Boolean(command.reasoningReceiptId) && Boolean(command.deliveryReceiptId);
}
export function telegramRefreshCopy(command: TelegramFeedbackRefreshCommand): { label: string; detail: string } {
  if (command.state === 'queued') return { label: 'Queued', detail: 'The customer requested a fresh edit in Telegram.' };
  if (command.state === 'running') return { label: 'Preparing fresh recommendations', detail: command.step === 'reasoning' ? 'Personalized reasoning is in progress.' : command.step === 'delivery' ? 'Submitting the refreshed cards to Telegram.' : 'Checking the current customer context and saved feedback.' };
  if (isAcceptedTelegramRefresh(command)) return { label: 'Accepted by Telegram', detail: 'The refreshed card set was accepted. Delivery and read receipts are not available.' };
  if (command.disposition) return { label: 'Released for a new request', detail: 'Future processing of this request is closed. Earlier messages may still be confirmed.' };
  if (command.state === 'needs_attention') return { label: 'Needs attention', detail: 'The complete refreshed card set is not confirmed. Review the recorded outcome before another send.' };
  if (command.state === 'failed') return { label: 'Refresh failed', detail: 'The complete refreshed card set is not confirmed. Earlier processing or partial messages may be recorded.' };
  if (command.state === 'skipped' && command.reasonCode === 'NO_RECOMMENDATIONS') return { label: 'No eligible picks right now', detail: 'Review the customer’s web edit, saved choices, and current preferences alongside catalog eligibility. No refreshed card set was sent for this request.' };
  if (command.state === 'skipped') return { label: 'Refresh skipped', detail: 'The request did not complete a refreshed card set.' };
  if (command.state === 'cancelled') return { label: 'Refresh cancelled', detail: 'The request did not complete a refreshed card set.' };
  return { label: 'Status not confirmed', detail: 'A complete refreshed card set has not been verified.' };
}
export function TelegramFeedbackRefreshStatus(props: Props) {
  if (!props.customerId || !isStaffPersona(props.persona)) return null;
  return <RefreshHistory key={JSON.stringify([props.customerId, props.persona])} {...props} />;
}
function RefreshHistory({ customerId, persona }: Props) {
  const [viewed, setViewed] = useState<TelegramFeedbackRefreshCommand | null>(null);
  const [commands, setCommands] = useState<TelegramFeedbackRefreshCommand[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reviewing, setReviewing] = useState<{ id: string; version: number } | null>(null);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releaseNotice, setReleaseNotice] = useState<string | null>(null);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const blocked = useRef(false);
  const mutating = useRef(false);
  const readGeneration = useRef(0);
  const refresh = useCallback(async (explicit = false) => {
    if (inFlight.current || mutating.current || document.hidden || (blocked.current && !explicit)) return;
    inFlight.current = true; setLoading(true);
    const generation = readGeneration.current;
    try {
      const result = await getTelegramFeedbackRefreshes(customerId);
      if (!alive.current || generation !== readGeneration.current) return;
      setCommands(result.data.commands.slice(0, 20)); setError(null); blocked.current = false;
    } catch (reason) {
      if (!alive.current || generation !== readGeneration.current) return;
      setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Fresh recommendation history is not configured for this workspace.' : errorMessage(reason));
      if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true;
    } finally { if (alive.current) { inFlight.current = false; setLoading(false); } }
  }, [customerId]);
  const release = async (command: TelegramFeedbackRefreshCommand) => {
    if (mutating.current || persona !== 'manager_demo' || command.origin !== 'fresh_request'
      || command.state !== 'needs_attention' || command.disposition || reviewing?.id !== command.id) return;
    if (reviewing.version !== command.version) {
      setReleaseError('This request changed. Refresh its status and review it again.');
      await refresh(true); return;
    }
    mutating.current = true; readGeneration.current += 1; setReleasing(command.id); setReleaseError(null); setReleaseNotice(null);
    try {
      const result = await releaseTelegramFeedbackRefresh(customerId, command.id, command.version, `telegram-request-release-${command.id}-${command.version}`);
      if (!alive.current) return;
      setCommands(current => current?.map(item => item.id === command.id ? result.data.command : item) ?? null);
      setReviewing(null); setReleaseNotice('A new request is allowed. This action sent no messages; the original button remains used.');
    } catch (reason) {
      if (!alive.current) return;
      setReleaseError(reason instanceof ApiError && reason.code === 'CONFLICT'
        ? 'This request changed. Its latest status is being checked; review it before trying again.'
        : `${errorMessage(reason)} Retry this same request to recover its saved result.`);
      if (reason instanceof ApiError && reason.code === 'CONFLICT') {
        mutating.current = false; await refresh(true);
      }
    } finally {
      mutating.current = false;
      if (alive.current) setReleasing(null);
    }
  };
  useEffect(() => {
    alive.current = true; void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  return <section className={styles.panel} aria-label="Customer-requested fresh recommendations"><header className={styles.heading}><div><div className="eyebrow">TELEGRAM FEEDBACK</div><h2>Customer-requested fresh edits</h2><p>Linked customers can choose Get fresh recommendations after shopping controls expire. Existing cards may show Show updated picks.</p></div><button type="button" className="button button-secondary" disabled={loading || releasing !== null} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh status'}</button></header>
    {error && <p role="alert" className={styles.error}>{error}{commands ? ' The last successful snapshot remains below.' : ' Request history is unavailable.'}</p>}
    {releaseError && <p role="alert" className={styles.error}>{releaseError}</p>}
    {releaseNotice && <p role="status" className={styles.notice}>{releaseNotice}</p>}
    {commands === null ? <p role="status" className={styles.note}>{loading ? 'Loading saved requests…' : 'No verified request history is available.'}</p> : commands.length === 0 ? <p className={styles.note}>No fresh edit requests recorded for this customer. Use Get fresh recommendations or Show updated picks on their Telegram product card.</p> : <ul className={styles.list}>{commands.map((command) => { const copy = telegramRefreshCopy(command); const canRelease = persona === 'manager_demo' && command.origin === 'fresh_request' && command.state === 'needs_attention' && !command.disposition; return <li key={command.id}><div><strong>{copy.label}</strong><p>{copy.detail}</p><small>{command.origin === 'fresh_request' ? 'Fresh recommendation request' : 'Card feedback refresh'} · feedback revision {command.feedbackRevision} · context revision {command.brainRevision} · {dateLabel(command.updatedAt)}</small></div>{isAcceptedTelegramRefresh(command) && <button type="button" className="button button-secondary" onClick={() => setViewed({ ...command })}>View sent edit</button>}
      {canRelease && (reviewing?.id === command.id ? <div className={styles.review} role="group" aria-label="Review allowing a new request"><strong>Allow a new request?</strong><p>This closes future processing of this request and sends nothing. Earlier messages may still arrive or be confirmed. The original button remains used.</p><p>If no unused card is available, the customer can Reply to an accepted bot message so an operator can explicitly start a new customer experience.</p>{reviewing.version !== command.version && <p className={styles.error}>This request changed. Cancel and review its latest status.</p>}<div className={styles.actions}><button type="button" className="button button-primary" disabled={releasing !== null || reviewing.version !== command.version} onClick={() => void release(command)}>{releasing === command.id ? 'Saving…' : 'Confirm allow a new request'}</button><button type="button" className="button button-secondary" disabled={releasing !== null} onClick={() => { setReviewing(null); setReleaseError(null); }}>Cancel</button></div></div> : <button type="button" className="button button-secondary" disabled={releasing !== null} onClick={() => { setReviewing({ id: command.id, version: command.version }); setReleaseError(null); setReleaseNotice(null); }}>Allow a new request</button>)}
      <details><summary>Request record</summary><dl><div><dt>Request</dt><dd>{command.id}</dd></div><div><dt>Product</dt><dd>{command.sourceProductId}</dd></div><div><dt>Created</dt><dd>{dateLabel(command.createdAt)}</dd></div>{command.expiresAt && <div><dt>Deadline</dt><dd>{dateLabel(command.expiresAt)}</dd></div>}{command.reasonCode && <div><dt>Recorded reason</dt><dd>{command.reasonCode.replaceAll('_', ' ').toLowerCase()}</dd></div>}{command.disposition && <><div><dt>Manager release</dt><dd>{dateLabel(command.disposition.createdAt)}</dd></div><div><dt>Original outcome</dt><dd>{command.disposition.originalReasonCode?.replaceAll('_', ' ').toLowerCase() ?? 'No reason recorded'} · {command.disposition.originalStep}</dd></div><div><dt>Release receipt</dt><dd>{command.disposition.id}</dd></div></>}</dl></details></li>; })}</ul>}
    {viewed && <TelegramSentEdit key={JSON.stringify([viewed.id, viewed.version, viewed.taskId, viewed.taskVersion, viewed.deliveryReceiptId])} command={viewed} />}
  </section>;
}
