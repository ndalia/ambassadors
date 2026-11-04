'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CampaignBatchActionReceipt,
  CampaignBatchDetail,
  CampaignBatchList,
  CampaignBatchRecipientPage,
  CampaignBatchReceipt,
} from '@/contracts/campaign-batches';
import { ApiError, createIdempotencyKey, request as apiRequest } from '@/lib/api-client';
import { useDemoSession } from './DemoSessionProvider';
import { PageTitle } from './PageTitle';
import styles from './CampaignBatchWorkspace.module.css';

const DEFAULT_DRAFT_NAME = 'Spring synthetic outreach';
const DEFAULT_SOURCE_VERSION = 'spring-2026-v1';
const DEFAULT_CONTENT = 'A synthetic offer for a customer operations rehearsal.';

async function request<T>(path: string, input?: unknown): Promise<T> {
  return (await apiRequest<T>(path, input)).data;
}

function key(prefix: string) {
  return createIdempotencyKey(prefix);
}

type MutationFence = { revision: number; actor: string | null };

export function CampaignBatchWorkspace() {
  const { authMode, persona, workspaceRole, busy, restoring, customers } = useDemoSession();
  const [detail, setDetail] = useState<CampaignBatchDetail | null>(null);
  const [batches, setBatches] = useState<CampaignBatchList | null>(null);
  const [recipients, setRecipients] = useState<CampaignBatchRecipientPage | null>(null);
  const [name, setName] = useState(DEFAULT_DRAFT_NAME);
  const [sourceVersion, setSourceVersion] = useState(DEFAULT_SOURCE_VERSION);
  const [content, setContent] = useState(DEFAULT_CONTENT);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [recipientCursor, setRecipientCursor] = useState<string | null>(null);
  const [batchCursor, setBatchCursor] = useState<string | null>(null);
  const [batchPageCursor, setBatchPageCursor] = useState<string | null>(null);
  const [batchCursorStack, setBatchCursorStack] = useState<(string | null)[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);
  const [knownRecipientCustomerIds, setKnownRecipientCustomerIds] = useState<Set<string>>(() => new Set());
  const generation = useRef(0);
  const mutationSequence = useRef(0);
  const selectedBatchIdRef = useRef<string | null>(null);
  const initializedAudienceBatch = useRef<string | null>(null);
  const batchPageCursorRef = useRef<string | null>(null);
  const actorRef = useRef(persona);
  actorRef.current = persona;

  const localOnly = authMode === 'local-demo';
  const manager = workspaceRole === 'manager' && persona === 'manager_demo';
  const visibleCustomers = customers.slice(0, 20);
  const isFreshMutation = useCallback(
    (fence: MutationFence) => generation.current === fence.revision && persona === fence.actor,
    [persona],
  );

  const refresh = useCallback(async (batchId?: string, cursor?: string | null) => {
    if (!persona || !localOnly) return;
    const current = ++generation.current;
    const pageCursor = cursor === undefined ? batchPageCursorRef.current : cursor;
    if (cursor !== undefined) {
      batchPageCursorRef.current = cursor;
      setBatchPageCursor(cursor);
      if (cursor === null) setBatchCursorStack([]);
    }
    try {
      const list = await request<CampaignBatchList>(
        '/campaign-batches?limit=20' + (pageCursor ? '&cursor=' + encodeURIComponent(pageCursor) : ''),
      );
      if (current !== generation.current) return;
      setBatches(list);
      setBatchCursor(list.nextCursor);

      const selected = batchId ?? selectedBatchIdRef.current ?? list.items[0]?.id;
      if (!selected) {
        selectedBatchIdRef.current = null;
        setSelectedBatchId(null);
        setDetail(null);
        setRecipients(null);
        setRecipientCursor(null);
        setKnownRecipientCustomerIds(new Set());
        return;
      }
      if (selectedBatchIdRef.current !== selected) {
        selectedBatchIdRef.current = selected;
        initializedAudienceBatch.current = null;
        setSelectedBatchId(selected);
        setKnownRecipientCustomerIds(new Set());
      }

      const [next, page] = await Promise.all([
        request<CampaignBatchDetail>('/campaign-batches/' + encodeURIComponent(selected)),
        request<CampaignBatchRecipientPage>('/campaign-batches/' + encodeURIComponent(selected) + '/recipients?limit=50'),
      ]);
      if (current !== generation.current) return;
      setSelectedBatchId(selected);
      setDetail(next);
      setRecipients(page);
      setKnownRecipientCustomerIds(previous => new Set([...previous, ...page.items.map(item => item.customerId)]));
      setRecipientCursor(page.nextCursor);
      setError(null);
    } catch (reason) {
      if (current === generation.current) {
        setError(reason instanceof Error ? reason.message : 'Campaign status is unavailable.');
      }
    }
  }, [localOnly, persona]);

  useEffect(() => {
    generation.current++;
    mutationSequence.current++;
    selectedBatchIdRef.current = null;
    initializedAudienceBatch.current = null;
    batchPageCursorRef.current = null;
    setSelectedBatchId(null);
    setDetail(null);
    setRecipients(null);
    setRecipientCursor(null);
    setKnownRecipientCustomerIds(new Set());
    setBatchPageCursor(null);
    setBatchCursorStack([]);
    setError(null);
    setMessage(null);
    setBusyAction(null);
    setSelectedCustomerIds([]);
    void refresh(undefined, null);
    return () => {
      generation.current++;
      mutationSequence.current++;
    };
  }, [persona, localOnly, refresh]);

  useEffect(() => {
    if (
      !detail ||
      detail.state !== 'draft' ||
      !recipients ||
      !customers.length ||
      initializedAudienceBatch.current === detail.id
    ) return;
    initializedAudienceBatch.current = detail.id;
    setSelectedCustomerIds(
      customers
        .slice(0, 20)
        .filter(customer => !knownRecipientCustomerIds.has(customer.id))
        .map(customer => customer.id),
    );
  }, [customers, detail?.id, detail?.state, knownRecipientCustomerIds, recipients]);

  useEffect(() => {
    if (!detail || detail.state === 'completed' || detail.state === 'cancelled' || busyAction) return;
    const timer = window.setInterval(() => {
      void refresh(detail.id);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [busyAction, detail, refresh]);

  async function perform(label: string, action: (fence: MutationFence) => Promise<void>) {
    if (busyAction) return;
    const fence = { revision: generation.current, actor: persona };
    const mutation = ++mutationSequence.current;
    setBusyAction(label);
    setError(null);
    setMessage(null);
    try {
      await action(fence);
    } catch (reason) {
      if (isFreshMutation(fence)) {
        setError(reason instanceof Error ? reason.message : 'The campaign action failed.');
      }
    } finally {
      if (mutationSequence.current === mutation && actorRef.current === fence.actor) {
        setBusyAction(null);
      }
    }
  }

  async function createDraft() {
    await perform('create', async fence => {
      const result = await request<CampaignBatchReceipt>('/campaign-batches', {
        name,
        sourceVersion,
        content,
        idempotencyKey: key('campaign-batch-create'),
        expectedActorId: persona,
      });
      if (!isFreshMutation(fence)) return;
      selectedBatchIdRef.current = result.id;
      initializedAudienceBatch.current = null;
      setSelectedBatchId(result.id);
      setDetail(null);
      setRecipients(null);
      setRecipientCursor(null);
      setKnownRecipientCustomerIds(new Set());
      setSelectedCustomerIds([]);
      setMessage('Synthetic draft saved. Append a bounded audience before launch.');
      await refresh(result.id, null);
    });
  }

  async function appendRecipients() {
    if (!detail) return;
    await perform('append', async fence => {
      const available = selectedCustomerIds.filter(id => !knownRecipientCustomerIds.has(id));
      const count = Math.min(100, 10000 - detail.recipientCount, available.length);
      if (!count) throw new Error('Choose existing customers before appending this bounded audience.');
      const appendedIds = available.slice(0, count);
      let next: CampaignBatchDetail;
      try {
        next = await request<CampaignBatchDetail>('/campaign-batches/' + encodeURIComponent(detail.id) + '/recipients', {
          expectedVersion: detail.version,
          customerIds: appendedIds,
          idempotencyKey: key('campaign-batch-append'),
          expectedActorId: persona,
        });
      } catch (reason) {
        if (reason instanceof ApiError && reason.code === 'CONFLICT') {
          await refresh(detail.id);
          if (actorRef.current === fence.actor) {
            setSelectedCustomerIds([]);
            setError('A selected customer is already in this batch. The member page was refreshed; choose a different customer.');
          }
          return;
        }
        throw reason;
      }
      if (!isFreshMutation(fence)) return;
      setDetail(next);
      setKnownRecipientCustomerIds(previous => new Set([...previous, ...appendedIds]));
      setSelectedCustomerIds([]);
      setMessage(`Appended ${count} existing customers to the synthetic rehearsal.`);
      await refresh(next.id);
    });
  }

  async function launch() {
    if (!detail) return;
    await perform('launch', async fence => {
      const receipt = await request<CampaignBatchActionReceipt>('/campaign-batches/' + encodeURIComponent(detail.id) + '/launch', {
        expectedVersion: detail.version,
        contentDigest: detail.contentDigest,
        recipientCount: detail.recipientCount,
        idempotencyKey: key('campaign-batch-launch'),
        expectedActorId: 'manager_demo',
      });
      if (!isFreshMutation(fence)) return;
      setMessage(`Launch approved for ${receipt.affectedRecipients} synthetic recipients.`);
      await refresh(detail.id);
    });
  }

  async function cancel() {
    if (!detail) return;
    await perform('cancel', async fence => {
      const receipt = await request<CampaignBatchActionReceipt>('/campaign-batches/' + encodeURIComponent(detail.id) + '/cancel', {
        expectedVersion: detail.version,
        idempotencyKey: key('campaign-batch-cancel'),
        expectedActorId: 'manager_demo',
      });
      if (!isFreshMutation(fence)) return;
      setMessage(`Cancelled ${receipt.affectedRecipients} unstarted recipients.`);
      await refresh(detail.id);
    });
  }

  async function tick() {
    if (!detail) return;
    await perform('tick', async fence => {
      const result = await request<{ processed: boolean }>('/campaign-batches/' + encodeURIComponent(detail.id) + '/tick', {
        expectedVersion: detail.version,
        idempotencyKey: key('campaign-batch-tick'),
        expectedActorId: 'manager_demo',
      });
      if (!isFreshMutation(fence)) return;
      setMessage(result.processed ? 'Advanced one fake delivery.' : 'No eligible recipient is ready.');
      await refresh(detail.id);
    });
  }

  async function replay() {
    if (!detail || !recipients) return;
    const ids = recipients.items.filter(item => item.state === 'failed').map(item => item.id);
    if (!ids.length) {
      setError('There are no safe fake-provider failures to replay. Unknown outcomes remain blocked.');
      return;
    }
    await perform('replay', async fence => {
      const receipt = await request<CampaignBatchActionReceipt>('/campaign-batches/' + encodeURIComponent(detail.id) + '/replay', {
        expectedVersion: detail.version,
        recipientIds: ids,
        idempotencyKey: key('campaign-batch-replay'),
        expectedActorId: 'manager_demo',
      });
      if (!isFreshMutation(fence)) return;
      setMessage(`Requeued ${receipt.affectedRecipients} failed recipients with their original identities.`);
      await refresh(detail.id);
    });
  }

  async function nextRecipients() {
    if (!detail || !recipientCursor) return;
    await perform('page', async fence => {
      const page = await request<CampaignBatchRecipientPage>('/campaign-batches/' + encodeURIComponent(detail.id) + '/recipients?limit=50&cursor=' + encodeURIComponent(recipientCursor));
      if (!isFreshMutation(fence)) return;
      setRecipients(page);
      setKnownRecipientCustomerIds(previous => new Set([...previous, ...page.items.map(item => item.customerId)]));
      setRecipientCursor(page.nextCursor);
    });
  }

  async function nextBatches() {
    if (!batchCursor) return;
    const currentPageCursor = batchPageCursorRef.current;
    await perform('batch-page', async fence => {
      if (!isFreshMutation(fence)) return;
      setBatchCursorStack(previous => [...previous, currentPageCursor]);
      await refresh(selectedBatchIdRef.current ?? undefined, batchCursor);
    });
  }

  async function previousBatches() {
    if (!batchCursorStack.length) return;
    const previousCursor = batchCursorStack[batchCursorStack.length - 1] ?? null;
    await perform('batch-page', async fence => {
      if (!isFreshMutation(fence)) return;
      setBatchCursorStack(previous => previous.slice(0, -1));
      await refresh(selectedBatchIdRef.current ?? undefined, previousCursor);
    });
  }

  function selectBatch(id: string) {
    if (busyAction) return;
    generation.current++;
    selectedBatchIdRef.current = id;
    initializedAudienceBatch.current = null;
    setSelectedBatchId(id);
    setDetail(null);
    setRecipients(null);
    setRecipientCursor(null);
    setKnownRecipientCustomerIds(new Set());
    setSelectedCustomerIds([]);
    setError(null);
    setMessage(null);
    void refresh(id);
  }

  function startNewDraft() {
    if (busyAction) return;
    generation.current++;
    mutationSequence.current++;
    selectedBatchIdRef.current = null;
    initializedAudienceBatch.current = null;
    setSelectedBatchId(null);
    setDetail(null);
    setRecipients(null);
    setRecipientCursor(null);
    setKnownRecipientCustomerIds(new Set());
    setSelectedCustomerIds([]);
    setName(DEFAULT_DRAFT_NAME);
    setSourceVersion(DEFAULT_SOURCE_VERSION);
    setContent(DEFAULT_CONTENT);
    setError(null);
    setMessage(null);
  }

  const selected = detail;
  const countLabel = useMemo(
    () => selected ? `${selected.recipientCount.toLocaleString()} synthetic recipients` : 'No draft selected',
    [selected],
  );

  if (authMode === 'supabase') {
    return <>
      <PageTitle eyebrow="CAMPAIGN OPERATIONS" title="Synthetic campaigns" description="Campaign rehearsal is available in the local demo workspace only." />
      <p className={styles.disclosure}>Hosted staff data remains separate from this provider-free synthetic rehearsal.</p>
    </>;
  }
  if (!persona || busy || restoring) {
    return <>
      <PageTitle eyebrow="CAMPAIGN OPERATIONS" title="Synthetic campaigns" description="Prepare a bounded audience and rehearse durable delivery." />
      <p role="status">Choose a staff role to load campaign batches.</p>
    </>;
  }

  return <>
    <PageTitle eyebrow="CAMPAIGN OPERATIONS" title="Synthetic campaigns" description="Prepare a bounded audience, approve the exact content, and rehearse delivery with a fake transport." />
    <div className={styles.workspace}>
      <section className={styles.panel} aria-labelledby="batch-create-title">
        <div className="eyebrow">SYNTHETIC REHEARSAL</div>
        <h2 id="batch-create-title">Prepare a campaign draft</h2>
        <p className={styles.note}>Each append adds at most 100 recipients. This rehearsal never sends SMS, Telegram, or commerce actions.</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {message && <p className={styles.success} role="status">{message}</p>}
        {manager && !selected && !selectedBatchId && <div className={styles.form}>
          <label>Internal name<input value={name} onChange={event => setName(event.target.value)} maxLength={120} /></label>
          <label>Source version<input value={sourceVersion} onChange={event => setSourceVersion(event.target.value)} maxLength={120} /></label>
          <label>Exact approved content<textarea value={content} onChange={event => setContent(event.target.value)} maxLength={16000} /></label>
          <button className="button button-primary" type="button" disabled={!!busyAction || !name.trim() || !sourceVersion.trim() || !content} onClick={() => void createDraft()}>{busyAction === 'create' ? 'Saving draft…' : 'Create synthetic draft'}</button>
        </div>}
        {!selected && selectedBatchId && <p role="status">Loading the selected campaign batch…</p>}
        {!manager && !selected && !selectedBatchId && <p className={styles.empty}>Managers create and launch synthetic drafts. You can inspect their progress here.</p>}
        {selected && <>
          <p className={styles.note}><strong>{selected.name}</strong> · {countLabel} · version {selected.version} · <span className={styles.badge}>{selected.state}</span></p>
          <p className={styles.note}>Exact content for approval: <code>{selected.content}</code></p>
          {manager && selected.state === 'draft' && <fieldset className={styles.audience}>
            <legend>Choose existing customers <span>{selectedCustomerIds.length} selected · first {visibleCustomers.length} available here</span></legend>
            {visibleCustomers.map(customer => {
              const alreadyAdded = knownRecipientCustomerIds.has(customer.id);
              return <label className={styles.checkbox} key={customer.id}>
                <input
                  type="checkbox"
                  disabled={alreadyAdded}
                  checked={!alreadyAdded && selectedCustomerIds.includes(customer.id)}
                  onChange={event => setSelectedCustomerIds(current => event.target.checked ? [...current, customer.id] : current.filter(id => id !== customer.id))}
                />
                <span>{customer.name}<small>{alreadyAdded ? 'Already in this batch' : customer.id}</small></span>
              </label>;
            })}
            {customers.length > visibleCustomers.length && <small className={styles.note}>This picker is intentionally bounded to the first 20 existing customers; it never invents recipient IDs.</small>}
          </fieldset>}
          <div className={styles.toolbar}>
            {manager && <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={startNewDraft}>New draft</button>}
            {manager && selected.state === 'draft' && <button className="button button-secondary" type="button" disabled={!!busyAction || selected.recipientCount >= 10000 || selectedCustomerIds.length === 0} onClick={() => void appendRecipients()}>{busyAction === 'append' ? 'Appending…' : 'Append selected customers (max 100)'}</button>}
            {manager && selected.state === 'draft' && selected.recipientCount > 0 && <button className="button button-primary" type="button" disabled={!!busyAction} onClick={() => void launch()}>{busyAction === 'launch' ? 'Approving…' : 'Approve and launch'}</button>}
            {manager && ['queued', 'running', 'needs_attention'].includes(selected.state) && <>
              <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={() => void tick()}>{busyAction === 'tick' ? 'Advancing…' : 'Advance fake delivery'}</button>
              <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={() => void cancel()}>{busyAction === 'cancel' ? 'Cancelling…' : 'Cancel unstarted'}</button>
            </>}
            {manager && ['running', 'needs_attention'].includes(selected.state) && <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={() => void replay()}>{busyAction === 'replay' ? 'Replaying…' : 'Retry safe failures'}</button>}
          </div>
          {selected.state === 'needs_attention' && <p className={styles.disclosure}>Unknown provider outcomes stay blocked. Only explicit fake-provider rejections can be replayed.</p>}
        </>}
      </section>

      <section className={styles.panel} aria-labelledby="batch-status-title">
        <header><div className="eyebrow">DURABLE PROGRESS</div><h2 id="batch-status-title">Campaign batches</h2></header>
        {batches?.items.map(item => <article className={styles.batch} key={item.id}>
          <h3>{item.name}<span className={styles.badge}>{item.state}</span></h3>
          <p className={styles.note}>{item.recipientCount.toLocaleString()} recipients · version {item.version}</p>
          <button className="button button-secondary" type="button" disabled={!!busyAction} aria-pressed={selectedBatchId === item.id} onClick={() => selectBatch(item.id)}>{selectedBatchId === item.id ? 'Selected' : 'Open'}</button>
          {detail?.id === item.id && <>
            <dl className={styles.counts}>
              <div><dt>Accepted</dt><dd>{detail.completedCount}</dd></div>
              <div><dt>Failed</dt><dd>{detail.failedCount}</dd></div>
              <div><dt>Needs attention</dt><dd>{detail.attentionCount}</dd></div>
              <div><dt>Queued</dt><dd>{detail.queuedCount}</dd></div>
            </dl>
            {recipients && <>
              <ul className={styles.members}>{recipients.items.map(member => <li key={member.id}><span><code>{member.customerId}</code><br /><small>Attempt {member.attempt} · {member.state}</small></span><small>{member.lastErrorCode ?? 'No error'}</small></li>)}</ul>
              <div className={styles.pager}><small>Showing {recipients.items.length} of {recipients.total.toLocaleString()}</small>{recipientCursor && <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={() => void nextRecipients()}>Next recipients</button>}</div>
            </>}
          </>}
        </article>)}
        {batches && !batches.items.length && <p className={styles.empty}>No synthetic batches yet.</p>}
        {!batches && !error && <p role="status">Loading campaign batches…</p>}
        {batches && <div className={styles.pager}>
          <small>Page starts at {batchPageCursor ? 'the selected cursor' : 'the beginning'} · {batches.total.toLocaleString()} total batches</small>
          <span className={styles.pagerActions}>
            <button className="button button-secondary" type="button" disabled={!!busyAction || !batchCursorStack.length} onClick={() => void previousBatches()}>Previous campaign batches</button>
            {batchCursor && <button className="button button-secondary" type="button" disabled={!!busyAction} onClick={() => void nextBatches()}>Next campaign batches</button>}
          </span>
        </div>}
        <p className={styles.disclosure}>Synthetic transport only · no live provider call · no simulated purchase effect.</p>
      </section>
    </div>
  </>;
}
