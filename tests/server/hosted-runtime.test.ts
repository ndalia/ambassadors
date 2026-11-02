import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), orgReady: true, principal: { actorId: 'manager_demo', orgId: 'northline', role: 'manager', expiresAt: Date.now() + 60000 } }));
vi.mock('../../src/server/db', () => ({ rpc: m.rpc, isDbConfigured: () => true, ORG_ID: 'northline', getDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.orgReady ? { id: 'northline' } : null, error: null }) }) }) }) }) }));
vi.mock('../../src/server/hosted-auth', () => ({ getHostedAppOrigin: () => { if (!process.env.AMBASSADORS_APP_ORIGIN) throw new Error('origin missing'); return process.env.AMBASSADORS_APP_ORIGIN; }, resolveHostedPrincipal: async () => m.principal }));
import { runRelationshipObjectiveTick } from '../../src/server/agents/relationship-objective';
import { handle } from '../../src/server/http';
import { GET as health } from '../../src/app/api/health/route';
import { GET as authConfig } from '../../src/app/api/v1/auth/config/route';
import { assertHostedRuntimeReady } from '../../src/server/runtime';
import { hostedLimitPolicy } from '../../src/server/hosted-rate-limit';
const origin = 'https://invited.example.test';
const token = 'hosted-relationship-worker-fixture-secret-32bytes';
beforeEach(() => {
  vi.clearAllMocks(); m.orgReady = true; vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN', token);
  vi.stubEnv('CRON_SECRET', `${token}-cron`);
  m.rpc.mockImplementation(async (name: string) => name === 'ambassadors_hosted_readiness'
    ? { version: 'invited-mvp-v1', ready: true, missing: [] } : name === 'ambassadors_hosted_rate_limit' ? { allowed: true, retryAfterSeconds: 0 } : { processed: false });
});
afterEach(() => vi.unstubAllEnvs());
function tick(method = 'POST', headers: Record<string, string> = {}, url = `${origin}/api/internal/relationship-agent/run`) {
  return new Request(url, { method, headers: { authorization: `Bearer ${method === 'GET' ? `${token}-cron` : token}`, ...headers } });
}
describe('hosted private relationship dispatcher', () => {
  it.each(['GET', 'POST'])('runs %s only through readiness and the same durable observer', async method => {
    expect(await runRelationshipObjectiveTick(tick(method, { 'x-forwarded-for': '198.51.100.1', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'invited.example.test' }))).toEqual({ processed: false });
    expect(m.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_hosted_readiness', 'ambassadors_relationship_due_tick']);
  });
  const deniedHeaders: Record<string, string>[] = [
    { authorization: '' }, { authorization: `Bearer ${token}-old` }, { cookie: 'browser=session' }, { origin },
    { host: 'evil.test' }, { 'x-forwarded-host': 'evil.test' }, { 'x-forwarded-proto': 'http' },
  ];
  it.each(deniedHeaders)('rejects wrong credential or browser/proxy authority before SQL %#', async headers => {
    await expect(runRelationshipObjectiveTick(tick('POST', headers))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('does not permit manual-worker credentials on the scheduled GET adapter', async () => {
    await expect(runRelationshipObjectiveTick(tick('GET', { authorization: `Bearer ${token}` }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each(['missing', 'same', 'whitespace'])('rejects %s scoped worker configuration before SQL readiness', async invalid => {
    if (invalid === 'missing') vi.stubEnv('CRON_SECRET', '');
    else if (invalid === 'same') vi.stubEnv('CRON_SECRET', token);
    else vi.stubEnv('CRON_SECRET', `${token} invalid`);
    await expect(runRelationshipObjectiveTick(tick())).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    expect((await health()).status).toBe(503);
  });
  it('does not mark an enabled planner ready without its provider configuration', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'true'); vi.stubEnv('OPENAI_API_KEY', '');
    expect((await health()).status).toBe(503); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('fails closed when schema readiness is missing without advancing an objective', async () => {
    m.rpc.mockResolvedValue({ version: 'invited-mvp-v1', ready: false, missing: ['missing_rpc'] });
    await expect(runRelationshipObjectiveTick(tick())).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).toHaveBeenCalledTimes(1);
  });
  it('enforces key rotation and never falls back to the local worker key', async () => {
    vi.stubEnv('AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN', `${token}-rotated`); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN', token);
    await expect(runRelationshipObjectiveTick(tick())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
describe('persistent hosted entry-point throttles', () => {
  it('uses a global login budget and returns bounded Retry-After without calling auth', async () => {
    m.rpc.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const action = vi.fn();
    const response = await handle(new Request(`${origin}/api/v1/auth/login`, { method: 'POST', headers: { origin, 'x-forwarded-for': 'made-up-client' } }), action, { public: true, mutation: true });
    expect(response.status).toBe(429); expect(response.headers.get('retry-after')).toBe('12'); expect(action).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_hosted_rate_limit', { p_policy: 'auth_login', p_subject: null });
  });
  it('binds model limits to the verified principal, ignoring a requested actor', async () => {
    const response = await handle(new Request(`${origin}/api/v1/customers/maya/relationship-objective/check?actorId=other`, { method: 'POST', headers: { origin } }), async () => 'ok', { mutation: true, role: 'manager' });
    expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_hosted_rate_limit', { p_policy: 'model', p_subject: 'manager_demo' });
  });
  it.each(['/api/v1/auth/refresh', '/api/v1/customer-agent/tasks', '/api/v1/agent-delegations', '/api/integrations/zapier/orders'])('selects a bounded policy for %s', path => expect(hostedLimitPolicy(path)).not.toBeNull());
});

describe('public hosted configuration and health', () => {
  it('reports only safe auth mode/configuration and never probes a provider', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://project.example.test'); vi.stubEnv('SUPABASE_ANON_KEY', 'fixture-public-key');
    expect((await (await authConfig()).json()).data).toEqual({ mode: 'supabase', configured: true });
    vi.stubEnv('SUPABASE_ANON_KEY', ''); vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', '');
    expect((await (await authConfig()).json()).data.configured).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires hosted enablement and complete schema permissions before public health is green', async () => {
    vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'false');
    expect((await health()).status).toBe(503); expect(m.rpc).not.toHaveBeenCalled();
    vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true');
    const ready = await health(); expect(ready.status).toBe(200);
    expect((await ready.json()).data.mode).toBe('hosted_simulated');
    m.rpc.mockResolvedValue({ version: 'invited-mvp-v1', ready: false, missing: ['private_rpc'] });
    const unavailable = await health(); expect(unavailable.status).toBe(503);
    expect(JSON.stringify(await unavailable.json())).not.toContain('private_rpc');
  });
});


describe('hosted Telegram readiness', () => {
  const channel = () => {
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'true');
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN', 'telegram_worker_fixture_secret_32_bytes');
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', 'telegram_webhook_fixture_secret_32_bytes');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456789:fictional_fixture_bot_token_32_bytes');
    vi.stubEnv('TELEGRAM_BOT_USERNAME', 'fixture_bot');
  };
  it.each(['missing', 'overlap', 'webhookOverlap', 'bot'])('fails closed on %s configuration before database access', async invalid => {
    channel();
    if (invalid === 'missing') vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN', '');
    if (invalid === 'overlap') vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', 'telegram_worker_fixture_secret_32_bytes');
    if (invalid === 'webhookOverlap') vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', token);
    if (invalid === 'bot') vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    await expect(assertHostedRuntimeReady()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires service-only channel schema readiness without contacting a provider', async () => {
    channel();
    m.rpc.mockImplementation(async name => name === 'ambassadors_hosted_readiness' ? { version: 'invited-mvp-v1', ready: true, missing: [] } : { ready: true, missing: [] });
    await expect(assertHostedRuntimeReady()).resolves.toBeUndefined();
    expect(m.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_hosted_readiness', 'ambassadors_hosted_telegram_readiness']);
    m.rpc.mockImplementation(async name => name === 'ambassadors_hosted_readiness' ? { version: 'invited-mvp-v1', ready: true, missing: [] } : { ready: false, missing: ['private_missing_rpc'] });
    await expect(assertHostedRuntimeReady()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });
});


describe('one-shot hosted relationship wake adapter', () => {
  const dispatch = '10000000-0000-4000-8000-000000000001';
  const nonce = 'n'.repeat(43);
  const scheduled = (headers: Record<string, string> = {}, path = '/api/internal/relationship-agent/run') => new Request('https://ambassadors-mvp.vercel.app' + path, { headers: { 'x-ambassadors-wake-id': dispatch, 'x-ambassadors-wake-token': nonce, ...headers } });
  beforeEach(() => vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'https://ambassadors-mvp.vercel.app'));
  it('runs one consumed wake and makes replay a no-op before canonical work', async () => {
    let claimed = false;
    m.rpc.mockImplementation(async name => {
      if (name === 'ambassadors_hosted_readiness') return { version: 'invited-mvp-v1', ready: true, missing: [] };
      if (name === 'ambassadors_hosted_http_scheduler_consume') { const result = !claimed; claimed = true; return result; }
      return { processed: false };
    });
    expect(await runRelationshipObjectiveTick(scheduled())).toEqual({ processed: false });
    expect(await runRelationshipObjectiveTick(scheduled())).toEqual({ processed: false });
    expect(m.rpc.mock.calls.filter(call => call[0] === 'ambassadors_relationship_due_tick')).toHaveLength(1);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_hosted_http_scheduler_consume', { p_queue: 'relationship', p_dispatch: dispatch, p_token: nonce });
  });
  const invalidWakeHeaders: Record<string, string>[] = [{ authorization: 'Bearer private-manual-token' }, { cookie: 'session=fixture' }, { origin: 'https://ambassadors-mvp.vercel.app' }, { 'x-forwarded-host': 'foreign.test' }, { 'x-ambassadors-wake-token': '' }];
  it.each(invalidWakeHeaders)('rejects mixed credentials or browser/proxy input before SQL %#', async headers => {
    await expect(runRelationshipObjectiveTick(scheduled(headers))).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('binds the queue to the exact fixed path and rejects query input', async () => {
    for (const path of ['/api/internal/telegram/run', '/api/internal/relationship-agent/run?customerId=maya']) {
      await expect(runRelationshipObjectiveTick(scheduled({}, path))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
