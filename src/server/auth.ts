import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors';
import { getHostedAppOrigin, resolveHostedPrincipal } from './hosted-auth';
import { getDb, isDbConfigured, ORG_ID } from './db';

export type Role = 'customer' | 'operator' | 'manager';
export type Principal = { actorId: string; role: Role; customerId?: string; orgId: 'northline'; expiresAt: number };
export const SESSION_COOKIE = 'ambassadors_demo_session';
const localHosts = ['localhost', '127.0.0.1', '[::1]'];
const personas: Record<string, { role: Role; customerId?: string }> = {
  maya: { role: 'customer', customerId: 'maya' },
  jordan: { role: 'customer', customerId: 'jordan' },
  priya: { role: 'customer', customerId: 'priya' },
  operator_demo: { role: 'operator' },
  manager_demo: { role: 'manager' },
};
const dynamicCustomerId = /^customer-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function assertDynamicCustomer(customerId: string): Promise<void> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Customer sessions require the local demo database.');
  const { data, error } = await getDb().from('customers').select('id,consented').eq('org_id', ORG_ID).eq('id', customerId).maybeSingle();
  if (error || !data?.consented) throw new AppError('UNAUTHORIZED', 'This local customer profile is unavailable.');
}

export function isSupabaseAuthMode(): boolean {
  const mode = process.env.AMBASSADORS_AUTH_MODE?.trim().toLowerCase();
  if (!mode || mode === 'local') return false;
  if (mode === 'supabase') return true;
  throw new AppError('NOT_CONFIGURED', 'AMBASSADORS_AUTH_MODE must be local or supabase.');
}

function secret(): string {
  const value = process.env.AMBASSADORS_SESSION_SECRET;
  if (!value || value.length < 32) throw new AppError('NOT_CONFIGURED', 'A server-only demo session secret of at least 32 characters is required.');
  return value;
}

export function assertLocalDemo(request: Request): void {
  const url = new URL(request.url);
  const host = request.headers.get('host') || url.host;
  let actual: URL;
  try { actual = new URL(`${url.protocol}//${host}`); }
  catch { throw new AppError('UNAUTHORIZED', 'Invalid local host.'); }
  if (isSupabaseAuthMode() || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !localHosts.includes(url.hostname) || !localHosts.includes(actual.hostname)) {
    throw new AppError('UNAUTHORIZED', 'Local demo sessions are disabled on this host.');
  }
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (request.headers.has('authorization') || (forwardedHost && forwardedHost !== host)) {
    throw new AppError('UNAUTHORIZED', 'External transports cannot create local persona sessions.');
  }
  if (!['GET', 'HEAD'].includes(request.method)) assertSameOrigin(request);
}

export function assertSameOrigin(request: Request): void {
  if (isSupabaseAuthMode()) {
    const expected = getHostedAppOrigin();
    const site = request.headers.get('sec-fetch-site');
    if (request.headers.get('origin') !== expected || (site && site.toLowerCase() !== 'same-origin')) {
      throw new AppError('UNAUTHORIZED', 'An explicit same-origin action is required.');
    }
    return;
  }
  const url = new URL(request.url);
  const origin = `${url.protocol}//${request.headers.get('host') || url.host}`;
  if (request.headers.get('origin') !== origin || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site') || '')) {
    throw new AppError('UNAUTHORIZED', 'An explicit same-origin action is required.');
  }
}

export function issueSession(persona: string): { principal: Principal; cookie: string } {
  const fixed = personas[persona] ?? (dynamicCustomerId.test(persona) ? { role: 'customer' as const, customerId: persona } : undefined);
  if (!fixed) throw new AppError('UNAUTHORIZED', 'Unknown demo persona.');
  const principal: Principal = { actorId: persona, ...fixed, orgId: 'northline', expiresAt: Date.now() + 60 * 60 * 1000 };
  const payload = Buffer.from(JSON.stringify(principal)).toString('base64url');
  const signature = createHmac('sha256', secret()).update(payload).digest('base64url');
  return { principal, cookie: `${SESSION_COOKIE}=${payload}.${signature}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600` };
}

export async function issueLocalCustomerSession(persona: string): Promise<{ principal: Principal; cookie: string }> {
  if (dynamicCustomerId.test(persona)) await assertDynamicCustomer(persona);
  return issueSession(persona);
}

export function getPrincipal(request: Request): Principal {
  assertLocalDemo(request);
  const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  if (!cookie) throw new AppError('UNAUTHORIZED', 'Select a local demo persona first.');
  const [payload, signature, extra] = cookie.split('.');
  const expected = createHmac('sha256', secret()).update(payload || '').digest();
  const supplied = Buffer.from(signature || '', 'base64url');
  if (extra || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw new AppError('UNAUTHORIZED', 'Invalid demo session.');
  let principal: Principal;
  try { principal = JSON.parse(Buffer.from(payload, 'base64url').toString()); }
  catch { throw new AppError('UNAUTHORIZED', 'Invalid demo session.'); }
  const fixed = personas[principal.actorId] ?? (dynamicCustomerId.test(principal.actorId) ? { role: 'customer' as const, customerId: principal.actorId } : undefined);
  if (!fixed || principal.orgId !== 'northline' || principal.role !== fixed.role || principal.customerId !== fixed.customerId || principal.expiresAt <= Date.now()) {
    throw new AppError('UNAUTHORIZED', 'Invalid or expired demo session.');
  }
  return principal;
}

export async function resolvePrincipal(request: Request): Promise<Principal> {
  if (isSupabaseAuthMode()) return resolveHostedPrincipal(request);
  const principal = getPrincipal(request);
  if (dynamicCustomerId.test(principal.actorId)) await assertDynamicCustomer(principal.actorId);
  return principal;
}

export function requireRole(principal: Principal, role: Role | 'staff'): void {
  if (role === 'staff' ? principal.role === 'customer' : principal.role !== role) throw new AppError('UNAUTHORIZED', 'This persona does not have permission for that action.');
}
