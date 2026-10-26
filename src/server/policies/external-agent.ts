import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors';

export type ExternalAgentPrincipal = {
  actorId: 'personal_agent_demo';
  customerId: string;
  orgId: 'northline';
  allowPurchases: boolean;
};

export function requireExternalAgent(request: Request): ExternalAgentPrincipal {
  const token = process.env.AMBASSADORS_AGENT_TOKEN;
  const customerId = process.env.AMBASSADORS_AGENT_CUSTOMER_ID;
  const expiresAt = Date.parse(process.env.AMBASSADORS_AGENT_EXPIRES_AT || '');
  if (!token || token.length < 32 || !customerId || !Number.isFinite(expiresAt)) {
    throw new AppError('NOT_CONFIGURED', 'External demo delegation is not configured.');
  }
  const supplied = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/)?.[1];
  if (!supplied || expiresAt <= Date.now()) throw new AppError('UNAUTHORIZED', 'A valid unexpired demo delegation is required.');
  const hash = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(hash(supplied), hash(token))) throw new AppError('UNAUTHORIZED', 'A valid unexpired demo delegation is required.');
  const origin = request.headers.get('origin');
  const url = new URL(request.url);
  const expectedOrigin = `${url.protocol}//${request.headers.get('host') || url.host}`;
  if (origin && origin !== expectedOrigin) throw new AppError('UNAUTHORIZED', 'Cross-origin agent requests are not allowed.');
  return { actorId: 'personal_agent_demo', customerId, orgId: 'northline', allowPurchases: process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES === 'true' };
}
