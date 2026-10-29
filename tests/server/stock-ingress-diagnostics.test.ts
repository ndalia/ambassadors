import { afterEach,beforeEach,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn(),append:vi.fn(),abort:vi.fn(),configured:true}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>m.configured,rpc:m.rpc,getDb:()=>({rpc:m.append})}));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST } from '../../src/app/api/integrations/zapier/stock-adjustments/route';
import { GET } from '../../src/app/api/workflows/stock-ingress-diagnostics/route';
const origin='http://127.0.0.1:3000',token='unit-stock-secret-'+'a'.repeat(40);
const saved={id:'11111111-1111-4111-8111-111111111111',receivedAt:'2026-10-29T18:00:02Z',capability:'stock_adjustments',stage:'validation',reason:'INVALID_INPUT',httpStatus:400};
const valid={eventId:'stock-event-001',productId:'denim-wide-01',locationId:'ONLINE',occurredAt:'2026-10-29T18:00:01Z',expectedRevision:3,adjustment:4};
function post(value:unknown={},headers:Record<string,string>={},query=''){return POST(new Request(origin+'/api/integrations/zapier/stock-adjustments'+query,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...headers},body:JSON.stringify(value)}));}
function get(persona='manager_demo',query=''){return GET(new Request(origin+'/api/workflows/stock-ingress-diagnostics'+query,{headers:{cookie:issueSession(persona).cookie.split(';')[0]!}}));}
beforeEach(()=>{
 vi.resetAllMocks();m.configured=true;m.append.mockReturnValue({abortSignal:m.abort});m.abort.mockResolvedValue({data:saved,error:null});m.rpc.mockResolvedValue({asOf:saved.receivedAt,limit:20,entries:[saved]});
 for(const [k,v]of Object.entries({AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_APP_ORIGIN:origin,AMBASSADORS_SESSION_SECRET:'a'.repeat(48),AMBASSADORS_ZAPIER_TOKEN:token,AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED:'true'}))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());
it('records authenticated pre-domain validation only with no caller data',async()=>{
 const response=await post({private:'payload',eventId:'untrusted-private-id'});expect(response.status).toBe(400);expect(response.headers.get('X-Ambassadors-Diagnostic-Id')).toBe(saved.id);
 expect(m.append).toHaveBeenCalledExactlyOnceWith('ambassadors_local_stock_ingress_diagnostic_append',{});expect(m.abort).toHaveBeenCalledWith(expect.any(AbortSignal));expect(m.rpc).not.toHaveBeenCalled();
 expect(JSON.stringify(await response.json())).not.toMatch(/private|untrusted/);
 expect((await post(valid,{},'?private=value')).status).toBe(400);expect(m.append).toHaveBeenCalledTimes(2);
});
it('records malformed JSON and oversized body without storing either',async()=>{
 const malformed=new Request(origin+'/api/integrations/zapier/stock-adjustments',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:'{"private":'});
 expect((await POST(malformed)).status).toBe(400);expect((await post({private:'x'.repeat(17000)})).status).toBe(400);
 expect(m.append.mock.calls).toEqual([['ambassadors_local_stock_ingress_diagnostic_append',{}],['ambassadors_local_stock_ingress_diagnostic_append',{}]]);
});
it('never records auth failure or disabled integration',async()=>{
 expect((await post({}, {authorization:'Bearer wrong'})).status).toBe(403);expect((await post({}, {origin})).status).toBe(403);
 vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED','false');expect((await post()).status).toBe(503);expect(m.append).not.toHaveBeenCalled();
});
it('keeps domain INVALID_INPUT outside diagnostic catch',async()=>{
 m.rpc.mockRejectedValue(new AppError('INVALID_INPUT','Domain validation rejected.'));const response=await post(valid);expect(response.status).toBe(400);expect(response.headers.has('X-Ambassadors-Diagnostic-Id')).toBe(false);expect(m.append).not.toHaveBeenCalled();
});
it('does not record valid semantic conflict receipts',async()=>{
 m.rpc.mockResolvedValue({...valid,id:saved.id,status:'conflict',reason:'REVISION_MISMATCH',revision:4,quantityBefore:2,quantityAfter:2,receivedAt:saved.receivedAt,appliedAt:null});
 expect((await post(valid)).status).toBe(200);expect(m.append).not.toHaveBeenCalled();
});
it('preserves original400 and noheader for failed, ambiguous or unsafe receipts',async()=>{
 for(const result of [{data:null,error:{message:'private sql'}},{data:{...saved,private:'secret'},error:null},{data:{...saved,id:'invalid'},error:null}]){
  m.abort.mockResolvedValueOnce(result);const response=await post();expect(response.status).toBe(400);expect(response.headers.has('X-Ambassadors-Diagnostic-Id')).toBe(false);expect(await response.json()).toMatchObject({error:{code:'INVALID_INPUT',message:'Request body does not match the endpoint contract.'}});
 }
 m.abort.mockRejectedValueOnce(Error('ambiguous private'));const response=await post();expect(response.status).toBe(400);expect(response.headers.has('X-Ambassadors-Diagnostic-Id')).toBe(false);
});
it('requires staff, local configured storage and noquery for history',async()=>{
 expect((await get('maya')).status).toBe(403);expect((await get('manager_demo','?limit=21')).status).toBe(400);expect(m.rpc).not.toHaveBeenCalled();
 expect((await get()).status).toBe(200);expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_stock_ingress_diagnostics',{});
 vi.stubEnv('AMBASSADORS_LOCAL_DEMO','false');expect((await get()).status).toBe(403);
});
it('fails closed on unavailable or unsafe history',async()=>{
 for(const value of [{asOf:saved.receivedAt,limit:20,entries:[saved,saved]},{asOf:saved.receivedAt,limit:20,entries:[{...saved,private:'payload'}]},{asOf:saved.receivedAt,limit:20,entries:[{...saved,reason:'OTHER'}]}]){m.rpc.mockResolvedValue(value);expect((await get()).status).toBe(500);}
 m.rpc.mockRejectedValue(Error('unavailable'));expect((await get()).status).toBe(500);
});

it('bounds an ambiguous append with a two second abort signal',async()=>{
 const timeout=new AbortController();const spy=vi.spyOn(AbortSignal,'timeout').mockReturnValue(timeout.signal);
 m.abort.mockImplementationOnce((signal:AbortSignal)=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({data:null,error:{message:'timeout'}}),{once:true})));
 const pending=post();await vi.waitFor(()=>expect(m.abort).toHaveBeenCalled());expect(spy).toHaveBeenCalledWith(2000);timeout.abort();
 const response=await pending;expect(response.status).toBe(400);expect(response.headers.has('X-Ambassadors-Diagnostic-Id')).toBe(false);spy.mockRestore();
});
