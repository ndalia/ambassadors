import type { WorkflowId } from '@/contracts';
import { createIdempotencyKey } from '@/lib/api-client';

export const WORKFLOW_ACTIVATION_STORAGE_KEY = 'ambassadors:workflow-proposal-activations:v1';
export type PendingWorkflowActivation = { workflowId: WorkflowId; expectedRevision: number; idempotencyKey: string };
const storageError = 'Saved activation requests could not be read or updated. Restore browser session storage before trying again.';

export function isPendingWorkflowActivation(value: unknown): value is PendingWorkflowActivation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<PendingWorkflowActivation>;
  return Object.keys(item).length === 3 && Object.keys(item).every(key => ['workflowId', 'expectedRevision', 'idempotencyKey'].includes(key))
    && (item.workflowId === 'purchase_confirmation' || item.workflowId === 'personalized_followup')
    && Number.isInteger(item.expectedRevision) && item.expectedRevision! > 0 && item.expectedRevision! <= 2147483646
    && typeof item.idempotencyKey === 'string' && item.idempotencyKey.length >= 8 && item.idempotencyKey.length <= 160;
}
export function readWorkflowActivations(): PendingWorkflowActivation[] {
  try {
    const items: unknown = JSON.parse(window.sessionStorage.getItem(WORKFLOW_ACTIVATION_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(items) || items.length > 20 || !items.every(isPendingWorkflowActivation)) throw new Error();
    const sources = items.map(item => item.workflowId + ':' + item.expectedRevision);
    if (new Set(sources).size !== items.length || new Set(items.map(item => item.idempotencyKey)).size !== items.length) throw new Error();
    return items;
  } catch { throw new Error(storageError); }
}
function writeWorkflowActivations(items: PendingWorkflowActivation[]) {
  try { window.sessionStorage.setItem(WORKFLOW_ACTIVATION_STORAGE_KEY, JSON.stringify(items)); }
  catch { throw new Error(storageError); }
}
export function beginWorkflowActivation(workflowId: WorkflowId, expectedRevision: number): PendingWorkflowActivation {
  const items = readWorkflowActivations();
  const existing = items.find(item => item.workflowId === workflowId && item.expectedRevision === expectedRevision);
  if (existing) return existing;
  if (items.length === 20) throw new Error('Finish a saved activation request before starting another. This browser can retain up to 20 unresolved requests.');
  const entry = { workflowId, expectedRevision, idempotencyKey: createIdempotencyKey('workflow-proposal-activate') };
  if (!isPendingWorkflowActivation(entry)) throw new Error(storageError);
  writeWorkflowActivations([...items, entry]);
  return entry;
}
export function finishWorkflowActivation(entry: PendingWorkflowActivation) {
  const items = readWorkflowActivations();
  const remaining = items.filter(item => item.workflowId !== entry.workflowId || item.expectedRevision !== entry.expectedRevision || item.idempotencyKey !== entry.idempotencyKey);
  if (remaining.length !== items.length) writeWorkflowActivations(remaining);
}
