'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BrainCircuit, Check, Play, RefreshCw } from 'lucide-react';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
import { PageTitle } from '@/components/PageTitle';
import { TelegramFeedbackRefreshStatus } from '@/components/TelegramFeedbackRefreshStatus';
import { TelegramDeliveryPanel } from '@/components/TelegramDeliveryPanel';
import { A2UITaskSurface } from '@/components/A2UITaskSurface';
import { CustomerReasoningPanel } from '@/components/CustomerReasoningPanel';
import { CustomerExperienceControl } from '@/components/CustomerExperienceControl';
import type { CustomerTaskActionInput } from '@/lib/client/task-surface-action';
import { useSelectedRecommendationPreview } from '@/lib/client/use-selected-recommendation-preview';
import { useAgentLabRanking } from '@/lib/client/use-agent-lab-ranking';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { productVisuals } from '@/fixtures/product-visuals';
import { summarizeAgentCard, type AgentCardSummary } from '@/lib/client/agent-lab';
import {
  ApiError, advanceCustomerAgentTask, bootstrapCustomerAgent, cancelCustomerAgentTask,
  createCustomerAgentTask, createIdempotencyKey, errorMessage, getAgentCard, getCatalog, getCustomerAgentTask,
  getCustomerBrain, getCustomerTaskSurface, getCustomerOutreachDraft, getCustomerTaskReasoning, generateCustomerTaskReasoning, submitCustomerTaskAction, isStaffPersona,
  type CustomerAgentTaskView, type CustomerBrainView, type CustomerTaskSurface,
} from '@/lib/api-client';
import type { CustomerExperience, CustomerOutreachDraft, CustomerTaskReasoning, Product } from '@/contracts';

const TASK_KEY = 'ambassadors.agentTask.';

export default function AgentLab() {
  const { authMode } = useDemoSession();
  return authMode === 'supabase' ? <HostedFeatureNotice title="Conversations" description="Messaging, Agent Lab and external-agent access are unavailable in this invited workspace." /> : <LocalAgentLab />;
}
function LocalAgentLab() {
  const { persona, selectedCustomerId, customers: workspaceCustomers, selectCustomer, busy: switching } = useDemoSession();
  const customerId = selectedCustomerId || null;
  const agentScope = isStaffPersona(persona) ? selectedCustomerId : undefined;
  const scope = JSON.stringify([persona, customerId]);
  const [inspectedScope, setInspectedScope] = useState<string | null>(null);
  const inspecting = inspectedScope === scope;
  const inspection = useMemo(() => ({ scope, open: inspecting }), [scope, inspecting]);
  const currentInspection = useRef(inspection); currentInspection.current = inspection;
  const loadSequence = useRef(0);
  useEffect(() => { setInspectedScope(null); }, [scope]);
  useEffect(() => {
    currentInspection.current = inspection;
    return () => { if (currentInspection.current === inspection) currentInspection.current = { ...inspection, open: false }; loadSequence.current++; };
  }, [inspection]);
  const [agentCard, setAgentCard] = useState<AgentCardSummary | null>(null);
  const [agentCardError, setAgentCardError] = useState<string | null>(null);
  useEffect(() => { let active = true; void getAgentCard().then((value) => { if (active) setAgentCard(summarizeAgentCard(value)); }).catch((reason) => { if (active) setAgentCardError(errorMessage(reason)); }); return () => { active = false; }; }, []);
  const [brains, setBrains] = useState<Record<string, CustomerBrainView>>({});
  const [tasks, setTasks] = useState<Record<string, CustomerAgentTaskView>>({});
  const [surfaces, setSurfaces] = useState<Record<string, CustomerTaskSurface>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const ranking = useAgentLabRanking(customerId, persona, workspaceCustomers.map((customer) => customer.id));
  const preview = useSelectedRecommendationPreview(workspaceCustomers.some((customer) => customer.id === customerId) ? customerId : null, persona);
  const personalEdits = ranking.views;
  const customers = workspaceCustomers.map((savedProfile) => {
    const rankedContext = savedProfile.id === customerId ? ranking.view ?? personalEdits[savedProfile.id] : personalEdits[savedProfile.id];
    const profile = savedProfile.id === customerId && rankedContext ? rankedContext.customer : savedProfile;
    const observed = persona === 'operator_demo' && savedProfile.id === customerId;
    const edit = observed ? preview.view?.recommendations.slice(0, 3) ?? [] : rankedContext?.recommendations.slice(0, 3) ?? [];
    return { id: profile.id, name: profile.name.split(' ')[0], fullName: profile.name,
      initials: profile.name.split(' ').map((part) => part[0]).join('').slice(0, 2), consented: profile.consented, style: (profile.beauty?.routineInterests ?? profile.preferredStyles).slice(0, 2).join(' · '),
      beauty: profile.beauty, detail: profile.beauty ? profile.beauty.productPreferences.join(' · ') : 'Size ' + profile.size + ' · ' + profile.preferredColors.join(', '), budget: '$' + (profile.budgetCents / 100).toFixed(0), color: 'cream',
      productId: edit[0]?.product.id, edit, rankedContext, observed,
    };
  });
  const [drafts, setDrafts] = useState<Record<string, CustomerOutreachDraft>>({});
  const [busy, setBusy] = useState(false);
  const [experiences, setExperiences] = useState<Record<string, CustomerExperience | null>>({});
  const [pendingExperiences, setPendingExperiences] = useState<Record<string, boolean>>({});
  const experiencePendingChanged = useCallback((id: string, pending: boolean) => setPendingExperiences((current) => ({ ...current, [persona + ':' + id]: pending })), [persona]);
  const experienceChanged = useCallback((id: string, command: CustomerExperience | null) => setExperiences((current) => ({ ...current, [persona + ':' + id]: command })), [persona]);
  const managedStatusLoaded = Boolean(customerId && Object.hasOwn(experiences, persona + ':' + customerId));
  const managedExperience = customerId ? experiences[persona + ':' + customerId] : null;
  const managedReadOnly = Boolean(managedExperience) || Boolean(customerId && pendingExperiences[persona + ':' + customerId]) || isStaffPersona(persona) && !managedStatusLoaded;
  const [reasoningBusy, setReasoningBusy] = useState(false);
  const [reasonings, setReasonings] = useState<Record<string, CustomerTaskReasoning>>({});
  const [reasoningError, setReasoningError] = useState<string | null>(null);
  const [transportBusy, setTransportBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const brain = customerId ? brains[customerId] : undefined;
  const savedTask = customerId ? tasks[customerId] : undefined;
  const task = managedExperience ? savedTask?.id === managedExperience.taskId ? savedTask : undefined : savedTask;
  const surface = customerId ? surfaces[customerId] : undefined;
  const savedReasoning = task ? reasonings[task.id] : undefined;
  const reasoning = savedReasoning?.taskVersion === task?.version ? savedReasoning : undefined;
  const reasoningRequired = task?.state === 'input_required' && task.checkpoint.step === 'proposals_ready';
  const savedDraft = customerId ? drafts[customerId] : undefined;
  const draft = savedDraft?.taskId === task?.id && savedDraft?.version === task?.version ? savedDraft : undefined;

  function actionKey(action: string) {
    let value = keys.current.get(action);
    if (!value) { value = createIdempotencyKey(action); keys.current.set(action, value); }
    return value;
  }

  const load = useCallback(async () => {
    if (!customerId || !inspecting) return;
    const request = ++loadSequence.current;
    const active = () => currentInspection.current === inspection && inspection.open && request === loadSequence.current;
    setLoading(true);
    setError(null);
    try {
      const [brainResult, catalogResult] = await Promise.all([getCustomerBrain(agentScope), getCatalog()]);
      if (!active() || brainResult.data.agent.customerId !== customerId) return;
      setBrains((current) => ({ ...current, [customerId]: brainResult.data }));
      setProducts(catalogResult.data);
      const saved = managedExperience?.taskId ?? (managedExperience ? null : window.localStorage.getItem(TASK_KEY + customerId));
      if (saved) {
        try {
          const result = await getCustomerAgentTask(saved, agentScope);
          if (!active() || result.data.customerId !== customerId) return;
          setTasks((current) => ({ ...current, [customerId]: result.data }));
          const rendered = await getCustomerTaskSurface(saved, agentScope);
          if (!active()) return;
          setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
        } catch (reason) {
          if (!active()) return;
          if (reason instanceof ApiError && ['NOT_FOUND', 'UNAUTHORIZED'].includes(reason.code)) window.localStorage.removeItem(TASK_KEY + customerId);
          else throw reason;
        }
      }
    } catch (reason) {
      if (active() && !(reason instanceof ApiError && reason.code === 'NOT_FOUND')) setError(errorMessage(reason));
    } finally { if (active()) setLoading(false); }
  }, [customerId, agentScope, inspection, inspecting, managedExperience?.taskId, managedExperience?.version]);

  useEffect(() => { if (inspecting) void load(); else setLoading(false); }, [load, inspecting]);

  useEffect(() => {
    if (!inspecting || !customerId || !task || task.state === 'canceled' || busy || reasoningBusy || transportBusy) return;
    let active = true; let pending = false;
    const interval = window.setInterval(async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const result = await getCustomerAgentTask(task.id, agentScope);
        if (!active || currentInspection.current !== inspection || result.data.customerId !== customerId
          || result.data.version === task.version && result.data.state === task.state) return;
        const rendered = await getCustomerTaskSurface(task.id, agentScope);
        if (active && currentInspection.current === inspection) {
          setTasks((current) => ({ ...current, [customerId]: result.data }));
          setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
        }
      } catch { /* Manual refresh reports connectivity errors without interrupting the current card. */ }
      finally { pending = false; }
    }, 3000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId, task?.id, task?.version, task?.state, busy, reasoningBusy, transportBusy, agentScope, inspecting, inspection]);

  useEffect(() => {
    if (!inspecting || !customerId || !task || task.state !== 'input_required' || task.checkpoint.step !== 'proposals_ready') return;
    let active = true;
    getCustomerOutreachDraft(task.id, agentScope).then((result) => {
      if (active && currentInspection.current === inspection && result.data.customerId === customerId) setDrafts((current) => ({ ...current, [customerId]: result.data }));
    }).catch((reason) => { if (active && currentInspection.current === inspection) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [customerId, task?.id, task?.version, task?.state, task?.checkpoint.step, agentScope, inspecting, inspection]);

  useEffect(() => {
    setReasoningError(null);
    if (!inspecting || !customerId || !task || task.state !== 'input_required' || task.checkpoint.step !== 'proposals_ready') return;
    let active = true; let pending = false;
    const read = () => {
      if (pending) return;
      pending = true;
      void getCustomerTaskReasoning(task.id, agentScope).then((result) => {
        if (active && currentInspection.current === inspection && result.data.customerId === customerId && result.data.taskVersion === task.version) setReasonings((current) => ({ ...current, [task.id]: result.data }));
      }).catch((reason) => {
        if (active && currentInspection.current === inspection && !(reason instanceof ApiError && reason.code === 'NOT_FOUND')) setReasoningError(errorMessage(reason));
      }).finally(() => { pending = false; });
    };
    read();
    const interval = window.setInterval(() => { if (!document.hidden) void read(); }, 3000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId, task?.id, task?.version, task?.state, task?.checkpoint.step, agentScope, inspecting, inspection]);

  async function generateReasoning(currentTask: CustomerAgentTaskView) {
    if (!inspecting || currentInspection.current !== inspection || managedReadOnly) return;
    const active = () => currentInspection.current === inspection && inspection.open;
    setReasoningBusy(true); setReasoningError(null);
    try {
      const key = actionKey('reasoning-' + currentTask.id + '-v' + currentTask.version);
      const result = await generateCustomerTaskReasoning(currentTask.id, currentTask.version, key, agentScope);
      if (!active()) return;
      if (result.data.customerId !== currentTask.customerId || result.data.taskId !== currentTask.id || result.data.taskVersion !== currentTask.version) throw new Error('The analysis does not match this customer task.');
      setReasonings((current) => ({ ...current, [currentTask.id]: result.data }));
    } catch (reason) { if (active()) setReasoningError(errorMessage(reason)); }
    finally { setReasoningBusy(false); }
  }

  async function run(action: 'start' | 'create' | 'advance' | 'cancel') {
    if (!inspecting || currentInspection.current !== inspection || !customerId || busy || reasoningBusy || transportBusy || managedReadOnly) return;
    const active = () => currentInspection.current === inspection && inspection.open;
    setBusy(true); setError(null);
    try {
      if (action === 'start' || action === 'create') {
        await bootstrapCustomerAgent(actionKey('bootstrap-' + customerId), agentScope);
        if (!active()) return;
        const [brainResult, catalogResult] = await Promise.all([getCustomerBrain(agentScope), getCatalog()]);
        if (!active()) return;
        if (brainResult.data.agent.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
        setBrains((current) => ({ ...current, [customerId]: brainResult.data }));
        setProducts(catalogResult.data);
      }
      const keyName = action + '-' + customerId + '-' + (action === 'start' || action === 'create' ? 'new' : task?.id + '-v' + task?.version);
      const key = actionKey(keyName);
      let result = action === 'start' || action === 'create' ? await createCustomerAgentTask(key, agentScope)
        : action === 'cancel' ? await cancelCustomerAgentTask(task!.id, task!.version, key, agentScope)
          : await advanceCustomerAgentTask(task!.id, task!.version, key, agentScope);
      if (!active()) return;
      if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
      async function showCheckpoint(currentTask: CustomerAgentTaskView) {
        setTasks((current) => ({ ...current, [customerId!]: currentTask }));
        window.localStorage.setItem(TASK_KEY + customerId, currentTask.id);
        const rendered = await getCustomerTaskSurface(currentTask.id, agentScope);
        if (!active()) return;
        setSurfaces((current) => ({ ...current, [customerId!]: rendered.data }));
      }
      await showCheckpoint(result.data);
      if (!active()) return;
      keys.current.delete(keyName);
      for (let checkpoint = 0; action !== 'cancel' && action !== 'create' && ['queued', 'running'].includes(result.data.state) && checkpoint < 2; checkpoint++) {
        const nextKey = 'advance-' + customerId + '-' + result.data.id + '-v' + result.data.version;
        result = await advanceCustomerAgentTask(result.data.id, result.data.version, actionKey(nextKey), agentScope);
        if (!active()) return;
        if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
        await showCheckpoint(result.data);
        if (!active()) return;
        keys.current.delete(nextKey);
      }
      if (action !== 'create' && action !== 'cancel' && result.data.state === 'input_required') await generateReasoning(result.data);
    } catch (reason) { if (active()) setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function actOnSurface(input: CustomerTaskActionInput) {
    if (!inspecting || currentInspection.current !== inspection || !customerId || !task || busy || reasoningBusy || transportBusy || managedReadOnly) return;
    const active = () => currentInspection.current === inspection && inspection.open;
    setBusy(true); setError(null);
    try {
      const result = await submitCustomerTaskAction(task.id, input, agentScope);
      if (!active()) return;
      if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
      setTasks((current) => ({ ...current, [customerId]: result.data }));
      window.localStorage.setItem(TASK_KEY + customerId, result.data.id);
      const rendered = await getCustomerTaskSurface(result.data.id, agentScope);
      if (!active()) return;
      setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
    } catch (reason) { if (active()) setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  const stepIndex = task?.checkpoint.step === 'proposals_ready' ? 2 : task?.checkpoint.step === 'profile_loaded' ? 1 : 0;
  const proposals = task?.checkpoint.proposals?.proposals ?? [];

  return <>
    <div className="customer-experience-title"><PageTitle eyebrow="CONVERSATIONS" title="An Ambassador for every customer." description="Choose a customer. Their Ambassador reads their preferences, curates a personal edit, and brings the conversation to Telegram." /></div>
    <div className="experience-grid">{customers.map((customer) => {
      const check = ranking.checks[customer.id];
      const selected = customer.id === customerId;
      const editLabel = customer.observed
        ? preview.pending ? preview.view ? 'Recommendation preview snapshot · checking…' : 'Checking recommendation preview…'
          : preview.error ? preview.view ? 'Recommendation preview snapshot · unavailable' : 'Preview unavailable'
            : preview.view ? 'Recommendation preview' : 'Preview not checked'
        : selected && check?.pending ? 'Checking profile-based edit…'
          : check?.error ? customer.rankedContext ? 'Profile-based edit snapshot' : 'Profile-based edit unavailable'
            : selected && ranking.view ? 'Profile-based edit'
              : customer.rankedContext ? 'Profile-based edit snapshot' : 'Profile-based edit not checked';
      const checkedAt = customer.observed ? preview.view?.checkedAt : check?.checkedAt;
      return <article key={customer.id} className={'experience-person ' + customer.color + (selectedCustomerId === customer.id ? ' selected' : '')}>
        <div className="experience-portrait">{customer.productId && productVisuals[customer.productId]?.imageUrl && <img src={productVisuals[customer.productId].imageUrl} alt={productVisuals[customer.productId].imageAlt} />}<span className="experience-initials">{customer.initials}</span><div className="experience-style">Saved profile · {customer.style || 'None'}</div></div>
        <div className="experience-person-content"><div className="experience-person-heading"><h2>{customer.fullName}</h2><span>{customer.budget} budget</span></div><p>{customer.detail}</p>
          <div className="experience-personal-edit"><div className="experience-edit-label">{editLabel}</div>
            {checkedAt && <p className="muted-small">{customer.observed && (preview.pending || preview.error) ? 'Snapshot checked' : 'Last checked'} <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString()}</time></p>}
            {customer.observed && preview.view && <dl className="scope-list" aria-label="Effective recommendation preferences">{!customer.beauty && (['styles', 'colors'] as const).map((field) => <div key={field}><dt>{field === 'styles' ? 'Styles' : 'Colors'}</dt><dd>{preview.view!.preferences[field].values.join(', ') || 'None'} <small>· {preview.view!.preferences[field].source === 'customer_confirmed' ? 'Confirmed by customer' : 'Saved profile'}</small></dd></div>)}</dl>}
            {customer.edit.length > 0 ? <ol>{customer.edit.map((match) => { const visual = productVisuals[match.product.id]; return <li key={match.product.id}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><div><strong>{match.product.name}</strong><span>${(match.product.priceCents / 100).toFixed(2)}</span></div><p title={match.reason}>{match.reason}</p></div></li>; })}</ol>
              : (customer.observed ? preview.view : customer.rankedContext) && <p className="muted-small">No recommendations were returned.</p>}
            {customer.observed ? preview.view && <p className="muted-small">Profile revision {preview.view.profileRevision} · brain revision {preview.view.brainRevision ?? 'None'} · feedback revision {preview.view.feedbackRevision}. Observed preview; future processing may change these recommendations.</p> : customer.rankedContext && <p className="muted-small">Profile revision {customer.rankedContext.revision} · feedback revision {customer.rankedContext.feedbackRevision}</p>}
          </div>
          <CustomerExperienceControl customerId={customer.id} customerName={customer.fullName} persona={persona} disabled={busy || reasoningBusy || switching || transportBusy} onSelect={selectCustomer} onChange={experienceChanged} onPendingChange={experiencePendingChanged} />
          {!customer.consented && <Link className="inline-link" href="/customers">Review customer context →</Link>}
        </div>
      </article>;
    })}</div>
    {preview.error && persona === 'operator_demo' && <p className="error-text" role="alert">Recommendation preview could not refresh: {preview.error}{preview.view && ' Showing the last successful snapshot.'}</p>}
    {ranking.error && <p className="error-text" role="alert">Profile-based ranking could not refresh: {ranking.error} Previous results are from the last successful check.</p>}
    <p className="experience-send-note">Starting an experience queues a separate Telegram workflow using current authorized context and messaging checks. This preview does not reserve or promise the items that will be sent.</p>
    {managedExperience?.taskId && <button className="button button-secondary" type="button" onClick={() => setInspectedScope(scope)}>{managedExperience.effectiveOutcome === 'accepted' ? 'View original experience' : 'Inspect saved experience'}</button>}
    {customerId && managedExperience?.effectiveOutcome === 'accepted' && reasoning?.id === managedExperience.reasoningReceiptId && reasoning?.taskVersion === managedExperience.taskVersion && reasoning?.status === 'ready' && reasoning.result && <section className="experience-result"><div className="section-heading"><h2>{brain?.profile.name.split(' ')[0]}'s original experience edit</h2><span className="muted-small">Prepared snapshot · task v{task?.version}</span></div><div className="experience-item-grid">{reasoning.result.candidateRationales.slice(0, 3).map((candidate) => {
      const product = products.find((item) => item.id === candidate.productId);
      const visual = productVisuals[candidate.productId];
      return <article className="experience-item" key={candidate.productId}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><h3>{product?.name ?? candidate.productId}</h3><strong>${(candidate.priceCents / 100).toFixed(2)}</strong><p>{candidate.rationale}</p></div></article>;
    })}</div><p className="experience-next-action">In Telegram, ask why an item fits, see more options, or choose a favorite.</p></section>}
    {customerId && <TelegramFeedbackRefreshStatus customerId={customerId} persona={persona} />}
    <details key={scope} className="workflow-inspector" open={inspecting} onToggle={(event) => setInspectedScope(event.currentTarget.open ? scope : null)}><summary>Inspect workflow</summary>
    {managedReadOnly && <p className="muted-small">{managedStatusLoaded ? 'This saved experience is managed by the worker. Its task and reasoning are read-only here.' : 'Checking saved experience status before enabling workflow controls.'}</p>}
    <section className="panel"><div className="eyebrow">PUBLISHED AGENT CARD</div><h2>{agentCard?.name ?? 'Agent Card'}</h2>{agentCardError && <p className="error-text" role="alert">{agentCardError}</p>}{agentCard && <><p>{agentCard.description}</p><dl className="scope-list"><div><dt>Endpoint</dt><dd>{agentCard.interfaceUrl ?? 'Not declared'}</dd></div><div><dt>Protocol</dt><dd>A2A {agentCard.protocolVersion ?? '—'}</dd></div><div><dt>Card version</dt><dd>{agentCard.version}</dd></div></dl><p className="muted-small">Public discovery information. Customer delegation remains server-verified.</p></>}</section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!customerId && <p className="muted-small">Choose a customer from the Customer selector to inspect their workflow.</p>}
    {customerId && <>
      <div className="data-toolbar"><span className="muted-small">{task ? 'Task ' + task.id : 'Ready to start a customer task'}</span>
        <button className="button button-secondary" type="button" disabled={busy || reasoningBusy || loading || transportBusy} onClick={() => { void ranking.refresh(); void preview.refresh(); if (inspecting) void load(); }}><RefreshCw size={14} /> Refresh state</button></div>
      {loading && <p className="loading-state" role="status">Loading customer brain and saved task…</p>}
      <div className="agent-workspace">
        <section className="panel agent-brain"><div className="eyebrow">CUSTOMER BRAIN</div><h2>{brain?.profile.name ?? customers.find((item) => item.id === customerId)?.name}</h2>
          {brain ? <><div className="avatar large"><BrainCircuit size={28} /></div>
            <dl className="scope-list"><div><dt>Budget</dt><dd>${(brain.profile.budgetCents / 100).toFixed(0)}</dd></div>{brain.profile.beauty ? <><div><dt>Routine interests</dt><dd>{brain.profile.beauty.routineInterests.join(', ')}</dd></div><div><dt>Product preferences</dt><dd>{brain.profile.beauty.productPreferences.join(', ')}</dd></div></> : <><div><dt>Size</dt><dd>{brain.profile.size}</dd></div><div><dt>Style</dt><dd>{brain.profile.preferredStyles.join(', ')}</dd></div><div><dt>Colors</dt><dd>{brain.profile.preferredColors.join(', ')}</dd></div></>}<div><dt>Brain revision</dt><dd>{brain.revision}</dd></div></dl>
            <h3>Confirmed memory</h3>{brain.memories.length ? brain.memories.map((memory) => <p key={memory.id}>{memory.key.replaceAll('_', ' ')}: {memory.value.join(', ')} <small>· revision {memory.revision}</small></p>) : <p>No additional private memory saved. Recommendations use the consented customer profile.</p>}
          </> : <p>Start a task to initialize this customer's personal agent from their existing profile.</p>}
        </section>
        <section className="panel agent-execution"><div className="panel-heading"><div><div className="eyebrow">PERSISTED EXECUTION</div><h2>Recommendation workflow</h2></div>{task && <span className="tag">{task.state.replaceAll('_', ' ')} · v{task.version}</span>}</div>
          <ol className="agent-checkpoints">{['Task queued', 'Profile loaded', 'Recommendations ready'].map((label, index) => <li key={label} className={task && index <= stepIndex ? 'complete' : ''}><span>{task && index <= stepIndex ? <Check size={13} /> : index + 1}</span><strong>{label}</strong></li>)}</ol>
          <div className="launch-row">
            {(!task || task.state === 'input_required' || task.state === 'canceled') && <button className="button button-primary" type="button" disabled={!inspecting || managedReadOnly || busy || reasoningBusy || loading || transportBusy} onClick={() => void run('start')}><Play size={14} />{busy ? 'Running agent…' : task ? 'Run agent again' : 'Run agent'}</button>}
            {task && ['queued', 'running'].includes(task.state) && <button className="button button-primary" type="button" disabled={!inspecting || managedReadOnly || busy || reasoningBusy || transportBusy} onClick={() => void run('advance')}><Play size={14} />{busy ? 'Running agent…' : 'Resume agent'}</button>}
            <button className="button button-secondary" type="button" disabled={!inspecting || managedReadOnly || busy || reasoningBusy || transportBusy || loading} onClick={() => void run('create')}>Step through with A2UI</button>
          </div>
          {inspecting && surface && surface.expectedVersion === task?.version && <A2UITaskSurface surface={surface} disabled={!inspecting || managedReadOnly || busy || reasoningBusy || transportBusy || switching} onAction={actOnSurface} />}
          {task && <div className="trace-panel"><h3>Task checkpoint trace</h3><ol className="event-list"><li><span>Task created</span><strong>{task.kind.replaceAll('_', ' ')}</strong><small>{new Date(task.createdAt).toLocaleString()}</small></li>{stepIndex > 0 && <li><span>Profile validated</span><strong>Consented customer brain revision {task.checkpoint.brainRevision}</strong></li>}{stepIndex === 2 && <li><span>Proposals prepared</span><strong>{proposals.length} ranked product proposals; awaiting customer action</strong></li>}<li><span>Latest persisted checkpoint · version {task.version}</span><strong>{task.checkpoint.step.replaceAll('_', ' ')}</strong><small>{new Date(task.updatedAt).toLocaleString()}</small></li></ol></div>}
        </section>
      </div>
      {inspecting && task && reasoningRequired && <CustomerReasoningPanel reasoning={reasoning} products={products} busy={reasoningBusy} disabled={!inspecting || managedReadOnly || busy || transportBusy || switching} error={reasoningError} onGenerate={() => generateReasoning(task)} />}
      {inspecting && task && !managedReadOnly && (!reasoningRequired || reasoning?.status === 'ready') && <TelegramDeliveryPanel key={task.id + '-v' + task.version + '-ai-' + (reasoning?.id ?? 'none') + '-' + (reasoning?.status ?? 'none')} task={task} sessionScope={persona ?? undefined} customerScope={agentScope} customerName={brain?.profile.name.split(' ')[0] ?? customerId} disabled={busy || reasoningBusy || loading || switching || transportBusy} onBusyChange={setTransportBusy} />}
      {draft && <section className="panel outreach-panel"><div className="panel-heading"><div><div className="eyebrow">PERSONALIZED OUTREACH</div><h2>A message for {brain?.profile.name.split(' ')[0]}</h2></div><span className="tag">Personalized message</span></div>

        <div className="outreach-analysis"><div><strong>Why this customer</strong><p>Style: {draft.analysis.preferredStyles.join(', ')}. Colors: {draft.analysis.preferredColors.join(', ')}. Budget: ${(draft.analysis.budgetCents / 100).toFixed(0)}.</p></div><div><strong>Why this product</strong><p>{draft.analysis.productName} · ${(draft.analysis.priceCents / 100).toFixed(2)}. {draft.analysis.rationale}</p></div></div>
      </section>}
      {proposals.length > 0 && <section className="panel agent-proposals"><div className="eyebrow">PERSONALIZED OUTPUT</div><h2>{brain?.profile.name.split(' ')[0]}'s recommendations</h2><ol className="recommendation-list">{proposals.map((proposal) => <li key={proposal.productId}><div><strong>{products.find((item) => item.id === proposal.productId)?.name ?? proposal.productId}</strong><small>{proposal.rationale}</small></div><span>${(proposal.priceCents / 100).toFixed(2)}</span></li>)}</ol><Link className="button button-primary" href={'/customers/' + customerId}>Review customer context <ArrowRight size={14} /></Link></section>}
    </>}
    </details>
  </>;
}
