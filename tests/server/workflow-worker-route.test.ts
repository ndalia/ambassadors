import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ process: vi.fn(), response: vi.fn(), refresh: vi.fn(), merchant: vi.fn(), experience: vi.fn() }));
vi.mock('../../src/server/notifications/operator-reply-telegram', () => ({ processNextOperatorReply: mocks.response }));
vi.mock('../../src/server/workflow-jobs', () => ({ processNextWorkflowJob: mocks.process }));
vi.mock('../../src/server/agents/telegram-feedback-refresh', () => ({ processNextTelegramFeedbackRefresh: mocks.refresh }));
vi.mock('../../src/server/agents/merchant-order-notifications', () => ({ processNextMerchantOrderNotification: mocks.merchant }));
vi.mock('../../src/server/customer-experiences', () => ({ processNextCustomerExperience: mocks.experience }));
import { POST } from '../../src/app/api/internal/workflows/run/route';

const origin = 'http://127.0.0.1:3000';
const token = 'local-workflow-worker-secret-only';
const authorization = `Bearer ${token}`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_WORKFLOW_WORKER_TOKEN', token);
  mocks.process.mockResolvedValue({ processed: false });
  mocks.response.mockResolvedValue({ processed: false });
  mocks.refresh.mockResolvedValue({ processed: false });
  mocks.merchant.mockResolvedValue({ processed: false });
  mocks.experience.mockResolvedValue({ processed: false });
});
afterEach(() => vi.unstubAllEnvs());

describe('durable workflow worker route boundary', () => {
  it('requires the private worker token and does not accept browser cookies alone', async () => {
    const attempts: Record<string, string>[] = [{}, { cookie: 'ambassadors_demo_session=fixture' }, { authorization: 'Bearer invalid' }, { authorization: `${authorization}x` }];
    for (const headers of attempts) {
      expect((await POST(new Request(`${origin}/api/internal/workflows/run`, { method: 'POST', headers }))).status).toBe(403);
    }
    expect(mocks.process).not.toHaveBeenCalled();
  });

  it('accepts the configured origin through loopback Next forwarding', async () => {
    mocks.process.mockResolvedValue({ processed: true, jobId: 'job-1', state: 'accepted' });
    const request = new Request('http://localhost:3000/api/internal/workflows/run', {
      method: 'POST',
      headers: { authorization, host: '127.0.0.1:3000', 'x-forwarded-host': '127.0.0.1:3000', 'x-forwarded-for': '127.0.0.1' },
    });
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { processed: true, jobId: 'job-1', state: 'accepted' } });
    expect(mocks.process).toHaveBeenCalledWith(request);
  });

  it('rejects forged origin and forwarding claims before core processing', async () => {
    const cases: Record<string, string>[] = [
      { origin: 'https://evil.invalid' },
      { host: 'evil.invalid' },
      { 'x-forwarded-host': 'evil.invalid' },
      { 'x-forwarded-for': '198.51.100.1' },
      { 'x-forwarded-for': '127.0.0.1, 198.51.100.1' },
    ];
    for (const extra of cases) {
      const response = await POST(new Request(`${origin}/api/internal/workflows/run`, { method: 'POST', headers: { authorization, ...extra } }));
      expect(response.status).toBe(403);
    }
    expect(mocks.process).not.toHaveBeenCalled();
  });

  it('dispatches exactly one fixed support queue and rejects every other selector shape', async () => {
    const response = await POST(new Request(`${origin}/api/internal/workflows/run?queue=customer_reply`, { method: 'POST', headers: { authorization } }));
    expect(response.status).toBe(200); expect(mocks.response).toHaveBeenCalledOnce(); expect(mocks.process).not.toHaveBeenCalled();
    expect((await POST(new Request(`${origin}/api/internal/workflows/run?queue=recommendation_refresh`, { method: 'POST', headers: { authorization } }))).status).toBe(200);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect((await POST(new Request(`${origin}/api/internal/workflows/run?queue=merchant_order`, { method: 'POST', headers: { authorization } }))).status).toBe(200);
    expect(mocks.merchant).toHaveBeenCalledOnce();
    expect((await POST(new Request(`${origin}/api/internal/workflows/run?queue=manual_experience`, { method: 'POST', headers: { authorization } }))).status).toBe(200);
    expect(mocks.experience).toHaveBeenCalledOnce();
    mocks.response.mockClear();
    for (const query of ['queue=purchase','queue=unknown','queue=','queue=customer_reply&queue=customer_reply','queue=customer_reply&extra=1','extra=1']) {
      expect((await POST(new Request(`${origin}/api/internal/workflows/run?${query}`, { method: 'POST', headers: { authorization } }))).status).toBe(400);
    }
    expect(mocks.response).not.toHaveBeenCalled(); expect(mocks.process).not.toHaveBeenCalled();
    expect((await POST(new Request(`${origin}/api/internal/workflows/run?queue=customer_reply`, { method: 'POST', headers: { authorization: 'Bearer forged' } }))).status).toBe(403);
    expect(mocks.response).not.toHaveBeenCalled();
  });

  it.each([
    ['purchase_transactional','transactional','purchase'],['purchase_recommendation','recommendation','purchase'],
    ['merchant_transactional','transactional','merchant'],['merchant_recommendation','recommendation','merchant'],
  ] as const)('dispatches fixed lane %s with the existing private authorization',async(selector,lane,family)=>{
    const request=new Request(`${origin}/api/internal/workflows/run?queue=${selector}`,{method:'POST',headers:{authorization}});
    expect((await POST(request)).status).toBe(200);
    if(family==='purchase'){expect(mocks.process).toHaveBeenCalledExactlyOnceWith(request,lane);expect(mocks.merchant).not.toHaveBeenCalled();}
    else{expect(mocks.merchant).toHaveBeenCalledExactlyOnceWith(lane);expect(mocks.process).not.toHaveBeenCalled();}
    vi.clearAllMocks();
    for(const query of [`queue=${selector}&queue=${selector}`,`queue=${selector}&lane=transactional`,`queue=${selector}&customerId=maya`]){
      expect((await POST(new Request(`${origin}/api/internal/workflows/run?${query}`,{method:'POST',headers:{authorization}}))).status).toBe(400);
    }
    expect((await POST(new Request(`${origin}/api/internal/workflows/run?queue=${selector}`,{method:'POST',headers:{authorization:'Bearer forged'}}))).status).toBe(403);
    expect(mocks.process).not.toHaveBeenCalled();expect(mocks.merchant).not.toHaveBeenCalled();
  });

  it('fails closed when durable workflows are disabled or hosted mode is active', async () => {
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'false');
    expect((await POST(new Request(`${origin}/api/internal/workflows/run`, { method: 'POST', headers: { authorization } }))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    expect((await POST(new Request(`${origin}/api/internal/workflows/run`, { method: 'POST', headers: { authorization } }))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    expect((await POST(new Request(`${origin}/api/internal/workflows/run`, { method: 'POST', headers: { authorization } }))).status).toBe(503);
    expect(mocks.process).not.toHaveBeenCalled();
  });
});
