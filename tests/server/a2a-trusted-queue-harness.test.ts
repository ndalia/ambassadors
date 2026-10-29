import { describe,expect,it,vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { TARGET,command } from './helpers/trusted-queue-commands.mjs';
import { guardTarget,identityMatches,createProcessPort } from './helpers/trusted-queue-process.mjs';
import { CASES,makePlan,validateFixture,executionGate,observedUntil,closeTracked,finishObserver } from './helpers/trusted-queue-plan.mjs';

describe('queue harness pure safety boundary; no DB',()=>{
 it.each([TARGET.replace('127.0.0.1','localhost'),TARGET.replace(':54329',':5432'),TARGET.replace('neha@','other@'),TARGET.replace('neha@','neha:secret@'),TARGET+'?host=example.com',TARGET+'#x',TARGET.replace('worker_queue_test','grant_binding_test'),TARGET.replace('postgresql:','postgres:')])('rejects nonexact URI before process/session creation',target=>{
  const spawn=vi.fn();expect(()=>createProcessPort({target,spawnProcess:spawn})).toThrow('TARGET_GUARD');expect(spawn).not.toHaveBeenCalled();
 });
 it('accepts only the explicit future execution gate and validates connected identity',()=>{
  expect(guardTarget(TARGET)).toBe(TARGET);const env={NODE_ENV:'test',AMBASSADORS_QUEUE_HARNESS_ENABLED:'true',AMBASSADORS_QUEUE_TEST_DATABASE_URL:TARGET};
  expect(()=>executionGate(env,['--execute'])).toThrow('EXECUTION_DISABLED');expect(executionGate(env,['--execute','--confirm-db','ambassadors_a2a_worker_queue_test'])).toBe(TARGET);
  expect(identityMatches({database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:9})).toBe(true);
  expect(identityMatches({database:'ambassadors_a2a_grant_binding_test',host:'127.0.0.1',port:54329,user:'neha',pid:9})).toBe(false);
 });
 it('reports all 13 cases as unexecuted and statically verifies current candidates/fixtures',()=>{
  const plan=makePlan();expect(plan.status).toBe('NOT_EXECUTED');expect(plan.target).toBe(TARGET);expect(plan.cases).toEqual(CASES);expect(new Set(plan.cases).size).toBe(13);
 });
 it.each(['drop database x;','truncate x;','reset all;','select pg_sleep(1);','update public.a2a_task_snapshots set lease_expires_at=now();','delete from public.agent_events;','update public."a2a_task_snapshots" set "lease_expires_at"=now();',"do $$ begin execute 'drop table x'; end $$;",'do $$ begin execute dynamic_command; end $$;','\\! unsafe-shell-command']) ('rejects unsafe fixture commands',sql=>{
  expect(()=>validateFixture('-- ambassadors_a2a_worker_queue_test\n'+sql)).toThrow('UNSAFE_FIXTURE');
 });
 it('does not release a holder until an actual blocker predicate is observed',async()=>{
  let now=0;const order:string[]=[];let polls=0;
  await observedUntil({now:()=>now++,query:async()=>{order.push('observe');return ++polls===3;},predicate:(v:unknown)=>v===true});order.push('commit');
  expect(order).toEqual(['observe','observe','observe','commit']);
 });
 it('fails closed on timeout or unexpected observation instead of passing on elapsed time',async()=>{
  let now=0;const commit=vi.fn();await expect(observedUntil({now:()=>now++,budgetMs:3,query:async()=>false,predicate:(v:unknown)=>v===true})).rejects.toThrow('BARRIER_TIMEOUT');expect(commit).not.toHaveBeenCalled();
 });
 it('cancels a pending waiter before rolling back/releasing its holder and closes both',async()=>{
  const calls:string[]=[];const holder={pending:false,closed:false,exec:async()=>{calls.push('rollback-holder');return{ok:true};},close:async()=>{calls.push('close-holder');}};
  const waiter={pending:true,closed:false,exec:async()=>({ok:true}),close:async()=>{calls.push('close-waiter');}};
  await closeTracked({port:{cancel:async()=>{calls.push('cancel-waiter');waiter.pending=false;}},observer:{},sessions:[holder,waiter]});
  expect(calls[0]).toBe('cancel-waiter');expect(calls.indexOf('close-waiter')).toBeLessThan(calls.indexOf('rollback-holder'));expect(calls).toContain('close-holder');
 });
 it('targeted cleanup never deletes events, resets a DB or rewrites lease expiry',()=>{
  const sql=command('cleanup',{fixture:{users:['fixture-user'],grants:['fixture-grant'],messages:['fixture-message'],agents:['fixture-agent'],keys:['fixture-key']}});
  expect(sql).toContain("where id in ('fixture-user')");expect(sql).toContain("message_id_hash in ('fixture-message')");
  expect(sql).not.toMatch(/truncate|drop|delete from public.agent_events|lease_expires_at\s*=/i);
 });
});

import { EventEmitter } from 'node:events';
import { PassThrough,Writable } from 'node:stream';
import { runHarness } from './helpers/trusted-queue-harness.mjs';
import { main } from '../../scripts/verify-trusted-queue.mjs';
class FakeChild extends EventEmitter {
 stdout=new PassThrough();stderr=new PassThrough();sent:string[]=[];killed=false;
 stdin:Writable;
 constructor(identity:unknown,reply?:(sql:string)=>string){super();this.stdin=new Writable({write:(chunk,_enc,done)=>{const sql=String(chunk);this.sent.push(sql);if(sql.trim()==='\\q'){this.emit('close',0);done();return;}const marker=sql.match(/\\echo (QUEUE_DONE_\w+)/)?.[1];const value=reply?reply(sql):sql.includes('current_database()')?JSON.stringify(identity):'';if(marker)this.stdout.write(value+'\n'+marker+'\n');done();}});}
 kill(){this.killed=true;this.emit('close',0);return true;}
}
describe('injected process and target ports',()=>{
 it('verifies the persistent observer backend is gone before gracefully closing the cleanup observer',async()=>{
  const calls:string[]=[];const observer={pending:false,close:async()=>{calls.push('close-main');}};const verifier={exec:async()=>{calls.push('verify-all-others-gone');return{ok:true,value:0};},close:async()=>{calls.push('close-verifier');}};
  await finishObserver({observer,port:{open:async()=>verifier,waitClosed:async(_v:unknown,main:unknown)=>{expect(main).toBe(observer);calls.push('main-backend-gone');}}});
  expect(calls.indexOf('main-backend-gone')).toBeLessThan(calls.indexOf('close-verifier'));expect(calls).toContain('verify-all-others-gone');
 });
 it('still closes the observer when opening its verifier fails and reports failure',async()=>{
  const close=vi.fn();await expect(finishObserver({observer:{close},port:{waitClosed:vi.fn(),open:async()=>{throw new Error('PROCESS_ERROR');}}})).rejects.toThrow('PROCESS_ERROR');expect(close).toHaveBeenCalledTimes(1);
 });
 it('the default CLI path only emits the static plan, without process or database configuration',async()=>{
  const output=vi.fn();const result=await main([],{NODE_ENV:'test'},output);expect(result.status).toBe('NOT_EXECUTED');expect(output).toHaveBeenCalledTimes(1);expect(result.cases).toHaveLength(13);
 });
 it('rejects a late successful observation instead of treating expired wait time as proof',async()=>{
  let at=0;await expect(observedUntil({now:()=>at,query:async()=>{at=5001;return true;},predicate:v=>v===true,budgetMs:5000})).rejects.toThrow('BARRIER_TIMEOUT');
 });
 it('rejects extra process rows and closes the session instead of silently reading only the last row',async()=>{
  const identity={database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:10};
  const child=new FakeChild(identity,sql=>sql.includes('current_database()')?JSON.stringify(identity):sql.includes('clock_timestamp()')?'1\n2':'');
  const port=createProcessPort({target:TARGET,spawnProcess:()=>child});const session=await port.open();expect(await session.exec('clock')).toEqual({ok:false,code:'UNEXPECTED_OUTPUT'});expect(child.killed).toBe(true);expect(port.activeCount).toBe(0);
 });
 it('bounds a stalled process query and leaves it marked uncertain for owned-backend cleanup',async()=>{
  vi.useFakeTimers();try{
   const child=new FakeChild({database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:10});const port=createProcessPort({target:TARGET,spawnProcess:()=>child,timeoutMs:25});const session=await port.open();
   child.stdin.write=(()=>true) as typeof child.stdin.write;const pending=session.exec('clock');await vi.advanceTimersByTimeAsync(25);expect(await pending).toEqual({ok:false,code:'QUERY_TIMEOUT'});expect(session.pending).toBe(true);expect(child.killed).toBe(true);
  }finally{vi.useRealTimers();}
 });
 it('closes the observer on a failing target preflight, without setup or cleanup writes',async()=>{
  const exec=vi.fn(async()=>({ok:true,value:{}}));const close=vi.fn();const port={now:()=>0,open:async()=>({exec,close})};
  await expect(runHarness({target:TARGET,port,cases:['original_due']})).rejects.toThrow('MUTABLE_TARGET_NOT_EMPTY');expect(close).toHaveBeenCalledTimes(1);expect(exec.mock.calls).toHaveLength(1);
 });

 it('checks connected identity before any configuration or write and closes a wrong target',async()=>{
  const child=new FakeChild({database:'ambassadors_a2a_grant_binding_test',host:'127.0.0.1',port:54329,user:'neha',pid:10});
  const spawn=vi.fn(()=>child);const port=createProcessPort({target:TARGET,spawnProcess:spawn});
  await expect(port.open()).rejects.toThrow('CONNECTED_TARGET_GUARD');expect(child.sent).toHaveLength(2);expect(child.sent[0]).toContain('current_database()');expect(child.sent[1].trim()).toBe('\\q');expect(child.sent.join('')).not.toContain('statement_timeout');expect(port.activeCount).toBe(0);
 });
 it('removes inherited connection secrets and uses only the fixed URI without a shell',async()=>{
  const child=new FakeChild({database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:10});const spawn=vi.fn(()=>child);
  const port=createProcessPort({target:TARGET,spawnProcess:spawn});const session=await port.open();
  const options=spawn.mock.calls[0] as unknown as [string,string[],{env:Record<string,string>;shell?:boolean}];
  expect(options[1]).toContain(TARGET);expect(options[2].env.PGPASSFILE).toBe('/dev/null');expect(options[2].env.PGSERVICEFILE).toBe('/dev/null');expect(options[2].env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');expect(options[2].shell).not.toBe(true);
  await session.close();expect(port.activeCount).toBe(0);
 });
 it('rejects malformed observation and abort without committing or querying again',async()=>{
  await expect(observedUntil({now:()=>0,query:async()=>({blocked:true}),predicate:()=>true})).rejects.toThrow('UNEXPECTED_OBSERVATION');
  const query=vi.fn();await expect(observedUntil({now:()=>0,query,predicate:()=>true,signal:{aborted:true}})).rejects.toThrow('ABORTED');expect(query).not.toHaveBeenCalled();
 });
 it('rejects numeric injection before creating SQL and scopes cancellation to tracked DB/label/PID',()=>{
  expect(()=>command('lock_state',{holder:'1;drop database x',waiter:10})).toThrow('INVALID_COMMAND');
  const sql=command('cancel_backend',{pid:10,label:'queue-harness-own'});expect(sql).toContain("datname='ambassadors_a2a_worker_queue_test'");expect(sql).toContain("application_name='queue-harness-own'");expect(sql).toContain('pid=10');
 });
 it('reports rollback failure and still closes every tracked session',async()=>{
  const close=vi.fn();await expect(closeTracked({port:{},observer:{},sessions:[{pending:false,closed:false,exec:async()=>({ok:false}),close}]})).rejects.toThrow('SESSION_CLEANUP_FAILED');expect(close).toHaveBeenCalledTimes(1);
 });
 it('executes the original-due scenario through injected database ports, with setup/cleanup and no process',async()=>{
  let active=false,seq=10;let fixture:any;const opened:any[]=[];const calls:any[]=[];
  const task={state:2,version:0,fence:1,expiry:11000,snapshot:'digest'};const journal={grant:'grant',complete:false,fingerprint:'fp'};let queue:any=null;
  const snapshot=()=>structuredClone({task,journal,queue,events:0,exchanges:0});
  const preflight=()=>({users:active?2:0,sessions:0,bindings:active?2:0,grants:active?3:0,agents:active?1:0,tasks:active?1:0,journal:active?1:0,queue:queue?1:0,orders:0,receipts:0,messages:0,mutations:0,negative:0,customers:3,products:30,inventory:60,stock:'fixed',consented:true});
  const port={now:()=>0,open:async()=>{
   const s:any={pid:++seq,pending:false,closed:false,label:'synthetic',close:async()=>{s.closed=true;},exec:async(op:string,args:any={})=>{
    calls.push({op,args});let value:any;
    if(op==='preflight')value=preflight();else if(op==='session_count')value=opened.filter(v=>!v.closed).length-1;else if(op==='audit')value=[];
    else if(op==='acl')value={schema:true,safe:true,count:8};else if(op==='setup'){active=true;fixture=args.fixture;}else if(op==='clock')value=1000;
    else if(op==='original')value={task:{id:'task',contextId:'context'},version:0,leaseFence:1,leaseToken:'synthetic',leaseExpiresAt:new Date(11000).toISOString()};
    else if(op==='agent')value=fixture.agents[0];
    else if(op==='enroll'){
     if(queue&&(args.due!==queue.originalDue||args.deadline!==queue.deadline)){s.closed=true;return{ok:false,code:'CONFLICT'};}
     queue??={id:'job',revision:1,attempt:0,originalDue:args.due,due:args.due,deadline:args.deadline,state:'ready'};value={jobId:'job',revision:queue.revision,state:queue.state};
    }else if(op==='take'){queue={...queue,due:11000,revision:2,state:'retry'};value=[];}
    else if(op==='capture')value=snapshot();else if(op==='trace')value={valid:true,exchanges:0,expectedExchanges:0,receipts:0,expectedReceipts:0};else if(op==='cleanup'){expect(args.fixture.messages).toHaveLength(1);expect(args.fixture.users).toHaveLength(2);expect(args.fixture.agents).toHaveLength(2);active=false;queue=null;}
    return{ok:true,value};
   }};opened.push(s);return s;
  }};
  const result=await runHarness({target:TARGET,port,cases:['original_due']});expect(result.status).toBe('PASSED');expect(result.scope).toBe('INJECTED_PORTS_ONLY_NO_SQL_PROOF');expect(result.cases).toHaveLength(1);expect(result.cases[0].assertions).toBeGreaterThan(0);expect(opened.every(s=>s.closed)).toBe(true);expect(calls.filter(v=>v.op==='cleanup')).toHaveLength(1);
 });
});


describe('race failure lifecycle through injected database ports; no SQL',()=>{
 it('cancels a blocked waiter and rolls back its holder after barrier timeout, then cleans fixtures and closes the observer',async()=>{
  let at=0,active=false,fixture:any;let takeCount=0,resolveWaiter:(value:any)=>void=()=>{};const opened:any[]=[];const calls:{id:number;op:string}[]=[];
  const preflight=()=>({users:active?2:0,sessions:0,bindings:active?2:0,grants:active?3:0,agents:active?2:0,tasks:active?1:0,journal:active?1:0,queue:active?1:0,orders:0,receipts:0,messages:0,mutations:0,negative:0,customers:3,products:30,inventory:60,stock:'fixed',consented:true});
  const port={now:()=>at+=1000,cancel:async(_observer:unknown,s:any)=>{calls.push({id:s.pid,op:'cancel'});s.pending=false;resolveWaiter({ok:false,code:'CANCELED_QUERY'});},open:async()=>{
   const s:any={pid:10+opened.length,pending:false,closed:false,close:async()=>{s.closed=true;calls.push({id:s.pid,op:'close'});},exec:async(op:string,args:any={})=>{
    calls.push({id:s.pid,op});let value:any;
    if(op==='preflight')value=preflight();else if(op==='audit')value=[];else if(op==='session_count')value=0;else if(op==='acl')value={schema:true,safe:true,count:8};
    else if(op==='setup'){active=true;fixture=args.fixture;}else if(op==='trace')value={valid:true,exchanges:0,expectedExchanges:0,receipts:0,expectedReceipts:0};else if(op==='cleanup')active=false;
    else if(op==='original')value={task:{id:'task',contextId:'context'},version:0,leaseFence:1,leaseToken:'synthetic',leaseExpiresAt:new Date(11000).toISOString()};
    else if(op==='agent')value=fixture.agents[0];else if(op==='clock')value=1000;else if(op==='clock_reached')value=true;else if(op==='lock_state')value={holderPresent:true,holderPid:args.holder,waiterPid:args.waiter,waitType:null,blockers:[]};
    else if(op==='enroll')value={jobId:'job',revision:1,state:'ready'};
    else if(op==='take'){if(++takeCount===1)value=[{jobId:'job'}];else{s.pending=true;return new Promise(resolve=>{resolveWaiter=resolve;});}}
    return{ok:true,value};
   }};opened.push(s);return s;
  }};
  const progress=vi.fn();await expect(runHarness({target:TARGET,port,cases:['concurrent_claim'],progress})).rejects.toThrow('BARRIER_TIMEOUT');expect(progress).toHaveBeenCalledWith({case:'concurrent_claim',status:'FAILED',code:'BARRIER_TIMEOUT'});
  expect(calls.some(c=>c.op==='commit')).toBe(false);expect(calls.filter(c=>c.op==='cancel')).toHaveLength(1);expect(calls.findIndex(c=>c.op==='cancel')).toBeLessThan(calls.findIndex(c=>c.op==='rollback'&&c.id===11));
  expect(calls.filter(c=>c.op==='cleanup')).toHaveLength(1);expect(active).toBe(false);expect(opened.every(s=>s.closed)).toBe(true);
 });
});


describe('final lifecycle review regressions; injected ports only',()=>{
 it('closes the cleanup verifier even when the main observer close fails',async()=>{
  const close=vi.fn();const waitClosed=vi.fn();const observer={pending:false,close:vi.fn(async()=>{throw new Error('PROCESS_CLOSE_TIMEOUT');})};
  const verifier={exec:async()=>({ok:true,value:0}),close};
  await expect(finishObserver({observer,port:{open:async()=>verifier,waitClosed}})).rejects.toThrow('PROCESS_CLOSE_TIMEOUT');
  expect(waitClosed).toHaveBeenCalledTimes(1);expect(close).toHaveBeenCalledWith({requireGraceful:true});
 });
 it('verifies backend closure after a tracked actor close failure and still reports failure',async()=>{
  const waitClosed=vi.fn();const session={pending:false,closed:false,exec:async()=>({ok:true}),close:async()=>{throw new Error('PROCESS_CLOSE_TIMEOUT');}};
  await expect(closeTracked({port:{waitClosed},observer:{},sessions:[session]})).rejects.toThrow('SESSION_CLEANUP_FAILED');expect(waitClosed).toHaveBeenCalledTimes(1);
 });
 it('rejects a late backend-gone observation',async()=>{
  let at=0;const port=createProcessPort({target:TARGET,spawnProcess:vi.fn(),now:()=>at});
  await expect(port.waitClosed({exec:async()=>{at=9000;return{ok:true,value:true};}},{pid:10,label:'queue-harness-own'})).rejects.toThrow('BACKEND_SESSION_LEAK');
 });
 it('refuses conflicting plan/execute modes before opening any port',async()=>{
  const output=vi.fn();await expect(main(['--plan','--execute'],{NODE_ENV:'test'},output)).rejects.toThrow('CONFLICTING_MODES');expect(output).not.toHaveBeenCalled();
 });
 it('treats broken process stdin as uncertain and closes the child',async()=>{
  const child=new FakeChild({database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:10});const port=createProcessPort({target:TARGET,spawnProcess:()=>child});const session=await port.open();
  child.stdin.emit('error',new Error('synthetic broken pipe'));expect(session.pending).toBe(true);expect(session.closed).toBe(true);expect(port.activeCount).toBe(0);
 });
});


describe('complete routine implementation manifest; static only',()=>{
 it('defines exactly the 13 async routine keys with awaited scenarios and real assertions',()=>{
  const source=readFileSync('tests/server/helpers/trusted-queue-harness.mjs','utf8');
  const ast=ts.createSourceFile('trusted-queue-harness.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let routines:ts.ObjectLiteralExpression|undefined;
  const find=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='routines'&&node.initializer&&ts.isObjectLiteralExpression(node.initializer))routines=node.initializer;ts.forEachChild(node,find);};find(ast);
  expect(routines).toBeDefined();const methods=routines!.properties;expect(methods.map(m=>m.name!.getText(ast)).sort()).toEqual([...CASES].sort());
  for(const member of methods){
   expect(ts.isMethodDeclaration(member)).toBe(true);const method=member as ts.MethodDeclaration;expect(method.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword)).toBe(true);expect(method.body).toBeDefined();
   let awaitedScenario=false,assertion=false;const inspect=(node:ts.Node)=>{if(ts.isAwaitExpression(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='scenario')awaitedScenario=true;if(ts.isCallExpression(node)&&['test','denial','check'].includes(node.expression.getText(ast)))assertion=true;ts.forEachChild(node,inspect);};inspect(method.body!);
   expect(awaitedScenario).toBe(true);expect(assertion).toBe(true);
  }
 });
 it('uses no sleep or pg_sleep in contention routines or compiled commands',()=>{
  for(const file of ['harness','commands'])expect(readFileSync(`tests/server/helpers/trusted-queue-${file}.mjs`,'utf8')).not.toMatch(/pg_sleep|\bsleep\s*\(/);
 });
 it('refuses an existing populated target before setup or mutation',async()=>{
  const exec=vi.fn(async()=>({ok:true,value:{users:1}}));const close=vi.fn();const open=vi.fn(async()=>({exec,close}));
  await expect(runHarness({target:TARGET,port:{now:()=>0,open},cases:['original_due']})).rejects.toThrow('MUTABLE_TARGET_NOT_EMPTY');expect(exec.mock.calls).toHaveLength(1);expect(close).toHaveBeenCalledTimes(1);
 });
});


describe('parenthesized session-gone transport regression; no DB',()=>{
 it('sends NOT EXISTS as a boolean before casting and closes both injected sessions',async()=>{
  let pid=10,probes=0;const port=createProcessPort({target:TARGET,spawnProcess:()=>{const identity={database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:++pid};return new FakeChild(identity,sql=>{
   if(sql.includes('current_database()'))return JSON.stringify(identity);
   if(sql.includes('from pg_stat_activity')){expect(sql).toContain('select (not exists(');expect(sql).toContain('))::text;');probes++;return 'true';}
   return '';
  });}});
  const main=await port.open(),verifier=await port.open();await main.close();await port.waitClosed(verifier,main);await verifier.close({requireGraceful:true});expect(probes).toBe(1);expect(port.activeCount).toBe(0);
 });
});


describe('bounded observation cadence; injected clock only',()=>{
 it('yields between negative observations while requiring the actual predicate',async()=>{
  let polls=0;const yieldPoll=vi.fn(async()=>{});await observedUntil({now:()=>0,query:async()=>++polls===3,predicate:v=>v===true,yieldPoll});expect(polls).toBe(3);expect(yieldPoll).toHaveBeenCalledTimes(2);
 });
});


describe('consent fixture service-role boundary; injected transport only',()=>{
 it('guards only the synthetic customer binding and explicitly uses service role without auth.users access',async()=>{
  const child=new FakeChild({database:'ambassadors_a2a_worker_queue_test',host:'127.0.0.1',port:54329,user:'neha',pid:10});const port=createProcessPort({target:TARGET,spawnProcess:()=>child});const session=await port.open();
  await session.exec('begin');await session.exec('consent',{fixture:{users:['synthetic-user']},value:false});const sql=child.sent.find(v=>v.includes('update public.customers'))!;expect(sql).toContain('set role service_role;');expect(sql).toContain('public.auth_bindings');expect(sql).toContain("b.auth_user_id='synthetic-user'");expect(sql).toContain('b.org_id=c.org_id');expect(sql).toContain('b.customer_id=c.id');expect(sql).not.toContain('auth.users');await session.exec('rollback');await session.close();expect(port.activeCount).toBe(0);
 });
});
