import type { RunEventPage, RunSummary } from '../../contracts/run-history';
import { ApiError, request, type ApiResponse } from '../api-client';

async function requestHistory<T>(path: string, signal?: AbortSignal): Promise<ApiResponse<T>> {
  return request<T>(path, undefined, undefined, signal);
}

export async function getRunSummary(id: string, signal?: AbortSignal) {
  const result = await requestHistory<RunSummary>('/runs/' + encodeURIComponent(id) + '/summary', signal);
  if (!result.data || result.data.id !== id || typeof result.data.customerId !== 'string' || typeof result.data.task !== 'string') {
    throw new ApiError('INVALID_RESPONSE', 'The run summary did not match the requested run.');
  }
  return result;
}

export function getRunEventsPage(id: string, input: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  if (input.cursor) query.set('cursor', input.cursor);
  query.set('limit', String(input.limit ?? 20));
  return requestHistory<RunEventPage>('/runs/' + encodeURIComponent(id) + '/events/page?' + query, signal).then(result => {
    const page = result.data;
    if (!page || !Array.isArray(page.items) || page.items.some(event => !event || typeof event !== 'object' || event.runId !== id) || !Number.isSafeInteger(page.total) || page.total < 0 || page.nextCursor !== null && typeof page.nextCursor !== 'string'
      || !Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 50 || page.items.length > page.limit) {
      throw new ApiError('INVALID_RESPONSE', 'The run event page could not be verified.');
    }
    return result;
  });
}
