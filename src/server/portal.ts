import type { Principal } from './auth';
import { assertLocalDemo, issueLocalCustomerSession, resolvePrincipal, SESSION_COOKIE } from './auth';
import { AppError, handle } from './http';
import { getCustomer } from './repositories/reads';

export const PORTAL_COOKIE = 'ambassadors_portal_session';

export async function issuePortalSession(customerId: string) {
  const customer = await getCustomer(customerId);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'This customer storefront is unavailable.');
  const session = await issueLocalCustomerSession(customerId);
  if (session.principal.role !== 'customer') throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  return { principal: session.principal, cookie: session.cookie.replace(`${SESSION_COOKIE}=`, `${PORTAL_COOKIE}=`).replace('Path=/;', 'Path=/api/portal;') };
}

export async function resolvePortalPrincipal(request: Request): Promise<Principal> {
  assertLocalDemo(request);
  const value = request.headers.get('cookie')?.split(';').map(item => item.trim()).find(item => item.startsWith(`${PORTAL_COOKIE}=`))?.slice(PORTAL_COOKIE.length + 1);
  if (!value) throw new AppError('UNAUTHORIZED', 'Choose a customer storefront first.');
  const headers = new Headers(request.headers);
  headers.set('cookie', `${SESSION_COOKIE}=${value}`);
  const principal = await resolvePrincipal(new Request(request.url, { method: request.method, headers }));
  if (principal.role !== 'customer' || !principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  const customer = await getCustomer(principal.customerId);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'This customer storefront is unavailable.');
  return principal;
}

export function portalRequest<T>(request: Request, action: (principal: Principal) => Promise<T>, mutation = false, successStatus?: (data: T) => number) {
  return handle(request, async () => action(await resolvePortalPrincipal(request)), { public: true, mutation, successStatus });
}
