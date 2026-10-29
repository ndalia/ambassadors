'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Customer, QueuedCampaignList, QueuedCampaignReceipt, QueuedCampaignSnapshot } from '@/contracts';
import { createIdempotencyKey, createQueuedCampaign, errorMessage, getCustomers, getQueuedCampaign, getQueuedCampaigns, isUncertainMutationError } from '@/lib/api-client';
import { campaignCounts, normalizeCampaignBody, QUEUED_CAMPAIGN_JOURNAL_KEY, readCampaignJournal, sameCampaignJournal, validateCampaignList, validateCampaignReceipt, validateCampaignSnapshot, type CampaignJournal } from '@/lib/client/queued-campaigns';
import { customerExperienceCopy } from '@/lib/client/customer-experience';
import { useDemoSession } from './DemoSessionProvider';
import { PageTitle } from './PageTitle';
import styles from './QueuedCampaignsWorkspace.module.css';

export function QueuedCampaignsWorkspace() {
  const { persona, busy, restoring } = useDemoSession();
  return <><PageTitle eyebrow="CUSTOMER OUTREACH" title="Campaigns" description="Choose a named audience, queue personalized messages, and follow each saved outcome." />{!persona || busy || restoring ? <p role="status">Choose a staff role to load campaigns.</p> : <QueuedCampaignSession key={persona} actorId={persona} />}</>;
}

export function QueuedCampaignSession({ actorId }: { actorId: CampaignJournal['actorId'] }) {
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [name, setName] = useState(''); const [audience, setAudience] = useState<string[]>([]);
  const [journal, setJournal] = useState<CampaignJournal | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false); const [submitting, setSubmitting] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<QueuedCampaignReceipt | null>(null);
  const [list, setList] = useState<QueuedCampaignList | null>(null);
  const [detail, setDetail] = useState<QueuedCampaignSnapshot | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const generation = useRef(0); const mutationPending = useRef(false);
  const currentJournal = useRef<CampaignJournal | null>(null);
  const readState = useRef({ pending: false, again: false, version: 0 });
  const refresh = useRef<(() => void) | null>(null); const currentReceipt = useRef<QueuedCampaignReceipt | null>(null);

  useEffect(() => {
    const scope = ++generation.current;
    const state = { pending: false, again: false, version: readState.current.version };
    readState.current = state;
    const restore = () => {
      try {
        const saved = readCampaignJournal(window.localStorage);
        if (currentJournal.current && !sameCampaignJournal(saved, currentJournal.current)) throw new Error('The pending campaign request changed.');
        currentJournal.current = saved;
        setJournal(saved); setStorageError(null);
        if (saved) { setName(saved.body.name); setAudience(saved.body.customerIds); }
      } catch { setStorageError('Browser storage is unavailable or the saved campaign request is invalid. New campaigns are blocked until the original request can be read safely.'); }
      setRestored(true);
    };
    restore(); window.addEventListener('storage', restore);
    void getCustomers().then((result) => { if (generation.current === scope) setCustomers(result.data); }).catch((error) => { if (generation.current === scope) setCustomerError(errorMessage(error)); });
    async function read() {
      if (document.hidden) return;
      if (state.pending) { state.again = true; return; }
      state.pending = true;
      const version = state.version;
      const original = currentReceipt.current;
      try {
        const [campaigns, selected] = await Promise.allSettled([getQueuedCampaigns(), original ? getQueuedCampaign(original.id) : Promise.resolve(null)]);
        if (campaigns.status === 'rejected') throw campaigns.reason;
        if (selected.status === 'rejected') throw selected.reason;
        const checked = validateCampaignList(campaigns.value.data);
        const selectedSnapshot = selected.value ? validateCampaignSnapshot(selected.value.data, original!) : null;
        if (selected.value && (typeof selected.value.data.asOf !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(selected.value.data.asOf) || !Number.isFinite(Date.parse(selected.value.data.asOf)))) throw new Error('The current campaign check has no valid timestamp.');
        if (generation.current === scope && version === state.version) { setList(checked); setDetail(selectedSnapshot); setReadError(null); }
      } catch (error) { if (generation.current === scope && version === state.version) setReadError(errorMessage(error)); }
      finally {
        state.pending = false;
        if (generation.current === scope && state.again) { state.again = false; refresh.current?.(); }
      }
    }
    refresh.current = () => void read(); void read();
    const timer = window.setInterval(() => { if (!state.pending) void read(); }, 5000);
    const visibleRefresh = () => { if (!document.hidden) void read(); };
    window.addEventListener('focus', visibleRefresh); document.addEventListener('visibilitychange', visibleRefresh);
    return () => { generation.current++; refresh.current = null; window.clearInterval(timer); window.removeEventListener('storage', restore); window.removeEventListener('focus', visibleRefresh); document.removeEventListener('visibilitychange', visibleRefresh); };
  }, [actorId]);

  async function submit(event?: FormEvent, recover = false) {
    event?.preventDefault();
    if (mutationPending.current || !restored || storageError || receipt) return;
    let draft;
    if (!recover && !journal) {
      try { draft = normalizeCampaignBody(name, audience, createIdempotencyKey('queued-campaign')); }
      catch (error) { setMutationError(errorMessage(error)); return; }
    }
    let saved: CampaignJournal;
    try {
      const existing = readCampaignJournal(window.localStorage);
      if (existing) {
        currentJournal.current = existing; setJournal(existing); setName(existing.body.name); setAudience(existing.body.customerIds);
        if (!recover || existing.actorId !== actorId || !sameCampaignJournal(existing, journal!)) { setMutationError('A saved request is pending. Recover it as ' + (existing.actorId === 'operator_demo' ? 'Operator' : 'Manager') + ' before creating another campaign.'); return; }
        saved = existing;
      } else {
        if (recover || journal) throw new Error('The original saved request is missing. Submission is blocked.');
        saved = { version: 1, org: 'northline', actorId, body: draft! };
        window.localStorage.setItem(QUEUED_CAMPAIGN_JOURNAL_KEY, JSON.stringify(saved));
        if (!sameCampaignJournal(readCampaignJournal(window.localStorage), saved)) throw new Error('The campaign request could not be saved safely.');
        currentJournal.current = saved; setJournal(saved); setName(saved.body.name); setAudience(saved.body.customerIds);
      }
    } catch (error) { setStorageError(errorMessage(error)); return; }
    mutationPending.current = true; setSubmitting(true); setMutationError(null);
    const scope = generation.current;
    try {
      const result = await createQueuedCampaign(saved.body, saved.actorId);
      const checked = validateCampaignReceipt(result.data, saved.body);
      if (generation.current !== scope) return;
      setReceipt(checked); currentReceipt.current = checked; setDetail(null);
      try {
        if (!sameCampaignJournal(readCampaignJournal(window.localStorage), saved)) throw new Error('The saved request changed. New campaigns remain blocked.');
        window.localStorage.removeItem(QUEUED_CAMPAIGN_JOURNAL_KEY);
        if (readCampaignJournal(window.localStorage) !== null) throw new Error('The saved request could not be retired.');
        currentJournal.current = null; setJournal(null);
      } catch (error) { setStorageError(errorMessage(error)); }
      readState.current.version++; refresh.current?.();
    } catch (error) { if (generation.current === scope) setMutationError((isUncertainMutationError(error) ? 'The submission response is unconfirmed. Keep this saved request and recover the same action. ' : 'This submission was declined. The original request remains saved; resolve the issue and recover it. ') + errorMessage(error)); }
    finally { if (generation.current === scope) { mutationPending.current = false; setSubmitting(false); } }
  }

  const frozen = !restored || !!journal || !!storageError || submitting || !!receipt;
  const ownPending = journal?.actorId === actorId;
  const campaigns = list?.campaigns ?? [];
  const shown = detail ? [detail, ...campaigns.filter((item) => item.receipt.id !== detail.receipt.id)] : campaigns;
  return <div className={styles.workspace}>
    <section className={styles.compose} aria-labelledby="campaign-create-title">
      <div className="eyebrow">NEW CAMPAIGN</div><h2 id="campaign-create-title">Queue a personal introduction</h2>
      <p className={styles.note}>Selected customers receive personalized messages and product cards when their messaging preferences and connection allow it.</p>
      {storageError && <p className={styles.error} role="alert">{storageError}</p>}
      {mutationError && <p className={styles.error} role="alert">{mutationError}</p>}
      {journal && !receipt && <div className={styles.pending} role="status"><strong>Saved request pending · {journal.actorId === 'operator_demo' ? 'Operator' : 'Manager'}</strong><p>{journal.body.name} · {journal.body.customerIds.length} {journal.body.customerIds.length === 1 ? 'customer' : 'customers'}. The name and audience are frozen until this exact request is recovered.</p>{ownPending ? <button type="button" className="button button-secondary" disabled={submitting || !!storageError} onClick={() => void submit(undefined, true)}>{submitting ? 'Recovering request…' : 'Recover saved campaign request'}</button> : <p>Switch to {journal.actorId === 'operator_demo' ? 'Operator' : 'Manager'} to recover the original action. New campaigns are blocked for this role too.</p>}</div>}
      <form onSubmit={(event) => void submit(event)}>
        <label className={styles.name}>Internal campaign name<input name="campaignName" value={name} maxLength={120} disabled={frozen} onChange={(event) => setName(event.target.value)} aria-describedby="campaign-name-note" required /></label>
        <p className={styles.note} id="campaign-name-note">For your team’s reference. Customers won’t see this name.</p>
        <fieldset className={styles.audience} disabled={frozen}><legend>Choose customers <span>{audience.length} / 10 selected</span></legend>
          {!customers && !customerError && <p role="status">Loading customer preferences…</p>}
          {customerError && <p className={styles.error} role="alert">{customerError}</p>}
          {customers?.length === 0 && <p>No customers are available.</p>}
          {customers?.map((customer) => <label className={styles.customer} key={customer.id}><input type="checkbox" checked={audience.includes(customer.id)} disabled={!audience.includes(customer.id) && audience.length >= 10} onChange={(event) => setAudience((ids) => event.target.checked ? [...ids, customer.id] : ids.filter((id) => id !== customer.id))} /><span><strong>{customer.name}</strong><small>{customer.preferredStyles.join(' · ') || 'No styles saved'} · {customer.preferredColors.join(' · ') || 'No colors saved'} · Budget ${(customer.budgetCents / 100).toFixed(0)}</small></span></label>)}
        </fieldset>
        {!receipt && <button className="button button-primary" type="submit" disabled={frozen || !customers || !!customerError || !name.trim() || audience.length < 1}>{submitting ? 'Queueing messages…' : 'Queue personalized messages'}</button>}
      </form>
      {receipt && <div className={styles.receipt} role="status"><strong>Campaign saved · {receipt.name}</strong><p>{receipt.recipients.length} {receipt.recipients.length === 1 ? 'customer' : 'customers'} selected. Follow each message status below.</p><details><summary>Campaign reference</summary><code>{receipt.id}</code><p>Created <time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString()}</time></p></details><button type="button" className="button button-secondary" disabled={!!storageError || !!journal} onClick={() => { try { if (readCampaignJournal(window.localStorage)) throw new Error('A saved request is still pending.'); setReceipt(null); currentReceipt.current = null; setDetail(null); setName(''); setAudience([]); setMutationError(null); readState.current.version++; refresh.current?.(); } catch (error) { setStorageError(errorMessage(error)); } }}>Create another campaign</button></div>}
      <Link className={styles.secondaryLink} href="/campaigns">Saved Fall Edit preview</Link>
    </section>
    <section className={styles.history} aria-labelledby="campaign-history-title"><header><div><div className="eyebrow">SAVED CAMPAIGNS</div><h2 id="campaign-history-title">Audience and outcomes</h2></div><button className="button button-secondary" type="button" onClick={() => refresh.current?.()}>Refresh status</button></header>
      {readError && <p className={styles.error} role="alert">Current campaign status is unavailable. {list || detail ? 'Showing a historical snapshot; outcomes may have changed. ' : 'No verified current snapshot is available. '}{readError}</p>}
      {!list && !readError && <p role="status">Loading saved campaigns…</p>}
      {list && <p className={styles.note}>Showing {list.campaigns.length} newest of {list.total} campaigns · {readError ? 'Historical snapshot' : 'Checked'} <time dateTime={list.asOf}>{new Date(list.asOf).toLocaleString()}</time>.</p>}
      {list && list.total === 0 && !detail && <p className={styles.empty}>No campaigns have been queued. Choose the first audience to get started.</p>}
      {shown.map((campaign) => <CampaignStatus key={campaign.receipt.id} campaign={campaign} />)}
    </section>
  </div>;
}
function CampaignStatus({ campaign }: { campaign: QueuedCampaignSnapshot }) {
  const counts = campaignCounts(campaign.members);
  return <article className={styles.campaign}><h3>{campaign.receipt.name}</h3><p className={styles.note}>{campaign.receipt.recipients.length} {campaign.receipt.recipients.length === 1 ? 'customer' : 'customers'} · Created <time dateTime={campaign.receipt.createdAt}>{new Date(campaign.receipt.createdAt).toLocaleString()}</time></p><dl className={styles.counts}>{Object.entries(counts).filter(([, value]) => value > 0).map(([key, value]) => <div key={key}><dt>{({ accepted: 'Accepted by Telegram', failed: 'Failed', queued: 'Queued', running: 'Running', attention: 'Needs attention', skipped: 'Skipped', cancelled: 'Cancelled' })[key]}</dt><dd>{value}</dd></div>)}</dl><details open={campaign.members.length <= 3}><summary>Inspect {campaign.members.length} {campaign.members.length === 1 ? 'member' : 'members'}</summary><ul className={styles.members}>{campaign.members.map((member) => { const copy = customerExperienceCopy(member); return <li key={member.id}><div><Link href={'/customers/' + encodeURIComponent(member.customerId)}>{member.customerName}</Link><strong>{copy.label}</strong><p>{copy.detail}</p></div></li>; })}</ul></details><code className={styles.id}>{campaign.receipt.id}</code></article>;
}
