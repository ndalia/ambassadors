import { rpc } from './db';
import { AppError } from './errors';
import { hostedPilotEnabled } from './runtime';
export type HostedLimitPolicy = 'auth_login' | 'auth_refresh' | 'agent' | 'model' | 'delegation' | 'integration';
export async function enforceHostedRateLimit(policy: HostedLimitPolicy, actorId?: string): Promise<void> {
  if (!hostedPilotEnabled()) return;
  const result = await rpc<{ allowed: boolean; retryAfterSeconds: number }>('ambassadors_hosted_rate_limit', { p_policy: policy, p_subject: actorId ?? null });
  if (!result || typeof result.allowed !== 'boolean' || !Number.isInteger(result.retryAfterSeconds) || result.retryAfterSeconds < 0 || result.retryAfterSeconds > 60) throw new AppError('NOT_CONFIGURED', 'The hosted request limiter is unavailable.');
  if (!result.allowed) throw new AppError('RATE_LIMITED', 'Too many requests. Try again shortly.', { retryAfterSeconds: Math.max(1, result.retryAfterSeconds) });
}
export function hostedLimitPolicy(path: string): HostedLimitPolicy | null {
  if (path === '/api/v1/auth/login') return 'auth_login';
  if (path === '/api/v1/auth/refresh') return 'auth_refresh';
  if (path.includes('/delegations') || path.includes('/agent-delegations')) return 'delegation';
  if (path.startsWith('/api/integrations/')) return 'integration';
  if (path.includes('/reasoning') || path.endsWith('/relationship-objective/check') || path.endsWith('/relationship-objective/planner')) return 'model';
  if (path.startsWith('/api/v1/customer-agent/') || /\/customers\/[^/]+\/agent\//.test(path)) return 'agent';
  return null;
}
