import {
  ApiError, advanceCustomerAgentTask, bootstrapCustomerAgent, createCustomerAgentTask,
  generateCustomerTaskReasoning, getCatalog, getCustomerAgentTask, getCustomerBrain,
  getCustomerTaskReasoning, getCustomerTaskSurface, getTelegramConfiguration, sendTelegramOutreach,
  type CustomerAgentTaskView, type CustomerBrainView, type CustomerTaskSurface,
} from '../api-client';
import type { CustomerTaskReasoning, LocalTelegramReceipt, Product } from '../../contracts';
import { getTelegramSendKey } from './telegram-send-key';

export type ExperiencePhase = 'connecting' | 'understanding' | 'curating' | 'writing' | 'sending' | 'accepted';
type Update = { phase?: ExperiencePhase; brain?: CustomerBrainView; products?: Product[]; task?: CustomerAgentTaskView; surface?: CustomerTaskSurface; reasoning?: CustomerTaskReasoning };
type Options = {
  selectCustomer: (customerId: string) => Promise<boolean>;
  staffMode?: boolean;
  keyFor: (scope: string) => string;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  existingTaskId?: string;
  attemptId?: string;
  onUpdate: (update: Update) => void;
};

export async function startCustomerExperience(customerId: string, options: Options): Promise<LocalTelegramReceipt> {
  const { onUpdate } = options;
  const scope = options.staffMode ? customerId : undefined;
  function keyFor(scope: string): string {
    const qualifiedScope = options.attemptId ? options.attemptId + '-' + scope : scope;
    const storageKey = 'ambassadors.experienceKey.' + qualifiedScope;
    const saved = options.storage.getItem(storageKey);
    if (saved) return saved;
    const key = options.keyFor(qualifiedScope);
    options.storage.setItem(storageKey, key);
    return key;
  }
  onUpdate({ phase: 'connecting' });
  if (!await options.selectCustomer(customerId)) throw new Error('Could not open this customer view. Try again.');
  const config = (await getTelegramConfiguration()).data;
  if (!config.configured || !config.enabled) throw new Error('Connect and enable the Telegram bot before starting this experience.');
  onUpdate({ phase: 'understanding' });
  await bootstrapCustomerAgent(keyFor('experience-bootstrap-' + customerId), scope);
  const [brain, catalog] = await Promise.all([getCustomerBrain(scope), getCatalog()]);
  if (brain.data.agent.customerId !== customerId) throw new Error('The customer view changed. Start the experience again.');
  onUpdate({ brain: brain.data, products: catalog.data, phase: 'curating' });
  let task: CustomerAgentTaskView | undefined;
  if (options.existingTaskId) {
    try { task = (await getCustomerAgentTask(options.existingTaskId, scope)).data; }
    catch (reason) { if (!(reason instanceof ApiError && reason.code === 'NOT_FOUND')) throw reason; }
  }
  if (!task || task.state === 'canceled') task = (await createCustomerAgentTask(keyFor('experience-create-' + customerId + '-' + (task?.id ?? 'first')), scope)).data;
  async function publish(current: CustomerAgentTaskView) {
    if (current.customerId !== customerId) throw new Error('The customer view changed. Start the experience again.');
    options.storage.setItem('ambassadors.experienceTask.' + customerId, current.id);
    onUpdate({ task: current, surface: (await getCustomerTaskSurface(current.id, scope)).data });
  }
  await publish(task);
  for (let step = 0; ['queued', 'running'].includes(task.state) && step < 2; step++) {
    task = (await advanceCustomerAgentTask(task.id, task.version, keyFor('experience-advance-' + task.id + '-v' + task.version), scope)).data;
    await publish(task);
  }
  if (task.state !== 'input_required') throw new Error('This experience is not ready to prepare a personal edit.');
  onUpdate({ phase: 'writing' });
  let reasoning: CustomerTaskReasoning | undefined;
  try { reasoning = (await getCustomerTaskReasoning(task.id, scope)).data; }
  catch (reason) { if (!(reason instanceof ApiError && reason.code === 'NOT_FOUND')) throw reason; }
  if (!reasoning) reasoning = (await generateCustomerTaskReasoning(task.id, task.version, keyFor('experience-reasoning-' + task.id + '-v' + task.version), scope)).data;
  onUpdate({ reasoning });
  if (reasoning.customerId !== customerId || reasoning.taskId !== task.id || reasoning.taskVersion !== task.version) throw new Error('The analysis does not match this customer experience.');
  if (reasoning.status !== 'ready') throw new Error(reasoning.status === 'generating' ? 'The Ambassador is still preparing this edit. Resume the experience shortly.' : 'The AI analysis could not complete. No message was sent.');
  onUpdate({ phase: 'sending' });
  const key = getTelegramSendKey(options.storage, task);
  const receipt = (await sendTelegramOutreach(task.id, task.version, key, scope)).data;
  if (receipt.customerId !== customerId || receipt.taskId !== task.id || receipt.taskVersion !== task.version) throw new Error('The Telegram response does not match this experience.');
  options.storage.setItem('ambassadors.telegramReceipt.' + customerId + '.' + task.id + '.v' + task.version, receipt.id);
  if (receipt.status !== 'accepted') throw new Error(receipt.status === 'unknown' ? 'Telegram has not confirmed this send. Check its status before continuing.' : 'Telegram did not accept this experience.');
  onUpdate({ phase: 'accepted' });
  return receipt;
}
