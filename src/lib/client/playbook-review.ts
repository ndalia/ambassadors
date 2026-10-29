import type { Playbook } from '../../contracts';
import { ApiError, approvePlaybook, createIdempotencyKey, type DataMode, type DemoPersona } from '../api-client';

export type ReviewDecision = 'approve' | 'reject';
export type ReviewKeyStore = Map<string, { signature: string; key: string }>;
export function playbookReviewScope(playbook: Playbook): string {
  return JSON.stringify([playbook.status, playbook.enabled, playbook.code, playbook.description, playbook.sourceCaseId, playbook.constraints.maxOrderValueCents, playbook.constraints.storeStockGte, playbook.constraints.customerConsentRequired]);
}
export async function submitPlaybookReview(input: { playbook: Playbook; decision: ReviewDecision; notes: string; reviewedScope?: string; persona: DemoPersona | null; dataMode: DataMode; keys: ReviewKeyStore }) {
  const { playbook, decision } = input;
  const notes = input.notes.trim();
  if (input.persona !== 'manager_demo') throw new ApiError('UNAUTHORIZED', 'Only a manager can record a playbook decision.');
  if (input.dataMode !== 'live_demo') throw new ApiError('NOT_CONFIGURED', 'Decisions require persisted workflow data.');
  if (playbook.status !== 'proposed') throw new ApiError('CONFLICT', 'This playbook has already been reviewed. Refresh the queue.');
  const scope = playbookReviewScope(playbook);
  if (input.reviewedScope !== scope || notes.length < 10 || notes.length > 2000) throw new ApiError('INVALID_INPUT', 'Review the current scope and enter 10–2000 characters of notes.');
  const signature = JSON.stringify([decision, notes, scope]);
  const previous = input.keys.get(playbook.id);
  const key = previous?.signature === signature ? previous.key : createIdempotencyKey('playbook-' + decision);
  input.keys.set(playbook.id, { signature, key });
  return approvePlaybook(playbook.id, { approverId: 'manager_demo', decision, notes, idempotencyKey: key });
}
