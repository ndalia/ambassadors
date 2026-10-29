'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, BrainCircuit, Check, Play, RefreshCw } from 'lucide-react';
import { PageTitle } from '@/components/PageTitle';
import { TelegramFeedbackRefreshStatus } from '@/components/TelegramFeedbackRefreshStatus';
import { TelegramDeliveryPanel } from '@/components/TelegramDeliveryPanel';
import { A2UITaskSurface } from '@/components/A2UITaskSurface';
import { CustomerReasoningPanel } from '@/components/CustomerReasoningPanel';
import { startCustomerExperience, type ExperiencePhase } from '@/lib/client/customer-experience';
import type { CustomerTaskActionInput } from '@/lib/client/task-surface-action';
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
import type { CustomerOutreachDraft, CustomerTaskReasoning, LocalTelegramReceipt, Product } from '@/contracts';

const TASK_KEY = 'ambassadors.agentTask.';
const phaseCopy: Record<ExperiencePhase, string> = {
  connecting: 'Opening the conversation', understanding: 'Getting to know their preferences',
  curating: 'Curating their personal edit', writing: 'Writing a personal recommendation',
  sending: 'Bringing the experience to Telegram', accepted: 'Ready in Telegram',
};

export default function AgentLab() {
  const { persona, selectedCustomerId, customers: workspaceCustomers, selectCustomer, busy: switching } = useDemoSession();
  const customerId = selectedCustomerId || null;
  const agentScope = isStaffPersona(persona) ? selectedCustomerId : undefined;
  const [agentCard, setAgentCard] = useState<AgentCardSummary | null>(null);
  const [agentCardError, setAgentCardError] = useState<string | null>(null);
  useEffect(() => { let active = true; void getAgentCard().then((value) => { if (active) setAgentCard(summarizeAgentCard(value)); }).catch((reason) => { if (active) setAgentCardError(errorMessage(reason)); }); return () => { active = false; }; }, []);
  const [brains, setBrains] = useState<Record<string, CustomerBrainView>>({});
  const [tasks, setTasks] = useState<Record<string, CustomerAgentTaskView>>({});
  const [surfaces, setSurfaces] = useState<Record<string, CustomerTaskSurface>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const ranking = useAgentLabRanking(customerId, persona, workspaceCustomers.map((customer) => customer.id));
  const personalEdits = ranking.views;
  const customers = workspaceCustomers.map((savedProfile) => {
    const rankedContext = savedProfile.id === customerId ? ranking.view ?? personalEdits[savedProfile.id] : personalEdits[savedProfile.id];
    const profile = savedProfile.id === customerId && rankedContext ? rankedContext.customer : savedProfile;
    return { id: profile.id, name: profile.name.split(' ')[0], fullName: profile.name,
      initials: profile.name.split(' ').map((part) => part[0]).join('').slice(0, 2), consented: profile.consented, style: profile.preferredStyles.slice(0, 2).join(' · '),
      detail: 'Size ' + profile.size + ' · ' + profile.preferredColors.join(', '), budget: '$' + (profile.budgetCents / 100).toFixed(0), color: 'cream',
      productId: rankedContext?.recommendations[0]?.product.id, edit: rankedContext?.recommendations.slice(0, 3) ?? [], rankedContext,
    };
  });
  const [drafts, setDrafts] = useState<Record<string, CustomerOutreachDraft>>({});
  const [busy, setBusy] = useState(false);
  const [experiences, setExperiences] = useState<Record<string, { phase?: ExperiencePhase; error?: string; receipt?: LocalTelegramReceipt }>>({});
  const experienceLock = useRef(false);
  const [reasoningBusy, setReasoningBusy] = useState(false);
  const [reasonings, setReasonings] = useState<Record<string, CustomerTaskReasoning>>({});
  const [reasoningError, setReasoningError] = useState<string | null>(null);
  const [transportBusy, setTransportBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const brain = customerId ? brains[customerId] : undefined;
  const task = customerId ? tasks[customerId] : undefined;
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
    if (!customerId) return;
    setLoading(true);
    setError(null);
    try {
      const [brainResult, catalogResult] = await Promise.all([getCustomerBrain(agentScope), getCatalog(), ranking.refresh()]);
      if (brainResult.data.agent.customerId !== customerId) return;
      setBrains((current) => ({ ...current, [customerId]: brainResult.data }));
      setProducts(catalogResult.data);
      const saved = window.localStorage.getItem(TASK_KEY + customerId);
      if (saved) {
        try {
          const result = await getCustomerAgentTask(saved, agentScope);
          if (result.data.customerId !== customerId) return;
          setTasks((current) => ({ ...current, [customerId]: result.data }));
          const rendered = await getCustomerTaskSurface(saved, agentScope);
          setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
        } catch (reason) {
          if (reason instanceof ApiError && ['NOT_FOUND', 'UNAUTHORIZED'].includes(reason.code)) window.localStorage.removeItem(TASK_KEY + customerId);
          else throw reason;
        }
      }
    } catch (reason) {
      if (!(reason instanceof ApiError && reason.code === 'NOT_FOUND')) setError(errorMessage(reason));
    } finally { setLoading(false); }
  }, [customerId, agentScope, ranking.refresh]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!customerId || !task || task.state === 'canceled' || busy || reasoningBusy || transportBusy) return;
    let active = true;
    const interval = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const result = await getCustomerAgentTask(task.id, agentScope);
        if (!active || result.data.customerId !== customerId
          || result.data.version === task.version && result.data.state === task.state) return;
        const rendered = await getCustomerTaskSurface(task.id, agentScope);
        if (active) {
          setTasks((current) => ({ ...current, [customerId]: result.data }));
          setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
        }
      } catch { /* Manual refresh reports connectivity errors without interrupting the current card. */ }
    }, 3000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId, task?.id, task?.version, task?.state, busy, reasoningBusy, transportBusy, agentScope]);

  useEffect(() => {
    if (!customerId || !task || task.state !== 'input_required' || task.checkpoint.step !== 'proposals_ready') return;
    let active = true;
    getCustomerOutreachDraft(task.id, agentScope).then((result) => {
      if (active && result.data.customerId === customerId) setDrafts((current) => ({ ...current, [customerId]: result.data }));
    }).catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [customerId, task?.id, task?.version, task?.state, task?.checkpoint.step, agentScope]);

  useEffect(() => {
    setReasoningError(null);
    if (!customerId || !task || task.state !== 'input_required' || task.checkpoint.step !== 'proposals_ready') return;
    let active = true;
    const read = () => getCustomerTaskReasoning(task.id, agentScope).then((result) => {
      if (active && result.data.customerId === customerId && result.data.taskVersion === task.version) setReasonings((current) => ({ ...current, [task.id]: result.data }));
    }).catch((reason) => {
      if (active && !(reason instanceof ApiError && reason.code === 'NOT_FOUND')) setReasoningError(errorMessage(reason));
    });
    void read();
    const interval = window.setInterval(() => { if (!document.hidden) void read(); }, 3000);
    return () => { active = false; window.clearInterval(interval); };
  }, [customerId, task?.id, task?.version, task?.state, task?.checkpoint.step, agentScope]);

  async function generateReasoning(currentTask: CustomerAgentTaskView) {
    setReasoningBusy(true); setReasoningError(null);
    try {
      const key = actionKey('reasoning-' + currentTask.id + '-v' + currentTask.version);
      const result = await generateCustomerTaskReasoning(currentTask.id, currentTask.version, key, agentScope);
      if (result.data.customerId !== currentTask.customerId || result.data.taskId !== currentTask.id || result.data.taskVersion !== currentTask.version) throw new Error('The analysis does not match this customer task.');
      setReasonings((current) => ({ ...current, [currentTask.id]: result.data }));
    } catch (reason) { setReasoningError(errorMessage(reason)); }
    finally { setReasoningBusy(false); }
  }

  async function run(action: 'start' | 'create' | 'advance' | 'cancel') {
    if (!customerId || busy || reasoningBusy) return;
    setBusy(true); setError(null);
    try {
      if (action === 'start' || action === 'create') {
        await bootstrapCustomerAgent(actionKey('bootstrap-' + customerId), agentScope);
        const [brainResult, catalogResult] = await Promise.all([getCustomerBrain(agentScope), getCatalog()]);
        if (brainResult.data.agent.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
        setBrains((current) => ({ ...current, [customerId]: brainResult.data }));
        setProducts(catalogResult.data);
      }
      const keyName = action + '-' + customerId + '-' + (action === 'start' || action === 'create' ? 'new' : task?.id + '-v' + task?.version);
      const key = actionKey(keyName);
      let result = action === 'start' || action === 'create' ? await createCustomerAgentTask(key, agentScope)
        : action === 'cancel' ? await cancelCustomerAgentTask(task!.id, task!.version, key, agentScope)
          : await advanceCustomerAgentTask(task!.id, task!.version, key, agentScope);
      if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
      async function showCheckpoint(currentTask: CustomerAgentTaskView) {
        setTasks((current) => ({ ...current, [customerId!]: currentTask }));
        window.localStorage.setItem(TASK_KEY + customerId, currentTask.id);
        const rendered = await getCustomerTaskSurface(currentTask.id, agentScope);
        setSurfaces((current) => ({ ...current, [customerId!]: rendered.data }));
      }
      await showCheckpoint(result.data);
      keys.current.delete(keyName);
      for (let checkpoint = 0; action !== 'cancel' && action !== 'create' && ['queued', 'running'].includes(result.data.state) && checkpoint < 2; checkpoint++) {
        const nextKey = 'advance-' + customerId + '-' + result.data.id + '-v' + result.data.version;
        result = await advanceCustomerAgentTask(result.data.id, result.data.version, actionKey(nextKey), agentScope);
        if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
        await showCheckpoint(result.data);
        keys.current.delete(nextKey);
      }
      if (action !== 'create' && action !== 'cancel' && result.data.state === 'input_required') await generateReasoning(result.data);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function actOnSurface(input: CustomerTaskActionInput) {
    if (!customerId || !task || busy || reasoningBusy || transportBusy) return;
    setBusy(true); setError(null);
    try {
      const result = await submitCustomerTaskAction(task.id, input, agentScope);
      if (result.data.customerId !== customerId) throw new Error('The active customer changed. Refresh this view before continuing.');
      setTasks((current) => ({ ...current, [customerId]: result.data }));
      window.localStorage.setItem(TASK_KEY + customerId, result.data.id);
      const rendered = await getCustomerTaskSurface(result.data.id, agentScope);
      setSurfaces((current) => ({ ...current, [customerId]: rendered.data }));
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function startExperience(id: string, fresh = false) {
    if (experienceLock.current || busy || reasoningBusy || transportBusy) return;
    if (!fresh && experiences[id]?.receipt?.status === 'accepted') { await selectCustomer(id); return; }
    experienceLock.current = true;
    setBusy(true); setError(null);
    setExperiences((current) => ({ ...current, [id]: {} }));
    try {
      if (fresh) {
        const previous = window.sessionStorage.getItem('ambassadors.experienceTask.' + id);
        if (previous) window.sessionStorage.setItem('ambassadors.previousExperienceTask.' + id, previous);
        window.sessionStorage.removeItem('ambassadors.experienceTask.' + id);
        window.sessionStorage.setItem('ambassadors.experienceAttempt.' + id, createIdempotencyKey('new-experience'));
      }
      const receipt = await startCustomerExperience(id, {
        selectCustomer, staffMode: isStaffPersona(persona), keyFor: actionKey, storage: window.sessionStorage,
        existingTaskId: window.sessionStorage.getItem('ambassadors.experienceTask.' + id) ?? undefined,
        attemptId: window.sessionStorage.getItem('ambassadors.experienceAttempt.' + id) ?? undefined,
        onUpdate: (update) => {
          if (update.phase) setExperiences((current) => ({ ...current, [id]: { ...current[id], phase: update.phase } }));
          if (update.brain) setBrains((current) => ({ ...current, [id]: update.brain! }));
          if (update.products) setProducts(update.products);
          if (update.task) {
            setTasks((current) => ({ ...current, [id]: update.task! }));
            window.localStorage.setItem(TASK_KEY + id, update.task.id);
          }
          if (update.surface) setSurfaces((current) => ({ ...current, [id]: update.surface! }));
          if (update.reasoning) setReasonings((current) => ({ ...current, [update.reasoning!.taskId]: update.reasoning! }));
        },
      });
      setExperiences((current) => ({ ...current, [id]: { phase: 'accepted', receipt } }));
    } catch (reason) { setExperiences((current) => ({ ...current, [id]: { ...current[id], error: errorMessage(reason) } })); }
    finally { experienceLock.current = false; setBusy(false); }
  }

  const stepIndex = task?.checkpoint.step === 'proposals_ready' ? 2 : task?.checkpoint.step === 'profile_loaded' ? 1 : 0;
  const proposals = task?.checkpoint.proposals?.proposals ?? [];

  return <>
    <div className="customer-experience-title"><PageTitle eyebrow="CONVERSATIONS" title="An Ambassador for every customer." description="Choose a customer. Their Ambassador reads their preferences, curates a personal edit, and brings the conversation to Telegram." /></div>
    <div className="experience-grid">{customers.map((customer) => {
      const experience = experiences[customer.id];
      const active = experience?.phase && experience.phase !== 'accepted' && !experience.error;
      return <article key={customer.id} className={'experience-person ' + customer.color + (selectedCustomerId === customer.id ? ' selected' : '')}>
        <div className="experience-portrait">{customer.productId && productVisuals[customer.productId]?.imageUrl && <img src={productVisuals[customer.productId].imageUrl} alt={productVisuals[customer.productId].imageAlt} />}<span className="experience-initials">{customer.initials}</span><div className="experience-style">{customer.style}</div></div>
        <div className="experience-person-content"><div className="experience-person-heading"><h2>{customer.fullName}</h2><span>{customer.budget} budget</span></div><p>{customer.detail}</p>
          {customer.edit.length > 0 && <div className="experience-personal-edit"><div className="experience-edit-label">{customer.id === customerId && ranking.view && !ranking.error ? 'Current ranked edit' : 'Ranked edit snapshot'}</div><ol>{customer.edit.map((match) => { const visual = productVisuals[match.product.id]; return <li key={match.product.id}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><div><strong>{match.product.name}</strong><span>${(match.product.priceCents / 100).toFixed(2)}</span></div><p title={match.reason}>{match.reason}</p></div></li>; })}</ol>{customer.rankedContext && <p className="muted-small">Profile revision {customer.rankedContext.revision} · feedback revision {customer.rankedContext.feedbackRevision}</p>}</div>}
          <button className="button button-primary" type="button" disabled={busy || reasoningBusy || switching || transportBusy || !customer.consented} onClick={() => void startExperience(customer.id)}>
            {!customer.consented ? 'Customer permission needed' : active ? phaseCopy[experience.phase!] + '…' : experience?.receipt ? 'View ' + customer.name + "'s experience" : experience?.error ? 'Resume ' + customer.name + "'s experience" : 'Start ' + customer.name + "'s experience"}<ArrowRight size={14} />
          </button>
          {!customer.consented && <Link className="inline-link" href="/customers">Review customer context →</Link>}
          {experience?.error && <><p className="error-text" role="alert">{experience.error}</p><button className="button button-secondary experience-new-attempt" type="button" disabled={busy || reasoningBusy || switching || transportBusy} onClick={() => void startExperience(customer.id, true)} title="Create a new task. The previous request stays recorded.">Start a new experience <ArrowRight size={13} /></button></>}
          {experience?.receipt && <p className="experience-ready" role="status">Accepted by Telegram · continue the conversation in your connected chat.</p>}
        </div>
      </article>;
    })}</div>
    {ranking.error && <p className="error-text" role="alert">Current ranking could not refresh: {ranking.error} Any previous edit remains a snapshot.</p>}
    <p className="experience-send-note">Starting an experience sends that customer's personal edit and interactive item cards to your connected Telegram chat.</p>
    {customerId && experiences[customerId]?.phase && !experiences[customerId]?.error && <section className="experience-progress" role="status"><div className="experience-progress-dot" /><div><strong>{phaseCopy[experiences[customerId].phase!]}</strong><p>{experiences[customerId].phase === 'accepted' ? 'Their Ambassador is ready for the next question. Open Telegram to explore the edit.' : 'The Ambassador is working with this customer’s profile and current catalog.'}</p></div></section>}
    {customerId && experiences[customerId]?.receipt && reasoning?.status === 'ready' && reasoning.result && <section className="experience-result"><div className="section-heading"><h2>{brain?.profile.name.split(' ')[0]}'s original experience edit</h2><span className="muted-small">Prepared snapshot · task v{task?.version}</span></div><div className="experience-item-grid">{reasoning.result.candidateRationales.slice(0, 3).map((candidate) => {
      const product = products.find((item) => item.id === candidate.productId);
      const visual = productVisuals[candidate.productId];
      return <article className="experience-item" key={candidate.productId}>{visual?.imageUrl && <img src={visual.imageUrl} alt={visual.imageAlt} />}<div><h3>{product?.name ?? candidate.productId}</h3><strong>${(candidate.priceCents / 100).toFixed(2)}</strong><p>{candidate.rationale}</p></div></article>;
    })}</div><p className="experience-next-action">In Telegram, ask why an item fits, see more options, or choose a favorite.</p></section>}
    {customerId && <TelegramFeedbackRefreshStatus customerId={customerId} persona={persona} />}
    <details className="workflow-inspector"><summary>Inspect workflow</summary>
    <section className="panel"><div className="eyebrow">PUBLISHED AGENT CARD</div><h2>{agentCard?.name ?? 'Agent Card'}</h2>{agentCardError && <p className="error-text" role="alert">{agentCardError}</p>}{agentCard && <><p>{agentCard.description}</p><dl className="scope-list"><div><dt>Endpoint</dt><dd>{agentCard.interfaceUrl ?? 'Not declared'}</dd></div><div><dt>Protocol</dt><dd>A2A {agentCard.protocolVersion ?? '—'}</dd></div><div><dt>Card version</dt><dd>{agentCard.version}</dd></div></dl><p className="muted-small">Public discovery information. Customer delegation remains server-verified.</p></>}</section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!customerId && <p className="muted-small">Choose a customer from the Customer selector to inspect their workflow.</p>}
    {customerId && <>
      <div className="data-toolbar"><span className="muted-small">{task ? 'Task ' + task.id : 'Ready to start a customer task'}</span>
        <button className="button button-secondary" type="button" disabled={busy || reasoningBusy || loading || transportBusy} onClick={() => void load()}><RefreshCw size={14} /> Refresh state</button></div>
      {loading && <p className="loading-state" role="status">Loading customer brain and saved task…</p>}
      <div className="agent-workspace">
        <section className="panel agent-brain"><div className="eyebrow">CUSTOMER BRAIN</div><h2>{brain?.profile.name ?? customers.find((item) => item.id === customerId)?.name}</h2>
          {brain ? <><div className="avatar large"><BrainCircuit size={28} /></div>
            <dl className="scope-list"><div><dt>Budget</dt><dd>${(brain.profile.budgetCents / 100).toFixed(0)}</dd></div><div><dt>Size</dt><dd>{brain.profile.size}</dd></div><div><dt>Style</dt><dd>{brain.profile.preferredStyles.join(', ')}</dd></div><div><dt>Colors</dt><dd>{brain.profile.preferredColors.join(', ')}</dd></div><div><dt>Brain revision</dt><dd>{brain.revision}</dd></div></dl>
            <h3>Confirmed memory</h3>{brain.memories.length ? brain.memories.map((memory) => <p key={memory.id}>{memory.key.replaceAll('_', ' ')}: {memory.value.join(', ')} <small>· revision {memory.revision}</small></p>) : <p>No additional private memory saved. Recommendations use the consented customer profile.</p>}
          </> : <p>Start a task to initialize this customer's personal agent from their existing profile.</p>}
        </section>
        <section className="panel agent-execution"><div className="panel-heading"><div><div className="eyebrow">PERSISTED EXECUTION</div><h2>Recommendation workflow</h2></div>{task && <span className="tag">{task.state.replaceAll('_', ' ')} · v{task.version}</span>}</div>
          <ol className="agent-checkpoints">{['Task queued', 'Profile loaded', 'Recommendations ready'].map((label, index) => <li key={label} className={task && index <= stepIndex ? 'complete' : ''}><span>{task && index <= stepIndex ? <Check size={13} /> : index + 1}</span><strong>{label}</strong></li>)}</ol>
          <div className="launch-row">
            {(!task || task.state === 'input_required' || task.state === 'canceled') && <button className="button button-primary" type="button" disabled={busy || reasoningBusy || loading || transportBusy} onClick={() => void run('start')}><Play size={14} />{busy ? 'Running agent…' : task ? 'Run agent again' : 'Run agent'}</button>}
            {task && ['queued', 'running'].includes(task.state) && <button className="button button-primary" type="button" disabled={busy || reasoningBusy || transportBusy} onClick={() => void run('advance')}><Play size={14} />{busy ? 'Running agent…' : 'Resume agent'}</button>}
            <button className="button button-secondary" type="button" disabled={busy || reasoningBusy || transportBusy || loading} onClick={() => void run('create')}>Step through with A2UI</button>
          </div>
          {surface && surface.expectedVersion === task?.version && <A2UITaskSurface surface={surface} disabled={busy || reasoningBusy || transportBusy || switching} onAction={actOnSurface} />}
          {task && <div className="trace-panel"><h3>Task checkpoint trace</h3><ol className="event-list"><li><span>Task created</span><strong>{task.kind.replaceAll('_', ' ')}</strong><small>{new Date(task.createdAt).toLocaleString()}</small></li>{stepIndex > 0 && <li><span>Profile validated</span><strong>Consented customer brain revision {task.checkpoint.brainRevision}</strong></li>}{stepIndex === 2 && <li><span>Proposals prepared</span><strong>{proposals.length} ranked product proposals; awaiting customer action</strong></li>}<li><span>Latest persisted checkpoint · version {task.version}</span><strong>{task.checkpoint.step.replaceAll('_', ' ')}</strong><small>{new Date(task.updatedAt).toLocaleString()}</small></li></ol></div>}
        </section>
      </div>
      {task && reasoningRequired && <CustomerReasoningPanel reasoning={reasoning} products={products} busy={reasoningBusy} disabled={busy || transportBusy || switching} error={reasoningError} onGenerate={() => generateReasoning(task)} />}
      {task && (!reasoningRequired || reasoning?.status === 'ready') && <TelegramDeliveryPanel key={task.id + '-v' + task.version + '-ai-' + (reasoning?.id ?? 'none') + '-' + (reasoning?.status ?? 'none')} task={task} sessionScope={persona ?? undefined} customerScope={agentScope} customerName={brain?.profile.name.split(' ')[0] ?? customerId} disabled={busy || reasoningBusy || loading || switching} onBusyChange={setTransportBusy} />}
      {draft && <section className="panel outreach-panel"><div className="panel-heading"><div><div className="eyebrow">PERSONALIZED OUTREACH</div><h2>A message for {brain?.profile.name.split(' ')[0]}</h2></div><span className="tag">Personalized message</span></div>

        <div className="outreach-analysis"><div><strong>Why this customer</strong><p>Style: {draft.analysis.preferredStyles.join(', ')}. Colors: {draft.analysis.preferredColors.join(', ')}. Budget: ${(draft.analysis.budgetCents / 100).toFixed(0)}.</p></div><div><strong>Why this product</strong><p>{draft.analysis.productName} · ${(draft.analysis.priceCents / 100).toFixed(2)}. {draft.analysis.rationale}</p></div></div>
      </section>}
      {proposals.length > 0 && <section className="panel agent-proposals"><div className="eyebrow">PERSONALIZED OUTPUT</div><h2>{brain?.profile.name.split(' ')[0]}'s recommendations</h2><ol className="recommendation-list">{proposals.map((proposal) => <li key={proposal.productId}><div><strong>{products.find((item) => item.id === proposal.productId)?.name ?? proposal.productId}</strong><small>{proposal.rationale}</small></div><span>${(proposal.priceCents / 100).toFixed(2)}</span></li>)}</ol><Link className="button button-primary" href={'/customers/' + customerId}>Review customer context <ArrowRight size={14} /></Link></section>}
    </>}
    </details>
  </>;
}
