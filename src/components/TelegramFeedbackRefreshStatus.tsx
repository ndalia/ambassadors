'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TelegramFeedbackRefreshCommand } from '../contracts';
import { ApiError, errorMessage, getTelegramFeedbackRefreshes, isStaffPersona, type DemoPersona } from '../lib/api-client';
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
  if (command.state === 'needs_attention') return { label: 'Needs attention', detail: 'The complete refreshed card set is not confirmed. Review the recorded outcome before another send.' };
  if (command.state === 'failed') return { label: 'Refresh failed', detail: 'The complete refreshed card set is not confirmed. Earlier processing or partial messages may be recorded.' };
  if (command.state === 'skipped') return { label: 'Refresh skipped', detail: 'The request did not complete a refreshed card set.' };
  if (command.state === 'cancelled') return { label: 'Refresh cancelled', detail: 'The request did not complete a refreshed card set.' };
  return { label: 'Status not confirmed', detail: 'A complete refreshed card set has not been verified.' };
}
export function TelegramFeedbackRefreshStatus(props: Props) {
  if (!props.customerId || !isStaffPersona(props.persona)) return null;
  return <RefreshHistory key={JSON.stringify([props.customerId, props.persona])} {...props} />;
}
function RefreshHistory({ customerId }: Props) {
  const [viewed, setViewed] = useState<TelegramFeedbackRefreshCommand | null>(null);
  const [commands, setCommands] = useState<TelegramFeedbackRefreshCommand[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const blocked = useRef(false);
  const refresh = useCallback(async (explicit = false) => {
    if (inFlight.current || document.hidden || (blocked.current && !explicit)) return;
    inFlight.current = true; setLoading(true);
    try {
      const result = await getTelegramFeedbackRefreshes(customerId);
      if (!alive.current) return;
      setCommands(result.data.commands.slice(0, 20)); setError(null); blocked.current = false;
    } catch (reason) {
      if (!alive.current) return;
      setError(reason instanceof ApiError && reason.code === 'NOT_CONFIGURED' ? 'Fresh recommendation history is not configured for this workspace.' : errorMessage(reason));
      if (reason instanceof ApiError && ['NOT_CONFIGURED', 'UNAUTHORIZED'].includes(reason.code)) blocked.current = true;
    } finally { if (alive.current) { inFlight.current = false; setLoading(false); } }
  }, [customerId]);
  useEffect(() => {
    alive.current = true; void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  return <section className={styles.panel} aria-label="Customer-requested fresh recommendations"><header className={styles.heading}><div><div className="eyebrow">TELEGRAM FEEDBACK</div><h2>Customer-requested fresh edits</h2><p>Customers can save a preference on a card, then choose Show updated picks to request new recommendations.</p></div><button type="button" className="button button-secondary" disabled={loading} onClick={() => void refresh(true)}>{loading ? 'Checking…' : 'Refresh status'}</button></header>
    {error && <p role="alert" className={styles.error}>{error}{commands ? ' The last successful snapshot remains below.' : ' Request history is unavailable.'}</p>}
    {commands === null ? <p role="status" className={styles.note}>{loading ? 'Loading saved requests…' : 'No verified request history is available.'}</p> : commands.length === 0 ? <p className={styles.note}>No fresh edit requests recorded for this customer. Use Show updated picks on their Telegram product card.</p> : <ul className={styles.list}>{commands.map((command) => { const copy = telegramRefreshCopy(command); return <li key={command.id}><div><strong>{copy.label}</strong><p>{copy.detail}</p><small>Feedback revision {command.feedbackRevision} · context revision {command.brainRevision} · {dateLabel(command.updatedAt)}</small></div>{isAcceptedTelegramRefresh(command) && <button type="button" className="button button-secondary" onClick={() => setViewed({ ...command })}>View sent edit</button>}<details><summary>Request record</summary><dl><div><dt>Request</dt><dd>{command.id}</dd></div><div><dt>Product</dt><dd>{command.sourceProductId}</dd></div><div><dt>Created</dt><dd>{dateLabel(command.createdAt)}</dd></div>{command.reasonCode && <div><dt>Recorded reason</dt><dd>{command.reasonCode.replaceAll('_', ' ').toLowerCase()}</dd></div>}</dl></details></li>; })}</ul>}
    {viewed && <TelegramSentEdit key={JSON.stringify([viewed.id, viewed.version, viewed.taskId, viewed.taskVersion, viewed.deliveryReceiptId])} command={viewed} />}
  </section>;
}
