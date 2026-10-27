// Test harness only. No production imports, migration runner, timers or DB at import.
import { randomUUID,createHash } from 'node:crypto';
import { TARGET } from './trusted-queue-commands.mjs';
import { guardTarget } from './trusted-queue-process.mjs';
import { CASES,observedUntil,closeTracked,finishObserver } from './trusted-queue-plan.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const millis=v=>Date.parse(v);
const noEffects=s=>s.events===0&&s.exchanges===0;
export class HarnessFailure extends Error{constructor(code){super(code);this.code=code;}}
export function check(value,code){if(value!==true)throw new HarnessFailure(code);}
export function success(reply){check(reply?.ok===true,reply?.code??'UNEXPECTED_REPLY');return reply.value;}
export function denial(reply,codes=['CONFLICT']){check(reply?.ok===false&&codes.includes(reply.code),'EXPECTED_DENIAL_MISSING');}
export function assertAuditRetained(before,after){const map=new Map(after.map(v=>[v.id,v.hash]));check(before.every(v=>map.get(v.id)===v.hash),'AUDIT_CHANGED');}
export function assertPreflight(s){
 for(const key of ['users','sessions','bindings','grants','agents','tasks','journal','queue','orders','receipts','messages','mutations','negative'])check(s?.[key]===0,'MUTABLE_TARGET_NOT_EMPTY');
 check(s.customers===3&&s.products===30&&s.inventory===60&&s.consented===true&&typeof s.stock==='string','SEED_MISMATCH');
}
/** @param {{target?:string,port:any,cases?:readonly string[],progress?:(event:any)=>void,wallBudgetMs?:number,caseBudgetMs?:number,signal?:{aborted:boolean}}} options */
export async function runHarness({target=TARGET,port,cases=CASES,progress=()=>{},wallBudgetMs=1200000,caseBudgetMs=300000,signal=undefined}){
 guardTarget(target);check(port&&typeof port.open==='function','PORT_REQUIRED');
 check(cases.length>0&&new Set(cases).size===cases.length&&cases.every(c=>CASES.includes(c)),'INVALID_CASE_SELECTION');
 const start=port.now();let observer=await port.open();const reports=[];let initialAudit,stock;let checks=0;
 const ok=async(s,op,args)=>success(await s.exec(op,args));
 const test=(v,code)=>{checks++;check(v,code);};
 const clock=()=>ok(observer,'clock');
 const waitClock=async at=>{check((typeof at==='string'&&Number.isFinite(Date.parse(at)))||Number.isFinite(at),'INVALID_CLOCK_BOUNDARY');
  let polls=0,maxGap=0;const started=port.now(),wallStarted=Date.now();let previous=started;const timing=()=>{const now=port.now();return{polls,elapsedMs:Math.round(now-started),wallElapsedMs:Date.now()-wallStarted,maxObservationGapMs:Math.round(Math.max(maxGap,now-previous))};};progress({stage:'clock_barrier',status:'WAITING'});try{await observedUntil({now:port.now,query:()=>{const now=port.now();maxGap=Math.max(maxGap,now-previous);previous=now;polls++;return ok(observer,'clock_reached',{at});},predicate:v=>v===true,budgetMs:40000,signal});progress({stage:'clock_barrier',status:'OBSERVED',...timing()});}catch(error){progress({stage:'clock_barrier',status:'FAILED',...timing()});throw error;}};
 let fixture;
 async function scenario(fn,{ttl=900}={}){
  check(!fixture,'NESTED_FIXTURE');const clean=await ok(observer,'preflight');assertPreflight(clean);check(clean.stock===stock,'STOCK_BASELINE_CHANGED');
  fixture={users:[randomUUID(),randomUUID()],grants:[randomUUID(),randomUUID(),randomUUID()],messages:[],agents:[randomUUID(),randomUUID()],keys:[],ttl};fixture.hashes=fixture.grants.map(g=>hash(`unusable-fixture:${g}`));
  const audit=await ok(observer,'audit');const sessions=[];let setupStarted=false;let failed;
  const open=async()=>{const s=await port.open();sessions.push(s);return s;};
  const f=fixture;
  const cap=job=>ok(observer,'capture',{task:job.original.task.id});
  const original=async({mode='sync',legacy=false,customer='maya'}={})=>{
   const h=hash(`synthetic-message:${randomUUID()}`);f.messages.push(h);
   const claim=await ok(observer,'original',{fixture:f,hash:h,mode,legacy,customer});
   check(claim?.task&&typeof claim.task.id==='string'&&typeof claim.task.contextId==='string'&&Number.isInteger(claim.version)&&Number.isInteger(claim.leaseFence)&&typeof claim.leaseToken==='string'&&Number.isFinite(Date.parse(claim.leaseExpiresAt)),'UNEXPECTED_CLAIM');
   const agent=await ok(observer,'agent',{customer});check(agent===f.agents[customer==='jordan'?1:0],'UNEXPECTED_AGENT');
   return{hash:h,original:claim,agent};
  };
  const enroll=async(job,{duration=120000,due,deadline}={})=>{
   const now=await clock();job.due=due??now;job.deadline=deadline??Math.min(now+duration,job.grantExpiry??Infinity);
   job.enrollment=await ok(observer,'enroll',{agent:job.agent,hash:job.hash,due:job.due,deadline:job.deadline});return job;
  };
  const leased=async(opts={})=>{
   const job=await original();await waitClock(job.original.leaseExpiresAt);
   const grant=await ok(observer,'grant_expiry',{grant:f.grants[0]});job.grantExpiry=grant.ms;job.grantExpiryAt=grant.at;
   await enroll(job,opts);
   const items=await ok(observer,'take',{limit:1});test(Array.isArray(items)&&items.length===1,'ONE_CLAIM_REQUIRED');
   test(items[0].claim.task.id===job.original.task.id,'UNEXPECTED_OPERATION_CLAIM');job.work=items[0];return job;
  };
  const revoke=async(s=observer)=>{const key=`queue-revoke-${randomUUID()}`;f.keys.push(key);return ok(s,'revoke',{fixture:f,key});};
  const canonical=async(job,step,claim=job.original,s=observer)=>ok(s,'canonical_advance',{fixture:f,hash:job.hash,claim,step});
  const race=async({hold,wait,releaseAt,expected=['CONFLICT'],assert})=>{
   const a=await open(),b=await open();await ok(a,'begin');const held=await hold(a);let settled=false;
   const pending=wait(b).then(v=>{settled=true;return v;},()=>{settled=true;return{ok:false,code:'PROCESS_ERROR'};});
   let observed;progress({stage:'lock_barrier',status:'WAITING',holderPid:a.pid,waiterPid:b.pid});
   try{await observedUntil({now:port.now,query:async()=>{observed=await ok(observer,'lock_state',{holder:a.pid,waiter:b.pid,holderLabel:a.label,waiterLabel:b.label});check(!settled,'WAITER_FINISHED_WITHOUT_BARRIER');return observed?.holderPresent===true&&observed.waiterPid===b.pid&&observed.waitType==='Lock'&&Array.isArray(observed.blockers)&&observed.blockers.includes(a.pid);},predicate:v=>v===true,budgetMs:5000,signal});}
   catch(error){progress({stage:'lock_barrier',status:'FAILED',holderPid:a.pid,waiterPid:b.pid,observation:observed??null});throw error;}
   progress({stage:'lock_barrier',status:'OBSERVED',holderPid:a.pid,waiterPid:b.pid,observation:observed});
   test(!settled,'WAITER_SETTLED_BEFORE_BARRIER');if(releaseAt)await waitClock(releaseAt);
   await ok(a,'commit');const reply=await pending;
   if(expected)denial(reply,expected);else success(reply);
   if(assert)await assert(held,reply);
  };
  try{
   setupStarted=true;await ok(observer,'setup',{fixture:f});
   await fn({f,ok,open,cap,original,enroll,leased,revoke,canonical,race,clock,waitClock,test,observer});
  }catch(error){failed=error;}
  finally{
   if(observer.closed||observer.pending){const old=observer;try{observer=await port.open();if(old.pending)await port.cancel(observer,old);}catch(error){failed??=error;}finally{try{await old.close();if(observer!==old&&port.waitClosed)await port.waitClosed(observer,old);}catch(error){failed??=error;}}}
   try{await closeTracked({port,observer,sessions});}catch(error){failed??=error;}
   if(setupStarted){
    try{
     const state=await ok(observer,'preflight');check(state.stock===clean.stock&&state.orders===0&&state.receipts===0&&state.negative===0,'BUSINESS_EFFECT_EVIDENCE_HELD');
     assertAuditRetained(audit,await ok(observer,'audit'));
     const trace=await ok(observer,'trace',{fixture:f,before:audit.map(e=>e.id)});check(trace?.valid===true&&trace.exchanges===trace.expectedExchanges&&trace.receipts===trace.expectedReceipts,'TRACE_MISMATCH');
     // Only tracked users/grants/messages/agents/keys are passed to cleanup.
     await ok(observer,'cleanup',{fixture:f});assertPreflight(await ok(observer,'preflight'));
    }catch(error){failed??=error;}
   }
   fixture=undefined;
  }
  if(failed)throw failed;
 }
 const routines={
  async concurrent_claim(){for(const count of [1,2])await scenario(async h=>{
   const jobs=[];for(let i=0;i<count;i++)jobs.push(await h.original());for(const job of jobs)await waitClock(job.original.leaseExpiresAt);
   const due=await clock();for(const j of jobs)await h.enroll(j,{due,deadline:due+120000});
   const ordered=jobs.map(j=>j.enrollment.jobId).sort();
   await h.race({hold:async a=>{const items=await h.ok(a,'take',{limit:count});test(items.length===count&&same(items.map(w=>w.jobId),ordered),'DUE_ORDER_OR_BATCH');return items;},wait:b=>b.exec('take',{limit:count}),expected:null,assert:async(items,reply)=>{
    test(items.length===count&&same(items.map(w=>w.jobId),ordered),'DUE_ORDER_OR_BATCH');test(reply.value.length===0,'DUPLICATE_CLAIM');
    for(const job of jobs){const s=await h.cap(job);test(s.queue.attempt===1&&s.queue.version===s.task.version&&s.queue.fence===s.task.fence,'CLAIM_GENERATION');test(noEffects(s),'CLAIM_EMITTED_OUTPUT');}
   }});
  });},
  async skip_locked(){await scenario(async h=>{
   const jobs=[await h.original(),await h.original()];for(const job of jobs)await waitClock(job.original.leaseExpiresAt);const due=await clock();for(const j of jobs)await h.enroll(j,{due,deadline:due+120000});
   jobs.sort((a,b)=>a.enrollment.jobId.localeCompare(b.enrollment.jobId));const before=await h.cap(jobs[0]);
   const a=await h.open();await h.ok(a,'begin');await h.ok(a,'lock_queue',{job:jobs[0].enrollment.jobId});
   const b=await h.open();const got=await h.ok(b,'take',{limit:2});test(got.length===1&&got[0].jobId===jobs[1].enrollment.jobId,'SKIP_LOCKED_FAILED');
   test(same(before,await h.cap(jobs[0])),'SKIPPED_CANONICAL_CHANGED');await h.ok(a,'rollback');
  });},
  async original_due(){await scenario(async h=>{
   const j=await h.enroll(await h.original());const before=await h.cap(j);test((await h.ok(h.observer,'take',{limit:1})).length===0,'HTTP_LEASE_STOLEN');
   const after=await h.cap(j);test(same(before.task,after.task)&&same(before.journal,after.journal)&&after.queue.attempt===0,'BUSY_ATTEMPT_OR_TASK_CHANGE');test(after.queue.originalDue===j.due&&after.queue.due>=j.due,'ORIGINAL_DUE_CHANGED');
   const replay=await h.ok(h.observer,'enroll',{agent:j.agent,hash:j.hash,due:j.due,deadline:j.deadline});test(replay.jobId===j.enrollment.jobId,'ENROLLMENT_REPLACED');
   const b=await h.open();denial(await b.exec('enroll',{agent:j.agent,hash:j.hash,due:j.due+1,deadline:j.deadline}));test(same(after,await h.cap(j)),'CHANGED_ENROLLMENT_MUTATED');
  });},
  async queue_cas(){for(const op of ['defer','stop'])await scenario(async h=>{
   const j=await h.leased();const before=await h.cap(j);const at=await clock()+31000;
   await h.race({hold:async a=>{await h.ok(a,op,{work:j.work,at,code:'STEP_FAILED'});return h.ok(a,'capture',{task:j.original.task.id});},wait:b=>b.exec(op==='defer'?'stop':'defer',{work:j.work,at,code:'STEP_FAILED'}),assert:async expected=>{
    const after=await h.cap(j);test(same(after,expected),'STALE_QUEUE_CAS_MUTATED');test(same(after.task,before.task)&&same(after.journal,before.journal)&&after.queue.revision===before.queue.revision+1,'QUEUE_CAS_NOT_ONCE');
   }});
  });},
  async renewal_races(){
   for(const kind of ['lease_task','lease_message','grant_task','grant_message','deadline','cancel_first','consent_first','revoke_first','renew_cancel','renew_revoke'])await scenario(async h=>{
    progress({stage:'renewal',variant:kind,status:'RUNNING'});
    const j=await h.leased({duration:kind==='deadline'?3000:120000});const before=await h.cap(j);
    const lock=kind.endsWith('message')?'lock_message':'lock_task';
    const args={task:j.original.task.id,agent:j.agent,hash:j.hash};
    if(kind.startsWith('lease')||kind.startsWith('grant')||kind==='deadline'){
     await h.race({hold:a=>h.ok(a,lock,args),wait:b=>b.exec('renew',{work:j.work}),releaseAt:kind.startsWith('grant')?j.grantExpiryAt:before.task.expiryAt,expected:kind.startsWith('grant')?['UNAUTHORIZED']:['CONFLICT'],assert:async()=>test(same(before,await h.cap(j)),'DENIED_RENEW_MUTATED')});
    }else if(kind==='renew_cancel'||kind==='renew_revoke'){
     await h.race({hold:a=>h.ok(a,'renew',{work:j.work}),wait:b=>kind==='renew_cancel'?b.exec('cancel_task',{fixture:h.f,task:j.original.task.id}):b.exec('revoke',{fixture:h.f,key:(()=>{const k=`queue-revoke-${randomUUID()}`;h.f.keys.push(k);return k;})()}),expected:null,assert:async renewed=>{
      test(renewed.claim.version===j.work.claim.version&&renewed.claim.leaseFence===j.work.claim.leaseFence,'RENEW_CHANGED_PROGRESS');
      const b=await h.open();denial(await b.exec('renew',{work:j.work}),kind==='renew_revoke'?['UNAUTHORIZED']:['CONFLICT']);
      const after=await h.cap(j);test(kind==='renew_cancel'?after.task.state===5&&after.task.fence===before.task.fence+1:same({...after.task,expiry:before.task.expiry,expiryAt:before.task.expiryAt},before.task)&&after.task.expiry===millis(renewed.claim.leaseExpiresAt),'INVERSE_ORDER_STATE');
     }});
    }else{
     const winner=kind==='cancel_first'?'cancel_task':kind==='consent_first'?'consent':'revoke';const key=`queue-revoke-${randomUUID()}`;h.f.keys.push(key);
     await h.race({hold:async a=>{await h.ok(a,winner,{fixture:h.f,task:j.original.task.id,value:false,key});return h.ok(a,'capture',{task:j.original.task.id});},wait:b=>b.exec('renew',{work:j.work}),expected:kind==='cancel_first'?['CONFLICT']:['UNAUTHORIZED'],assert:async expected=>test(same(expected,await h.cap(j)),'LOSING_RENEW_EXTRA_CHANGE')});
    }
   },{ttl:kind.startsWith('grant')?20:900});
  },
  async hard_deadline(){for(const kind of ['deadline','grant','lease'])await scenario(async h=>{
   const j=await h.leased({duration:kind==='deadline'?3000:120000});const before=await h.cap(j);
   await h.race({hold:a=>h.ok(a,'lock_task',{task:j.original.task.id}),wait:b=>b.exec('advance',{work:j.work,step:'profile_loaded',response:null}),releaseAt:kind==='grant'?j.grantExpiryAt:before.task.expiryAt,expected:kind==='grant'?['UNAUTHORIZED']:['CONFLICT'],assert:async()=>test(same(before,await h.cap(j)),'EXPIRED_ADVANCE_MUTATED')});
  },{ttl:kind==='grant'?20:900});},
  async uncertain_commit(){await scenario(async h=>{
   const j=await h.leased();let old=j.work;
   for(const step of ['profile_loaded','proposals_ready']){
    const a=await h.open();await h.ok(a,'begin');await h.ok(a,'advance',{work:old,step});await h.ok(a,'commit');await a.close();
    // Deliberately discard the advance reply; reconcile only with the pre-commit generation.
    const recovered=await h.ok(h.observer,'reconcile',{work:old,step});test(recovered.claim.version===old.claim.version+1&&recovered.claim.checkpointStep===step,'UNCERTAIN_PROGRESS_NOT_EXACT');
    old=recovered;
   }
   const final=await h.cap(j);test(final.task.state===3&&final.task.version===2&&final.events===2&&final.exchanges===1,'DUPLICATE_OR_MISSING_COMPLETION');
   test((await h.ok(h.observer,'take',{limit:1})).length===0,'COMPLETED_RECLAIMED');
  });},
  async restart(){await scenario(async h=>{
   const j=await h.leased();const before=await h.cap(j);const a=await h.open();await h.ok(a,'begin');await h.ok(a,'advance',{work:j.work,step:'profile_loaded'});await h.ok(a,'rollback');test(same(before,await h.cap(j)),'ABORTED_COMMIT_MUTATED');
   const noProgress=await h.ok(h.observer,'reconcile',{work:j.work,step:'profile_loaded'});test(noProgress.claim.version===0&&noProgress.revision===j.work.revision,'NO_PROGRESS_RECONCILE_CHANGED');
   const committed=await h.ok(a,'advance',{work:j.work,step:'profile_loaded'});await a.close();await waitClock(committed.claim.leaseExpiresAt);
   const b=await h.open();const rows=await h.ok(b,'take',{limit:1});test(rows.length===1&&rows[0].claim.checkpointStep==='profile_loaded'&&rows[0].claim.leaseFence>j.work.claim.leaseFence,'RESTART_DID_NOT_RECLAIM');
   const stale=await h.open();denial(await stale.exec('advance',{work:j.work,step:'profile_loaded'}));const staleStop=await h.open();denial(await staleStop.exec('stop',{work:j.work,code:'STEP_FAILED'}));
   const done=await h.ok(b,'advance',{work:rows[0],step:'proposals_ready'});test(done.claim.version===2&&(await h.cap(j)).events===2,'RESTART_DUPLICATED_STEP');
  });},
  async retirement(){
   await scenario(async h=>{const j=await h.enroll(await h.original(),{duration:2000});const before=await h.cap(j);await waitClock(j.deadline);await h.ok(h.observer,'take',{limit:1});const after=await h.cap(j);test(after.queue.state==='stopped'&&after.queue.code==='DEADLINE'&&same(before.task,after.task),'DEADLINE_NOT_RETIRED');});
   await scenario(async h=>{const j=await h.leased({duration:240000});let active=j.work;for(let attempt=1;attempt<=3;attempt++){
    if(attempt===3){const before=await h.cap(j);test((await h.ok(h.observer,'take',{limit:1})).length===0&&same(before,await h.cap(j)),'LIVE_FINAL_ATTEMPT_FENCED');}
    progress({stage:'retirement',attempt,status:'WAITING_REAL_EXPIRY'});await waitClock(active.claim.leaseExpiresAt);const rows=await h.ok(h.observer,'take',{limit:1});
    if(attempt<3){test(rows.length===1&&rows[0].attempt===attempt+1,'ATTEMPT_NOT_INCREMENTED');active=rows[0];}else test(rows.length===0,'EXHAUSTED_RECLAIMED');
   }const after=await h.cap(j);test(after.queue.state==='stopped'&&after.queue.code==='RETRY_EXHAUSTED'&&after.task.state===2&&noEffects(after),'EXHAUSTION_CHANGED_TASK');});
   for(const kind of ['cancel','scrub','complete'])await scenario(async h=>{const j=await h.enroll(await h.original());
    if(kind==='complete'){const profile=await h.canonical(j,'profile_loaded');await h.canonical(j,'proposals_ready',profile);}
    else if(kind==='cancel')await h.ok(h.observer,'cancel_task',{fixture:h.f,task:j.original.task.id});else await h.ok(h.observer,'consent',{fixture:h.f,value:false});
    const before=await h.cap(j);await h.ok(h.observer,'take',{limit:1});const after=await h.cap(j);test(same(before.task,after.task)&&same(before.journal,after.journal)&&before.events===after.events,'RETIREMENT_CHANGED_CANONICAL');test(after.queue.state===(kind==='complete'?'completed':'stopped'),'TERMINAL_NOT_SETTLED');
   });
  },
  async authority_acl(){
   await scenario(async h=>{test((await h.ok(h.observer,'acl')).safe===true,'RPC_ACL');
    for(const kind of ['legacy','checkpointed','input_required','terminal','absent']){
     const j=await h.original({legacy:kind==='legacy',mode:['checkpointed','input_required'].includes(kind)?'checkpointed':'sync'});
     if(kind==='input_required')await h.canonical(j,'profile_loaded');if(kind==='terminal'){const p=await h.canonical(j,'profile_loaded');await h.canonical(j,'proposals_ready',p);}
     const b=await h.open();const now=await clock();denial(await b.exec('enroll',{agent:j.agent,hash:kind==='absent'?hash('absent'):j.hash,due:now,deadline:now+60000}),kind==='legacy'||kind==='absent'?['UNAUTHORIZED']:['CONFLICT']);
    }
    const jordan=await h.original({customer:'jordan'});const maya=await h.original();const wrong=await h.open();const at=await clock();denial(await wrong.exec('enroll',{agent:maya.agent,hash:jordan.hash,due:at,deadline:at+60000}),['UNAUTHORIZED']);
    for(const role of ['anon','authenticated']){const b=await h.open();denial(await b.exec('take',{role,limit:1}),['PERMISSION_DENIED']);}
    const b=await h.open();denial(await b.exec('take',{customer:'other',limit:1}),['INVALID_INPUT']);
   });
   for(const kind of ['disabled','revoked','consent'])await scenario(async h=>{const j=await h.leased();const before=await h.cap(j);
    if(kind==='disabled')await h.ok(h.observer,'disable',{fixture:h.f});else if(kind==='revoked')await h.revoke();else await h.ok(h.observer,'consent',{fixture:h.f,value:false});
    const b=await h.open();const reply=await b.exec('inspect',{work:j.work});if(kind==='consent')test(reply.ok&&reply.value==='profile_consent_ended','CONSENT_GUARD');else denial(reply,['UNAUTHORIZED']);
    await h.ok(h.observer,'take',{limit:1});const after=await h.cap(j);test(after.queue.state==='stopped','INELIGIBLE_QUEUE_STRANDED');if(kind!=='consent')test(same(before.task,after.task),'AUTHORITY_DENIAL_CHANGED_TASK');
   });
  },
  async fixed_limits(){await scenario(async h=>{const j=await h.original();const now=await clock();
   for(const options of [{due:now,deadline:now+360000},{due:now+60000,deadline:now},{due:now,deadline:now+960000}]){const b=await h.open();denial(await b.exec('enroll',{agent:j.agent,hash:j.hash,...options}),['INVALID_INPUT']);}
   await h.enroll(j);const before=await h.cap(j);for(const field of ['deadline_at','enrolled_due_at','max_attempts','lease_seconds','delegation_id','task_id']){const b=await h.open();denial(await b.exec('immutable',{fixture:h.f,job:j.enrollment.jobId,field}),['UNAUTHORIZED']);test(same(before,await h.cap(j)),'IMMUTABLE_LIMIT_CHANGED');}
   for(const limit of [0,101]){const b=await h.open();denial(await b.exec('take',{limit}),['INVALID_INPUT']);}
  });await scenario(async h=>{const j=await h.original();const due=await clock();const b=await h.open();denial(await b.exec('enroll',{agent:j.agent,hash:j.hash,due,deadline:due+150000}),['INVALID_INPUT']);test((await h.cap(j)).queue===null,'GRANT_HORIZON_ENROLLED');},{ttl:120});},
  async revoke_enroll(){for(const first of ['revoke','enroll'])await scenario(async h=>{const j=await h.original();const due=await clock(),deadline=due+120000;
   const key=`queue-revoke-${randomUUID()}`;h.f.keys.push(key);
   await h.race({hold:async a=>{await h.ok(a,first==='revoke'?'revoke':'enroll',first==='revoke'?{fixture:h.f,key}:{agent:j.agent,hash:j.hash,due,deadline});return h.ok(a,'capture',{task:j.original.task.id});},wait:b=>b.exec(first==='revoke'?'enroll':'revoke',first==='revoke'?{agent:j.agent,hash:j.hash,due,deadline}:{fixture:h.f,key}),expected:first==='revoke'?['UNAUTHORIZED']:null,assert:async held=>{
    const after=await h.cap(j);test(same(held.task,after.task)&&same(held.journal,after.journal),'ENROLL_REVOKE_CHANGED_TASK');test(first==='revoke'?after.queue===null:after.queue!==null,'ENROLLMENT_LINEARIZATION');
    if(first==='enroll'){await h.ok(h.observer,'take',{limit:1});test((await h.cap(j)).queue.state==='stopped','REVOKED_ENROLLMENT_EXECUTED');}
   }});
  });},
  async stop_reasons(){await scenario(async h=>{const j=await h.leased();const before=await h.cap(j);
   for(const code of ['CANCELED','PROFILE_CONSENT_ENDED','DEADLINE','RETRY_EXHAUSTED','AUTHORITY_ENDED','FENCED']){const b=await h.open();denial(await b.exec('stop',{work:j.work,code}));test(same(before,await h.cap(j)),'FALSE_STOP_REASON_MUTATED');}
   await h.ok(h.observer,'stop',{work:j.work,code:'STEP_FAILED'});const after=await h.cap(j);test(after.queue.code==='STEP_FAILED'&&same(after.task,before.task),'STEP_STOP_CHANGED_TASK');
  });
   for(const kind of ['CANCELED','PROFILE_CONSENT_ENDED','AUTHORITY_ENDED','DEADLINE','RETRY_EXHAUSTED'])await scenario(async h=>{
    const j=await h.leased({duration:kind==='DEADLINE'?3000:240000});let active=j.work;
    if(kind==='CANCELED')await h.ok(h.observer,'cancel_task',{fixture:h.f,task:j.original.task.id});
    if(kind==='PROFILE_CONSENT_ENDED')await h.ok(h.observer,'consent',{fixture:h.f,value:false});
    if(kind==='AUTHORITY_ENDED')await h.revoke();if(kind==='DEADLINE')await waitClock(j.deadline);
    if(kind==='RETRY_EXHAUSTED')for(let i=1;i<3;i++){await waitClock(active.claim.leaseExpiresAt);const rows=await h.ok(h.observer,'take',{limit:1});test(rows.length===1,'FINAL_ATTEMPT_REQUIRED');active=rows[0];}
    const before=await h.cap(j);await h.ok(h.observer,'stop',{work:active,code:kind});const after=await h.cap(j);test(after.queue.state==='stopped'&&after.queue.code===kind&&same(after.task,before.task)&&same(after.journal,before.journal),'MATCHED_STOP_CHANGED_TASK');
   });
  },
 };
 try{
  const state=await ok(observer,'preflight');assertPreflight(state);check(await ok(observer,'session_count')===0,'OTHER_HARNESS_SESSION');stock=state.stock;initialAudit=await ok(observer,'audit');const acl=await ok(observer,'acl');test(acl.schema===true&&acl.safe===true&&acl.count===8,'ACL_PREFLIGHT_FAILED');
  for(const name of cases){check(!signal?.aborted,'ABORTED');check(port.now()-start<wallBudgetMs,'RUN_TIMEOUT');const at=port.now();const before=checks;progress({case:name,status:'RUNNING'});try{await routines[name]();}catch(error){const candidate=error?.code??error?.message;progress({case:name,status:'FAILED',code:/^[A-Z_]+$/.test(candidate)?candidate:'HARNESS_FAILED'});throw error;}check(!signal?.aborted,'ABORTED');check(port.now()-at<caseBudgetMs,'CASE_TIMEOUT');check(checks>before,'CASE_WITHOUT_ASSERTIONS');reports.push({case:name,status:'PASSED',assertions:checks-before});progress(reports.at(-1));}
  const audit=await ok(observer,'audit');assertAuditRetained(initialAudit,audit);assertPreflight(await ok(observer,'preflight'));test((await ok(observer,'session_count'))===0,'SESSION_LEAK');
  return{status:'PASSED',target,cases:reports,assertions:checks,retainedAudit:audit.length,newAuditIds:audit.filter(e=>!initialAudit.some(i=>i.id===e.id)).map(e=>e.id),scope:port.kind==='local-psql'?'LOCAL_SQL_ONLY_NO_PROVIDER_AUTH':'INJECTED_PORTS_ONLY_NO_SQL_PROOF'};
 }finally{await finishObserver({port,observer});if(typeof port.activeCount==='number')check(port.activeCount===0,'PROCESS_LEAK');}
}
