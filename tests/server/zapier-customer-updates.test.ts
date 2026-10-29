import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
import { issueSession } from '../../src/server/auth';
import { POST } from '../../src/app/api/integrations/zapier/customer-updates/route';
import { GET as revision } from '../../src/app/api/integrations/zapier/customers/[id]/revision/route';
import { GET as source } from '../../src/app/api/v1/integrations/zapier/route';
import { AppError } from '../../src/server/errors';
const origin = 'http://127.0.0.1:3000';
const token = 'unit-test-zapier-secret-only-'+'a'.repeat(40);
const payload = { eventId: 'zapier-event-001', customerId: 'maya', occurredAt: '2026-10-28T14:30:01.123456-07:00', expectedRevision: 3,
  patch: { preferredStyles: [' RELAXED '], preferredColors: [' Cream '], size: ' M ', budgetCents: 10000 } };
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: payload.eventId, customerId: 'maya', status: 'applied', reason: null,
  expectedRevision: 3, revision: 4, appliedFields: ['budgetCents','preferredColors','preferredStyles','size'], occurredAt: '2026-10-28T21:30:01.123Z', receivedAt: '2026-10-28T21:30:02.000Z', appliedAt: '2026-10-28T21:30:02.000Z',
  patch: { notes: 'Private note value' }, token: 'not-public', fingerprint: 'not-public' };
function request(body: unknown = payload, headers: Record<string,string> = {}, path = '/api/integrations/zapier/customer-updates') {
  return new Request(origin+path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : {'content-type':'application/json'}), ...headers },
    ...(body === undefined ? {} : {body:JSON.stringify(body)}) });
}
function getRequest(path: string, headers: Record<string,string> = {}) { return new Request(origin+path,{headers:{authorization:`Bearer ${token}`,...headers}}); }
beforeEach(() => {
  vi.resetAllMocks();vi.stubEnv('AMBASSADORS_AUTH_MODE','local');vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true');vi.stubEnv('AMBASSADORS_APP_ORIGIN',origin);
  vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED','true');vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN',token);vi.stubEnv('AMBASSADORS_SESSION_SECRET','staff-zapier-unit-secret-at-least-32-characters');
  m.rpc.mockImplementation(async (name:string) => name.endsWith('_revision') ? {customerId:'maya',revision:3,notes:'private'} : name.endsWith('_source') ? {customerId:'maya',revision:4,receipts:[receipt],token:'private'} : receipt);
});
afterEach(()=>vi.unstubAllEnvs());
describe('local authenticated Zapier preference adapter',()=>{
  it('normalizes only the four preference fields and source timestamp before the atomic RPC',async()=>{
    const response=await POST(request());expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_zapier_customer_update',{p_org:'northline',p_event_id:payload.eventId,p_customer:'maya',p_occurred_at:'2026-10-28T21:30:01.123Z',p_expected_revision:3,
      p_patch:{preferredStyles:['relaxed'],preferredColors:['cream'],size:'M',budgetCents:10000}});
    const data=(await response.json()).data;
    expect(data).toMatchObject({eventId:payload.eventId,status:'applied',revision:4});
    expect(JSON.stringify(data)).not.toMatch(/Private note|not-public|fingerprint|token|patch/);
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it('rejects missing, changed, and cookie-only credentials before private storage',async()=>{
    for(const authorization of ['',`Bearer ${token}x`,'bearer '+token,'Basic '+token]) expect((await POST(request(payload,{authorization}))).status).toBe(403);
    const cookie=issueSession('operator_demo').cookie.split(';')[0]!;
    expect((await POST(request(payload,{authorization:'',cookie}))).status).toBe(403);expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects every Origin and browser fetch metadata even with the right token',async()=>{
    for(const originValue of [origin,'https://evil.invalid','null']) expect((await POST(request(payload,{origin:originValue}))).status).toBe(403);
    expect((await revision(getRequest('/api/integrations/zapier/customers/maya/revision',{'sec-fetch-site':'same-origin'}),{params:Promise.resolve({id:'maya'})})).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects non-loopback URLs, forged forwarding headers, hosted mode and disabled configuration',async()=>{
    for(const headers of [{host:'evil.invalid'},{'x-forwarded-host':'evil.invalid'},{'x-forwarded-for':'192.0.2.1'},{'x-forwarded-for':'127.0.0.1, 192.0.2.1'}] as Record<string,string>[]) expect((await POST(request(payload,headers))).status).toBe(403);
    const foreign=new Request('https://evil.invalid/api/integrations/zapier/customer-updates',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(payload)});
    expect((await POST(foreign)).status).toBe(403);
    vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase');expect((await POST(request())).status).toBe(403);vi.stubEnv('AMBASSADORS_AUTH_MODE','local');
    vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED','false');expect((await POST(request())).status).toBe(503);vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED','true');
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN','short');expect((await POST(request())).status).toBe(503);expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects consent, messaging, identity and unrelated fields, empty patches and invalid timestamps',async()=>{
    const patches=[{}, {consented:true},{messagePreference:'proactive'},{notes:'new notes'},{name:'Changed name'},{orgId:'another'}, {preferredStyles:['']},{preferredColors:Array(13).fill('blue')},{size:'x'.repeat(13)},{budgetCents:-1},{budgetCents:1000001}];
    for(const patch of patches) expect((await POST(request({...payload,patch}))).status).toBe(400);
    for(const occurredAt of ['2026-10-28T14:30:01','yesterday','2026-99-01T00:00:00Z']) expect((await POST(request({...payload,occurredAt}))).status).toBe(400);
    expect((await POST(request({...payload,agentId:'operator_demo'}))).status).toBe(400);
    expect((await POST(request({...payload,eventId:'short'}))).status).toBe(400);expect(m.rpc).not.toHaveBeenCalled();
  });
  it('returns the saved receipt on replay and preserves durable conflict/stale decisions without retrying',async()=>{
    const first=(await (await POST(request())).json()).data;const again=(await (await POST(request())).json()).data;expect(again).toEqual(first);
    for(const status of ['ignored_stale','conflict']){
      m.rpc.mockResolvedValueOnce({...receipt,status,reason:status==='conflict'?'REVISION_MISMATCH':'SOURCE_EVENT_NOT_NEWER',appliedFields:[]});
      const response=await POST(request());expect(response.status).toBe(200);expect((await response.json()).data.status).toBe(status);
    }
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','Event payload changed.'));expect((await POST(request({...payload,patch:{size:'L'}}))).status).toBe(409);
    expect(m.rpc.mock.calls.every(call=>call[0]==='ambassadors_local_zapier_customer_update')).toBe(true);
  });
  it('returns only exact customer/revision and propagates unknown-customer denial',async()=>{
    const context={params:Promise.resolve({id:'maya'})};const response=await revision(getRequest('/api/integrations/zapier/customers/maya/revision'),context);
    expect((await response.json()).data).toEqual({customerId:'maya',revision:3});
    expect((await revision(getRequest('/api/integrations/zapier/customers/maya/revision?orgId=other'),context)).status).toBe(400);
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND','Customer not found.'));expect((await revision(getRequest('/api/integrations/zapier/customers/maya/revision'),context)).status).toBe(404);
  });
  it('shows safe staff source metadata even when disabled, without exposing credentials or patch values',async()=>{
    vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED','false');
    const cookie=issueSession('manager_demo').cookie.split(';')[0]!;
    const response=await source(new Request(origin+'/api/v1/integrations/zapier?customerId=maya',{headers:{cookie}}));expect(response.status).toBe(200);
    const data=(await response.json()).data;expect(data).toMatchObject({enabled:false,configured:true,customerId:'maya',revision:4,endpoint:'/api/integrations/zapier/customer-updates',revisionEndpoint:'/api/integrations/zapier/customers/maya/revision'});
    expect(JSON.stringify(data)).not.toMatch(/not-public|private|Private note|fingerprint|token|patch/);
    const customerCookie=issueSession('maya').cookie.split(';')[0]!;
    expect((await source(new Request(origin+'/api/v1/integrations/zapier?customerId=maya',{headers:{cookie:customerCookie}}))).status).toBe(403);
  });
});
