import type { CustomerOutreachDraft } from '../../contracts';
import type { Principal } from '../auth';
import { AppError } from '../errors';
import { getCatalogWithStock, getCustomer } from '../repositories/reads';
import { getBrain, getTask } from './customer-agent';
import { getOptionalTaskReasoning } from './task-reasoning';

export async function getCustomerOutreach(principal: Principal, taskId: string): Promise<CustomerOutreachDraft> {
  const [task, brain] = await Promise.all([getTask(principal, taskId), getBrain(principal)]);
  if (task.stale || task.brainRevision !== brain.agent.brainRevision || task.memoryConsentId !== brain.memoryConsentId
    || task.state !== 'input_required' || task.checkpoint?.step !== 'proposals_ready') {
    throw new AppError('CONFLICT', 'Prepare current recommendations before reviewing an outreach draft.');
  }
  const proposal = task.checkpoint.proposals?.proposals[0];
  if (!proposal) throw new AppError('NOT_FOUND', 'No eligible recommendation is available for an outreach draft.');
  const [customer, catalog] = await Promise.all([getCustomer(task.customerId), getCatalogWithStock()]);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'The customer profile is unavailable.');
  const selected = catalog.find(item => item.product.id === proposal.productId);
  if (!selected || selected.product.priceCents !== proposal.priceCents || selected.product.priceCents > customer.budgetCents
    || selected.onlineQty + selected.storeQty <= 0) {
    throw new AppError('CONFLICT', 'The offer changed. Prepare recommendations again before reviewing a draft.');
  }
  const preferredStyles = brain.memories.find(memory => memory.key === 'preferred_styles')?.value ?? customer.preferredStyles;
  const preferredColors = brain.memories.find(memory => memory.key === 'preferred_colors')?.value ?? customer.preferredColors;
  const { product } = selected;
  const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(product.priceCents / 100);
  const reasoning = await getOptionalTaskReasoning(principal, taskId);
  if ((reasoning && reasoning.status !== 'ready') || (!reasoning && process.env.OPENAI_API_KEY?.trim())) {
    throw new AppError('APPROVAL_REQUIRED', 'Complete the requested model analysis before reviewing or sending this message.');
  }
  const modelResult = reasoning?.result;
  if (modelResult && modelResult.topProductId !== product.id) throw new AppError('CONFLICT', 'The model analysis no longer matches this offer.');
  const rationale = modelResult?.candidateRationales.find(item => item.productId === product.id)?.rationale ?? proposal.rationale;
  return {
    taskId: task.id, version: task.version, customerId: customer.id, channel: 'sms', state: 'draft',
    message: modelResult?.message ?? `Hi ${customer.name.split(' ')[0]}, we picked ${product.name} (${price}) for you. ${proposal.rationale} Review your picks in Ambassadors. Any purchase needs your approval.`,
    analysis: { productId: product.id, productName: product.name, priceCents: product.priceCents,
      rationale, preferredStyles, preferredColors, budgetCents: customer.budgetCents },
    delivery: { state: 'not_configured', reason: 'Connect an SMS sender to deliver this message.' },
  };
}
