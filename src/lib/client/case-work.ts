import type {
  CaseWorkClaimInput,
  CaseWorkHandoffInput,
  CaseWorkMutation,
  CaseWorkNoteInput,
  CaseWorkTriageInput,
  CaseWorkWorkspace,
} from '../../contracts/case-work';
import { createIdempotencyKey, request as apiRequest } from '../api-client';

const request = async <T>(path: string, input?: unknown): Promise<T> => (await apiRequest<T>(path, input)).data;

export const caseWorkKey = (action: string) => createIdempotencyKey('case-work-' + action);

export function getCaseWork(caseId: string, input: { limit?: number; cursor?: string } = {}): Promise<CaseWorkWorkspace> {
  const query = new URLSearchParams({ limit: String(input.limit ?? 20) });
  if (input.cursor) query.set('cursor', input.cursor);
  return request<CaseWorkWorkspace>('/cases/' + encodeURIComponent(caseId) + '/work?' + query.toString());
}

export const claimCaseWork = (caseId: string, input: CaseWorkClaimInput) => request<CaseWorkMutation>('/cases/' + encodeURIComponent(caseId) + '/work/claim', input);
export const handoffCaseWork = (caseId: string, input: CaseWorkHandoffInput) => request<CaseWorkMutation>('/cases/' + encodeURIComponent(caseId) + '/work/handoff', input);
export const noteCaseWork = (caseId: string, input: CaseWorkNoteInput) => request<CaseWorkMutation>('/cases/' + encodeURIComponent(caseId) + '/work/note', input);
export const triageCaseWork = (caseId: string, input: CaseWorkTriageInput) => request<CaseWorkMutation>('/cases/' + encodeURIComponent(caseId) + '/work/triage', input);
