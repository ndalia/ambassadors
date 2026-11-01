import { ApiError, advanceBrowserSessionRevision } from '../api-client';
import type { AuthConfiguration, Result } from '../../contracts';
export type { AuthConfiguration } from '../../contracts';
export type HostedSession = { actorId: string; role: 'customer' | 'operator' | 'manager'; customerId?: string; orgId: 'northline'; expiresAt: number; simulated: false };
let configuration: Promise<AuthConfiguration> | null = null;
async function authRequest<T>(path: string, input?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try { response = await fetch('/api/v1/auth/' + path, { method: input === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000), ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) }); }
  catch { throw new ApiError('NETWORK_ERROR', 'We couldn’t reach this workspace. Try again.'); }
  let result: Result<T>;
  try { result = await response.json(); } catch { throw new ApiError('INVALID_RESPONSE', 'The workspace returned an unreadable sign-in response.'); }
  if (!result || typeof result !== 'object' || !('ok' in result)) throw new ApiError('INVALID_RESPONSE', 'The workspace returned an unreadable sign-in response.');
  if (!result.ok) throw new ApiError(result.error.code, result.error.message, result.error.details);
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The sign-in request could not be completed.');
  return result.data;
}
export function getAuthConfiguration(refresh = false): Promise<AuthConfiguration> {
  if (refresh) configuration = null;
  if (!configuration) {
    const pending = authRequest<AuthConfiguration>('config').then(value => {
      if (!value || !['local-demo', 'supabase'].includes(value.mode) || typeof value.configured !== 'boolean') throw new ApiError('INVALID_RESPONSE', 'The workspace sign-in configuration could not be verified.');
      return value;
    });
    configuration = pending; void pending.catch(() => { if (configuration === pending) configuration = null; });
  }
  return configuration;
}
function session(value: HostedSession): HostedSession {
  if (!value || typeof value.actorId !== 'string' || !value.actorId.trim() || value.actorId.length > 200 || value.orgId !== 'northline' || value.simulated !== false || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()
    || value.role === 'customer' && (typeof value.customerId !== 'string' || !value.customerId.trim() || value.customerId.length > 200 || value.actorId !== value.customerId)
    || value.role === 'operator' && (value.actorId !== 'operator_demo' || value.customerId !== undefined)
    || value.role === 'manager' && (value.actorId !== 'manager_demo' || value.customerId !== undefined)
    || !['customer', 'operator', 'manager'].includes(value.role)) throw new ApiError('UNAUTHORIZED', 'Your session could not be verified. Sign in again.');
  return { actorId: value.actorId, role: value.role, orgId: 'northline', expiresAt: value.expiresAt, simulated: false, ...(value.role === 'customer' ? { customerId: value.customerId } : {}) };
}
export const getHostedSession = async (signal?: AbortSignal) => session(await authRequest<HostedSession>('session', undefined, signal));
export const refreshHostedSession = async (signal?: AbortSignal) => session(await authRequest<HostedSession>('refresh', {}, signal));
export const signInHostedSession = async (email: string, password: string) => session(await authRequest<HostedSession>('login', { email: email.trim(), password }));
export async function signOutHostedSession() { const result = await authRequest<{ signedOut: true }>('logout', {}); if (result?.signedOut !== true) throw new ApiError('INVALID_RESPONSE', 'Sign out could not be confirmed.'); advanceBrowserSessionRevision(); }
