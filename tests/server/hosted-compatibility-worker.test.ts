import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn(), execute: vi.fn(), plan: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: f.configured, rpc: f.rpc, getDb: vi.fn(() => { throw new Error('No direct database access in worker transport tests.'); }) }));
vi.mock('../../src/server/agents/relationship-planning', () => ({ relationshipPlannerEnabled: () => false, processNextRelationshipPlanningAttempt: f.plan }));
vi.mock('../../src/server/agents/relationship-execution', () => ({ relationshipExecutionEnabled: () => false, processNextRelationshipExecution: f.execute, getRelationshipExecution: vi.fn() }));
import { GET, POST, maxDuration } from '../../src/app/api/internal/relationship-agent/run/route';

const origin = 'https://hosted-compatibility.example';
const workerToken = 'fixture-worker-token-' + 'a'.repeat(48);
const cronToken = 'fixture-cron-token-' + 'b'.repeat(48);
beforeEach(() => {
  vi.clearAllMocks(); f.configured.mockReturnValue(true); f.execute.mockResolvedValue({ processed: false }); f.plan.mockResolvedValue({ processed: false });
  f.rpc.mockImplementation(async (name: string) => name === 'ambassadors_hosted_readiness' ? { version: 'invited-mvp-v1', ready: true, missing: [] } : { processed: false });
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN', workerToken); vi.stubEnv('CRON_SECRET', cronToken);
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); vi.stubEnv('OPENAI_API_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());
const request = (method: 'GET' | 'POST', options: { url?: string; headers?: Record<string, string>; body?: string } = {}) => new Request(options.url ?? origin + '/api/internal/relationship-agent/run', {
  method, headers: { authorization: `Bearer ${method === 'GET' ? cronToken : workerToken}`, ...options.headers }, ...(options.body === undefined ? {} : { body: options.body }),
});
async function deny(req: Request, status = 403) {
  const response = await (req.method === 'GET' ? GET : POST)(req); expect(response.status).toBe(status); expect((await response.json()).ok).toBe(false);
  expect(f.rpc).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled(); expect(f.plan).not.toHaveBeenCalled();
}
it('requires disjoint scheduled and private-dispatch credentials before domain work', async () => {
  await deny(request('GET', { headers: { authorization: `Bearer ${workerToken}` } }));
  await deny(request('POST', { headers: { authorization: `Bearer ${cronToken}` } }));
  await deny(request('GET', { headers: { authorization: '' } })); await deny(request('POST', { headers: { authorization: 'Bearer wrong' } }));
});
const unsafeHeaders: Record<string, string>[] = [
  { host: 'untrusted.example' }, { 'x-forwarded-host': 'untrusted.example' }, { 'x-forwarded-proto': 'http' },
  { 'x-forwarded-host': 'hosted-compatibility.example,untrusted.example' }, { origin }, { cookie: 'ambassadors_auth_access=fixture-cookie' },
];
it.each(unsafeHeaders)('rejects ambiguous proxy or browser authority without database work: %j', async headers => { await deny(request('POST', { headers })); });
it('requires exact HTTPS dispatch origin rather than merely forwarded public host', async () => {
  await deny(request('POST', { url: 'http://hosted-compatibility.example/api/internal/relationship-agent/run', headers: { 'x-forwarded-proto': 'https' } }));
  await deny(request('POST', { url: 'https://untrusted.example/api/internal/relationship-agent/run', headers: { host: 'hosted-compatibility.example' } }));
});
it('rejects query, payload and nonempty normalized POST stream before domain work', async () => {
  await deny(request('GET', { url: origin + '/api/internal/relationship-agent/run?customerId=maya' }), 400);
  await deny(request('POST', { body: '{}' }), 400); await deny(request('POST', { body: ' ' }), 400);
});
it('rotating the private token immediately rejects the old process credential', async () => {
  vi.stubEnv('AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN', 'replacement-fixture-' + 'c'.repeat(48));
  await deny(request('POST'));
  const response = await POST(request('POST', { headers: { authorization: 'Bearer replacement-fixture-' + 'c'.repeat(48) } })); expect(response.status).toBe(200);
});
it.each(['AMBASSADORS_HOSTED_PILOT_ENABLED', 'AMBASSADORS_RELATIONSHIP_AGENT_ENABLED'])('disabled %s stops hosted dispatch before domain work', async flag => {
  vi.stubEnv(flag, 'false'); await deny(request('GET')); await deny(request('POST'));
});
it('blocks dispatch on failed managed readiness before observer, executor or model phases', async () => {
  f.rpc.mockResolvedValue({ version: 'invited-mvp-v1', ready: false, missing: ['fixture_missing_rpc'] });
  const response = await GET(request('GET')); expect(response.status).toBe(503); expect(f.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_hosted_readiness', {});
  expect(f.execute).not.toHaveBeenCalled(); expect(f.plan).not.toHaveBeenCalled();
});
it('allows an empty Next-style POST stream and bounds scheduled handler duration', async () => {
  const response = await POST(request('POST', { body: '' })); expect(response.status).toBe(200); expect(maxDuration).toBe(30);
  expect(f.execute).toHaveBeenCalledOnce(); expect(f.plan).toHaveBeenCalledTimes(2); expect(f.rpc).toHaveBeenCalledWith('ambassadors_relationship_due_tick', { p_org: 'northline' });
});
it('returns bounded HTTP429 before the hosted login can reach Auth', async () => {
  f.rpc.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });
  const { POST: login } = await import('../../src/app/api/v1/auth/login/route');
  const response = await login(new Request(origin + '/api/v1/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'fictional@example.test', password: 'fixture-password-never-sent' }) }));
  expect(response.status).toBe(429); expect(response.headers.get('retry-after')).toBe('17'); expect((await response.json()).error.code).toBe('RATE_LIMITED');
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_hosted_rate_limit', { p_policy: 'auth_login', p_subject: null });
});
