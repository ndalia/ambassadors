import type { Result, WorkerHealth } from '../../contracts';
import { ApiError } from '../api-client';

export async function getWorkerHealth(): Promise<WorkerHealth> {
  const response = await fetch('/api/workflows/health', { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  let result: Result<WorkerHealth>;
  try { result = await response.json() as Result<WorkerHealth>; }
  catch { throw new ApiError('INVALID_RESPONSE', 'Worker health returned an unreadable response.'); }
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new ApiError('INVALID_RESPONSE', 'Worker health returned an unexpected response.');
  if (!result.ok) throw new ApiError(result.error.code, result.error.message);
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'Worker health could not be read.');
  return result.data;
}
