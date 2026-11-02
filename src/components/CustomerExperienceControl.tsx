'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CustomerExperience, CustomerExperienceList } from '../contracts';
import { ApiError, createIdempotencyKey, errorMessage, getCustomerExperiences, isStaffPersona, isUncertainMutationError, type DemoPersona } from '../lib/api-client';
import { customerExperienceBlocksNew, customerExperienceCopy, startCustomerExperience } from '../lib/client/customer-experience';

type Props = { customerId: string; customerName: string; persona: DemoPersona | null; hosted?: boolean; disabled?: boolean; onSelect?: (customerId: string) => Promise<boolean>; onChange?: (customerId: string, command: CustomerExperience | null) => void; onPendingChange?: (customerId: string, pending: boolean) => void };
export function CustomerExperienceControl(props: Props) {
  if (!isStaffPersona(props.persona)) return <p className="muted-small">A staff member can start this customer experience.</p>;
  return <ExperienceSession key={JSON.stringify([props.persona, props.customerId])} {...props} />;
}
function ExperienceSession({ customerId, customerName, persona, hosted = false, disabled, onSelect, onChange, onPendingChange }: Props) {
  const [unavailable, setUnavailable] = useState(false);
  const capabilityBlocked = useRef(false);
  const [list, setList] = useState<CustomerExperienceList | null>(null);
  const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false);
  const [recoveringRequest, setRecoveringRequest] = useState(false);
  const [error, setError] = useState<string | null>(null); const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const storageKey = 'ambassadors.customerExperience.pending.' + persona + '.' + customerId;
  const alive = useRef(false); const inFlight = useRef(false); const submitting = useRef(false); const queued = useRef(false); const sequence = useRef(0);
  const refreshLatest = useRef<(explicit?: boolean) => Promise<void>>(async () => {});
  const refresh = useCallback(async (explicit = false) => {
    if (capabilityBlocked.current && !explicit) return;
    if (document.hidden || inFlight.current || submitting.current) { if (explicit) queued.current = true; return; }
    inFlight.current = true; queued.current = false; const request = ++sequence.current; setLoading(true);
    try {
      const result = (await getCustomerExperiences(customerId)).data;
      if (!alive.current || request !== sequence.current) return;
      if (result.customerId !== customerId || result.commands.some((command) => command.customerId !== customerId)) throw new ApiError('INVALID_RESPONSE', 'The experience history does not match this customer.');
      setList(result); setError(null); setUnavailable(false); capabilityBlocked.current = false;
    } catch (reason) { if (alive.current && request === sequence.current) { setError(errorMessage(reason)); if (hosted && reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { setUnavailable(true); capabilityBlocked.current = true; } } }
    finally { inFlight.current = false; if (alive.current) { setLoading(false); if (queued.current && !submitting.current && !document.hidden) void refreshLatest.current(true); } }
  }, [customerId, hosted]);
  refreshLatest.current = refresh;
  useEffect(() => {
    alive.current = true;
    try { setPendingKey(window.localStorage.getItem(storageKey)); } catch { setSubmitError('Browser storage is unavailable. A request key must be saved before starting an experience.'); }
    void refresh(true); const interval = window.setInterval(() => { void refresh(); }, 3000);
    const visible = () => { if (!document.hidden) void refresh(true); }; document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; sequence.current++; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [refresh, storageKey]);
  const current = list?.commands.find(customerExperienceBlocksNew) ?? list?.commands[0] ?? null;
  useEffect(() => { if (list) onChange?.(customerId, current); }, [customerId, current, list, onChange]);
  useEffect(() => { onPendingChange?.(customerId, busy || Boolean(pendingKey)); }, [customerId, busy, pendingKey, onPendingChange]);
  async function submit(recover = false) {
    if (!isStaffPersona(persona) || submitting.current || disabled || unavailable || !list || error || (!recover && (pendingKey || list.commands.some(customerExperienceBlocksNew)))) return;
    const initiatingActor = persona;
    submitting.current = true; sequence.current++; setBusy(true); setRecoveringRequest(recover || Boolean(pendingKey)); setSubmitError(null); onPendingChange?.(customerId, true);
    let key = pendingKey;
    let recovering = recover || Boolean(pendingKey);
    try {
      if (onSelect && !await onSelect(customerId)) throw new ApiError('UNAUTHORIZED', 'Could not open this customer view.');
      if (!alive.current) return;
      if (!key) {
        const savedKey = window.localStorage.getItem(storageKey);
        recovering = recovering || savedKey !== null;
        key = savedKey ?? createIdempotencyKey('customer-experience');
        if (savedKey === null) window.localStorage.setItem(storageKey, key);
        setPendingKey(key);
      }
      setRecoveringRequest(recovering);
      const command = await startCustomerExperience(customerId, key, initiatingActor);
      if (window.localStorage.getItem(storageKey) === key) window.localStorage.removeItem(storageKey);
      if (!alive.current) return;
      setPendingKey(null);
      setList((previous) => ({ customerId, commands: [command, ...(previous?.commands ?? []).filter((value) => value.id !== command.id)], total: (previous?.total ?? 0) + (previous?.commands.some((value) => value.id === command.id) ? 0 : 1), limit: 50 }));
    } catch (reason) {
      if (!alive.current) return;
      if (hosted && reason instanceof ApiError && reason.code === 'NOT_CONFIGURED') { setUnavailable(true); capabilityBlocked.current = true; }
      const actorChanged = reason instanceof ApiError && reason.code === 'UNAUTHORIZED' && reason.details !== null && typeof reason.details === 'object' && 'reason' in reason.details && reason.details.reason === 'WORKSPACE_ACTOR_CHANGED';
      if (key && !recovering && !actorChanged && !isUncertainMutationError(reason)) { if (window.localStorage.getItem(storageKey) === key) window.localStorage.removeItem(storageKey); setPendingKey(null); }
      const originalRole = initiatingActor === 'operator_demo' ? 'Operator' : 'Manager';
      const otherRole = initiatingActor === 'operator_demo' ? 'Manager' : 'Operator';
      setSubmitError(actorChanged ? `Your session no longer matches this ${originalRole} request. Switch to ${otherRole}, then back to ${originalRole}, and recover the saved request. A new experience remains blocked.` : (recovering || isUncertainMutationError(reason)) && key ? 'The submission response is unconfirmed. Recover the same saved request before starting another experience.' + (recovering ? ' ' + errorMessage(reason) : '') : reason instanceof ApiError && reason.code === 'CONFLICT' ? 'A saved experience is already active for this customer. Refreshing its status.' : errorMessage(reason));
    } finally { submitting.current = false; if (alive.current) { setBusy(false); void refreshLatest.current(true); } }
  }
  const copy = current ? customerExperienceCopy(current) : null;
  const blocked = Boolean(list?.commands.some(customerExperienceBlocksNew));
  if (unavailable) return <div className="customer-experience-control" aria-label={'Saved experience for ' + customerName}><p className="muted-small">Telegram recommendations are unavailable for this workspace.</p>{pendingKey && <p className="muted-small">Your saved request is retained. Check availability before recovering it.</p>}<button className="button button-secondary" type="button" disabled={loading || busy} onClick={() => void refresh(true)}>{loading ? 'Checking saved status…' : 'Refresh experience status'}</button></div>;
  return <div className="customer-experience-control" aria-label={'Saved experience for ' + customerName}>
    {copy && <p className="showcase-result" role="status"><strong>{copy.label}</strong><br />{copy.detail}</p>}
    {error && <p className="error-text" role="alert">{error} {list ? 'The last saved snapshot remains below.' : 'Saved status must load before starting.'}</p>}
    {submitError && <p className="error-text" role="alert">{submitError}</p>}
    {pendingKey ? <button className="button button-secondary" type="button" disabled={busy || disabled || !list || Boolean(error)} onClick={() => void submit(true)}>{busy ? recoveringRequest ? 'Recovering request…' : 'Saving request…' : 'Recover saved experience request'}</button> : <button className="button button-primary" type="button" disabled={busy || disabled || !list || Boolean(error) || blocked} onClick={() => void submit()}>{busy ? 'Saving request…' : blocked ? 'Experience in progress or under review' : current ? 'Start a new experience' : 'Start ' + customerName.split(' ')[0] + "'s experience"}</button>}
    <button className="button button-secondary" type="button" disabled={loading || busy} onClick={() => void refresh(true)}>{loading ? 'Checking saved status…' : 'Refresh experience status'}</button>
    {current?.taskId && onSelect && <button className="button button-secondary" type="button" disabled={disabled || busy} onClick={() => void onSelect(customerId)}>Inspect {customerName.split(' ')[0]}'s experience</button>}
    {current?.state === 'needs_attention' && current.effectiveOutcome === null && <p className="muted-small">{hosted ? 'The sending outcome is unconfirmed. Review the saved request status before sending again.' : 'Manager investigations are available in Workflows. Recording an investigation does not authorize another send.'}</p>}
    {list && list.commands.length > 0 && <details><summary>Saved experience history · {list.total}</summary><ol className="event-list">{list.commands.slice(0, 50).map((command) => <li key={command.id}><strong>{customerExperienceCopy(command).label}</strong><span>{new Date(command.createdAt).toLocaleString()} · attempt {command.attempt}</span><small>Request {command.id} · version {command.version}{command.deliveryReceiptId && ' · receipt ' + command.deliveryReceiptId}</small>{command.reasonCode && <small>{customerExperienceCopy(command).detail}</small>}</li>)}</ol><p className="muted-small">Showing newest {Math.min(list.commands.length, 50)} of {list.total} requests.</p></details>}
  </div>;
}
