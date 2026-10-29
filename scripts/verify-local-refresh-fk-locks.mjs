// PostgreSQL lock-semantics proof in a nonce-owned schema; no application rows or providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
assert.deepEqual(process.argv.slice(2),['--confirm-isolated-fixture']);
const env={...process.env};for(const key of Object.keys(env))if(/^PG/.test(key))delete env[key];
Object.assign(env,{PGHOST:'127.0.0.1',PGPORT:'54329',PGDATABASE:'ambassadors_demo_20261028',PGUSER:userInfo().username,PGCONNECT_TIMEOUT:'3'});
const args=['-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate'];
const sql=input=>{try{return execFileSync('psql',args,{input:`set statement_timeout='5s';\n${input}`,env,encoding:'utf8',timeout:7000,stdio:['pipe','pipe','pipe']}).trim();}catch{throw new Error('Isolated PostgreSQL lock verification query failed.');}};
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"),'t');
const schema='ambassadors_lock_'+randomUUID().replaceAll('-','');
const sessions=[];let created=false;
function session(){const child=spawn('psql',args,{env,stdio:['pipe','pipe','pipe']});const item={child,output:'',error:'',exited:false};
 item.done=new Promise(resolve=>{child.once('error',()=>{item.exited=true;resolve(-1);});child.once('exit',code=>{item.exited=true;resolve(code);});});
 child.stdout.on('data',chunk=>{item.output+=chunk;});child.stderr.on('data',chunk=>{item.error+=chunk;});sessions.push(item);return item;}
async function until(test,message){const deadline=Date.now()+7000;while(!test()){if(Date.now()>deadline)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,15));}}
const begin="begin;set local statement_timeout='12s';set local lock_timeout='10s';set local idle_in_transaction_session_timeout='15s';select 'PID:'||pg_backend_pid();\n";
const pid=item=>Number(item.output.match(/PID:(\d+)/)?.[1]);
const blockedBy=(waiter,holder)=>sql(`select coalesce((select ${pid(holder)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(waiter)}),false);`)==='t';
try{
 sql(`create schema ${schema};revoke all on schema ${schema} from public;`);created=true;
 sql(`create table ${schema}.customers(id integer primary key);create table ${schema}.refreshes(id integer primary key,customer_id integer references ${schema}.customers(id));create table ${schema}.callbacks(id integer primary key,refresh_id integer references ${schema}.refreshes(id));insert into ${schema}.customers values(1);insert into ${schema}.refreshes values(1,1);`);
 for(const mode of ['UPDATE','NO KEY UPDATE']){
  const callback=session();callback.child.stdin.write(begin+`select id from ${schema}.customers where id=1 for update;select 'CUSTOMER_HELD';\n`);
  await until(()=>callback.output.includes('CUSTOMER_HELD')||callback.exited,'Callback did not acquire its customer lock.');assert.ok(!callback.exited);
  const worker=session();worker.child.stdin.end(begin+`select id from ${schema}.refreshes where id=1 for ${mode};select 'REFRESH_HELD';select id from ${schema}.customers where id=1 for update;rollback;\n`);
  await until(()=>worker.output.includes('REFRESH_HELD')||worker.exited,'Worker did not acquire its request lock.');assert.ok(!worker.exited);
  await until(()=>blockedBy(worker,callback),'Worker was not waiting for the callback customer.');
  callback.child.stdin.write(`insert into ${schema}.callbacks values(1,1);select 'FK_INSERTED';\n`);
  if(mode==='UPDATE'){
   await until(()=>callback.exited||worker.exited||(blockedBy(callback,worker)&&blockedBy(worker,callback)),'Old lock mode did not reproduce the FK lock cycle.');
   if(callback.exited||worker.exited)assert.ok((callback.error+worker.error).includes('40P01'),'Only PostgreSQL deadlock detection may break the old cycle.');
   if(!worker.exited){assert.equal(sql(`select pg_cancel_backend(${pid(worker)});`),'t');await worker.done;}
   if(!callback.exited)callback.child.stdin.end('rollback;\n');await callback.done;
  }else{
   await until(()=>callback.output.includes('FK_INSERTED')||callback.exited,'Compatible lock mode blocked the foreign key insert.');
   assert.ok(callback.output.includes('FK_INSERTED')&&!callback.exited);assert.ok(blockedBy(worker,callback));
   callback.child.stdin.end('rollback;\n');assert.equal(await callback.done,0);assert.equal(await worker.done,0);
  }
  assert.equal(sql(`select count(*) from ${schema}.callbacks;`),'0','Both callback insertions must roll back.');
 }
}finally{
 for(const item of sessions)if(!item.exited){item.child.kill('SIGKILL');await item.done;}
 if(created)sql(`drop schema ${schema} cascade;`);
}
assert.equal(sql(`select count(*) from pg_namespace where nspname='${schema}';`),'0');
console.log(JSON.stringify({verified:true,scope:'postgresql_lock_semantics',actualSessionsPerRound:2,oldUpdateLockCycleReproduced:true,noKeyUpdateAllowsCallbackForeignKey:true,applicationRowsTouched:0,providerCalls:0,fixtureSchemaRemoved:true}));
