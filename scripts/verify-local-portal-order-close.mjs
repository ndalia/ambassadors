import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
// Disposable database only. No application process or provider calls.
import { execFileSync,spawn } from 'node:child_process';
import { readFileSync,readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const database='ambassadors_checkout_close_test';
assert.deepEqual(process.argv.slice(2),['--confirm-disposable-db',database]);
const env={...process.env};for(const key of Object.keys(env))if(/^PG/.test(key))delete env[key];
Object.assign(env,{PGHOST:'127.0.0.1',PGPORT:'54329',PGUSER:userInfo().username,PGDATABASE:database,PGCONNECT_TIMEOUT:'3',PGGSSENCMODE:'disable'});
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
function sql(input,db=database){try{return execFileSync('psql',args,{input,env:{...env,PGDATABASE:db},encoding:'utf8',timeout:20000,stdio:['pipe','pipe','pipe']}).trim();}catch(error){const code=/ERROR:\s+([A-Z_]+)/.exec(error.stderr?.toString()||'')?.[1];throw new Error('Disposable SQL verification failed'+(code?`: ${code}`:'.'));}}
const q=value=>`'${String(value).replaceAll("'","''")}'`;
const key=()=>`close-test-${randomUUID()}`;
const sessions=[];
function session(label){
 const child=spawn('psql',args,{env:{...env,PGAPPNAME:label},stdio:['pipe','pipe','pipe']});const result={child,out:'',err:'',exited:false};
 result.done=new Promise(resolve=>child.on('exit',code=>{result.exited=true;resolve(code);}));
 child.stdout.on('data',chunk=>result.out+=chunk);child.stderr.on('data',chunk=>result.err+=chunk);sessions.push(result);return result;
}
async function until(test,label){const end=Date.now()+10000;while(!test()){assert.ok(Date.now()<end,label);await new Promise(resolve=>setTimeout(resolve,10));}}
const close=(customer,k,product='denim-wide-01')=>`select public.ambassadors_local_portal_order_close('northline',${q(customer)},${q(product)},${q(k)});`;
function consent(customer){const value=JSON.parse(sql(`select public.ambassadors_consent('northline',${q(customer)},jsonb_build_object('customerId',${q(customer)},'productId','denim-wide-01','maxPriceCents',15000,'idempotencyKey',${q(key())}));`));return value.authorizationToken;}
const purchase=(customer,k,token,retry=false)=>`select public.ambassadors_order('northline',${q(customer)},${q(JSON.stringify({customerId:customer,productId:'denim-wide-01',qty:1,authorizationToken:token,idempotencyKey:k}))}::jsonb,${retry});`;
const jsonLine=s=>JSON.parse(s.split('\n').find(line=>line.startsWith('{')));
async function race(originalFirst,rollback=false){
 const k=key(),token=consent('maya'),label=`close-race-${randomUUID()}`;
 const a=session(label+'-first');a.child.stdin.write(`begin;set local statement_timeout='10s';${originalFirst?purchase('maya',k,token):close('maya',k)}select 'HELD';\n`);
 await until(()=>a.out.includes('HELD')||a.exited,'First transaction barrier');assert.ok(!a.exited&&a.out.includes('HELD'));
 const b=session(label);b.child.stdin.end(`begin;set local statement_timeout='10s';${originalFirst?close('maya',k):purchase('maya',k,token)}commit;\n`);
 await until(()=>sql(`select exists(select 1 from pg_stat_activity where application_name=${q(label)} and wait_event_type='Lock');`)==='t'||b.exited,'Competing lock wait');assert.ok(!b.exited);
 a.child.stdin.end(rollback?'rollback;\n':'commit;\n');assert.equal(await a.done,0);
 const code=await b.done;
 if(originalFirst){assert.equal(code,0);const result=jsonLine(b.out);if(rollback)assert.ok(result.closure);else{assert.equal(result.current.orderId,jsonLine(a.out).orderId);assert.equal(result.closure,null);}}
 else{assert.notEqual(code,0);assert.match(b.err,/REQUEST_ABANDONED/);}
 return k;
}
let created=false;
try{
 assert.equal(sql(`select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;`,'postgres'),'t');
 assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`,'postgres'),'f','Disposable target must not exist.');
 sql(`create database ${database};`,'postgres');created=true;
 const fixture='create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));';
 sql(fixture+readdirSync('supabase/migrations').filter(n=>n.endsWith('.sql')).sort().map(n=>readFileSync('supabase/migrations/'+n,'utf8')).join('\n'));
 sql(readFileSync('scripts/seed.sql','utf8'));
 // Follow the real bootstrap's ordered SQL installers, adapting only the explicit isolated DB guard.
 const boot=readFileSync('scripts/start-local-demo.mjs','utf8');
 const installers=[...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(m=>m[1]||'checkout-bundle');
 assert.equal(installers.filter(name=>name==='checkout-bundle').length,1);
 assert.ok(!installers.includes('local-portal-order-outcomes.sql')&&!installers.includes('local-shipment-recovery.sql'));
 for(const name of installers)sql((name==='checkout-bundle'?composeLocalCheckoutInstall(process.cwd()):readFileSync('scripts/'+name,'utf8')).replaceAll("'ambassadors_demo_20261028'",q(database)));
 sql("update public.inventory set qty=100 where product_id='denim-wide-01';update public.customers set budget_cents=20000,consented=true where id in ('maya','jordan');");
 sql(readFileSync('tests/server/fixtures/portal-order-close-regression.sql','utf8'));
 await race(true);await race(false);await race(true,true);
 const cc=key(),ccLabel=`close-close-${randomUUID()}`;
 const ca=session(ccLabel+'-a');ca.child.stdin.write(`begin;select pg_advisory_xact_lock(hashtextextended('northline:order_attempt:'||${q(cc)},0));select 'CLOSE_HELD';\n`);await until(()=>ca.out.includes('CLOSE_HELD')||ca.exited,'Close barrier');
 const cb=session(ccLabel);cb.child.stdin.end(`begin;select jsonb_build_object('statementStartedAt',statement_timestamp(),'result',public.ambassadors_local_portal_order_close('northline','maya','denim-wide-01',${q(cc)}));commit;\n`);
 await until(()=>sql(`select exists(select 1 from pg_stat_activity where application_name=${q(ccLabel)} and wait_event_type='Lock');`)==='t'||cb.exited,'Close replay wait');assert.ok(!cb.exited);
 ca.child.stdin.end(close('maya',cc)+'commit;\n');assert.equal(await ca.done,0);assert.equal(await cb.done,0);const caResult=jsonLine(ca.out),cbEnvelope=jsonLine(cb.out),cbResult=cbEnvelope.result;
 assert.deepEqual(cbResult.closure,caResult.closure);
 assert.equal(sql(`select ${q(caResult.closure.closedAt)}::timestamptz>${q(cbEnvelope.statementStartedAt)}::timestamptz and ${q(cbResult.checkedAt)}::timestamptz>=${q(cbResult.closure.closedAt)}::timestamptz;`),'t','Closure must postdate waiting statement start, while checkedAt follows closure.');

 const collision=key();const closed=JSON.parse(sql(close('maya',collision)));const token=consent('jordan');const completed=JSON.parse(sql(purchase('jordan',collision,token)));
 assert.ok(completed.receipt);const recovered=JSON.parse(sql(`select public.ambassadors_local_portal_order_outcome('northline','maya','denim-wide-01',${q(collision)});`));assert.deepEqual(recovered.closure,closed.closure);assert.equal(recovered.current,null);
 assert.deepEqual(JSON.parse(sql(close('maya',collision))).closure,closed.closure);
 const rrOld=key(),rrToken=consent('maya'),rrSession=session('close-old-rr-'+randomUUID());
 rrSession.child.stdin.write("begin isolation level repeatable read;select count(*) from public.orders;select 'OLD_SNAPSHOT';\n");
 await until(()=>rrSession.out.includes('OLD_SNAPSHOT')||rrSession.exited,'Old RR snapshot barrier');assert.ok(!rrSession.exited);
 sql(close('maya',rrOld));rrSession.child.stdin.end(purchase('maya',rrOld,rrToken)+'commit;\n');
 assert.notEqual(await rrSession.done,0);assert.match(rrSession.err,/READ_COMMITTED_REQUIRED/);
 assert.equal(sql(`select count(*) from public.orders where org_id='northline' and idempotency_key=${q(rrOld)};`),'0');
 const rr=key();assert.throws(()=>sql(`begin isolation level repeatable read;${close('maya',rr)}commit;`),/./);
 assert.throws(()=>sql(`begin isolation level repeatable read;${purchase('maya',key(),consent('maya'))}commit;`),/./);
 const replayKey=key(),replayToken=consent('maya');const before=JSON.parse(sql(purchase('maya',replayKey,replayToken)));
 assert.deepEqual(jsonLine(sql(`begin isolation level repeatable read;${purchase('maya',replayKey,replayToken)}commit;`)),before);
 // A valid approved goodwill consent is fenced before its offer or consent can change.
 const recoveryCase=JSON.parse(sql(`select public.ambassadors_local_recovery_case_report('northline','operator_demo',${q(before.orderId)}::uuid,'Disposable test shipment delay',${q(key())});`));
 const proposed=JSON.parse(sql(`select public.ambassadors_local_recovery_offer_propose('northline','operator_demo',${q(recoveryCase.id)}::uuid,'shirt-navy-01',${recoveryCase.version},${q(key())});`));
 const approved=JSON.parse(sql(`select public.ambassadors_local_recovery_offer_decide('northline','manager_demo',${q(proposed.offer.id)}::uuid,'approve',${proposed.offer.version},'Disposable test approval',${q(key())});`));
 const recoveryConsent=JSON.parse(sql(`select public.ambassadors_local_recovery_offer_consent('northline','maya',${q(approved.offer.id)}::uuid,${approved.offer.version},${q(key())});`));
 const recoveryKey=key();sql(close('maya',recoveryKey,'shirt-navy-01'));
 const recoveryPayload={customerId:'maya',productId:'shirt-navy-01',qty:1,authorizationToken:recoveryConsent.authorizationToken,idempotencyKey:recoveryKey};
 assert.throws(()=>sql(`select public.ambassadors_order('northline','maya',${q(JSON.stringify(recoveryPayload))}::jsonb,false);`),/CONFLICT/);
 assert.equal(sql(`select status from ambassadors_local_recovery.offers where id=${q(approved.offer.id)}::uuid;`),'approved');
 assert.equal(sql(`select used_run_id is null from public.demo_consents where token_hash=encode(public.digest(${q(recoveryConsent.authorizationToken)},'sha256'),'hex');`),'t');
 // Reinstall the actual owners; the fence and immutable closure must survive.
 sql(composeLocalCheckoutInstall(process.cwd()).replaceAll("'ambassadors_demo_20261028'",q(database)));
 assert.deepEqual(JSON.parse(sql(close('maya',collision))).closure,closed.closure);
 assert.throws(()=>sql(purchase('maya',collision,consent('maya'))),/./);
 console.log(JSON.stringify({verified:true,disposableDatabase:database,races:5,closeCloseTimestamp:true,closeCloseOldTimestampReproduced:true,oldRepeatableReadSnapshot:true,foreignCollision:true,repeatableReadRejected:true,reinstall:true,atomicCheckoutBundle:true,validRecoveryConsentFenced:true,providers:0}));
}finally{
 for(const item of sessions)if(!item.exited){item.child.kill('SIGKILL');await item.done;}
 if(created)sql(`drop database ${database} with(force);`,'postgres');
}
