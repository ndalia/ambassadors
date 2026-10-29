// Real feedback/preference writers in both orders; every mutation rolls back.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
const args = process.argv.slice(2);
assert.equal(args.length, 5, 'Use --customer-id ID --product-id ID --confirm-rollback-check.');
assert.equal(args[0], '--customer-id');assert.equal(args[2], '--product-id');assert.equal(args[4], '--confirm-rollback-check');
const customerId = args[1], productId = args[3];
for (const id of [customerId, productId]) assert.match(id ?? '', /^[A-Za-z0-9_-]{1,120}$/);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^PG/.test(key)) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: userInfo().username, PGCONNECT_TIMEOUT: '3' });
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const sql = input => {
  try { return execFileSync('psql', psqlArgs, { input: `set statement_timeout='5s';\n${input}`, env, encoding: 'utf8', timeout: 7000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Local feedback lock verification failed; private values are not printed.'); }
};
assert.equal(sql("select current_database()='ambassadors_demo_20261028' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;"), 't');
const snapshot = () => JSON.parse(sql(`select jsonb_build_object('consented',c.consented,
  'customerHash',encode(public.digest(to_jsonb(c)::text,'sha256'),'hex'),
  'profileHash',(select encode(public.digest(to_jsonb(p)::text,'sha256'),'hex') from ambassadors_local_context.profiles p where p.customer_id=c.id),
  'brainRevision',(select brain_revision from public.customer_agents a where a.customer_id=c.id and a.org_id=c.org_id),
  'taskHash',(select encode(public.digest(coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb)::text,'sha256'),'hex') from public.agent_tasks t where t.customer_id=c.id and t.org_id=c.org_id),
  'feedback',public.ambassadors_local_recommendation_feedback_get('northline','operator_demo',c.id),
  'commands',(select count(*) from ambassadors_local_feedback.commands x where x.customer_id=c.id),
  'events',(select count(*) from public.agent_events e where e.redacted_data->>'customerId'=c.id))
  from public.customers c where c.org_id='northline' and c.id=${quote(customerId)};`) || 'null');
const before = snapshot();assert.equal(before?.consented,true);
assert.equal(sql(`select exists(select 1 from public.products where org_id='northline' and id=${quote(productId)});`),'t');
const vote = before.feedback.feedback.find(item=>item.productId===productId)?.value==='more_like_this'?'not_for_me':'more_like_this';
const sessions = [];
function session() {
  const child=spawn('psql',psqlArgs,{env,stdio:['pipe','pipe','pipe']});const item={child,output:'',exited:false};
  item.done=new Promise(resolve=>{child.once('error',()=>{item.exited=true;resolve(-1);});child.once('exit',code=>{item.exited=true;resolve(code);});});
  child.stdout.on('data',chunk=>{item.output+=chunk;});child.stderr.resume();sessions.push(item);return item;
}
async function until(test,message){const deadline=Date.now()+7000;while(!test()){if(Date.now()>deadline)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,15));}}
const begin="begin;set local statement_timeout='12s';set local lock_timeout='10s';set local idle_in_transaction_session_timeout='15s';select 'PID:'||pg_backend_pid();\n";
const pid=item=>Number(item.output.match(/PID:(\d+)/)?.[1]);
const feedback=()=>`do $$ declare result jsonb;begin result:=public.ambassadors_local_recommendation_feedback_set('northline',${quote(customerId)},${quote(productId)},${quote(vote)},${before.feedback.revision},${quote('feedback-lock-'+randomUUID())});if (result->>'revision')::integer<>${before.feedback.revision+1} then raise exception 'Feedback revision did not advance once';end if;end $$;\n`;
const optout=()=>`do $$ begin perform public.ambassadors_local_context_preference('northline',${quote(customerId)},'none',${quote('preference-lock-'+randomUUID())});end $$;\n`;
try {
  for(const firstKind of ['feedback','preference']){
    const first=session();first.child.stdin.write(begin+(firstKind==='feedback'?feedback():optout())+"select 'FIRST_HELD';\n");
    await until(()=>first.output.includes('FIRST_HELD')||first.exited,'First mutation did not reach its barrier.');assert.ok(first.output.includes('FIRST_HELD')&&!first.exited);
    const second=session();second.child.stdin.end(begin+(firstKind==='feedback'?optout():feedback())+'rollback;\n');
    await until(()=>Number.isInteger(pid(second))||second.exited,'Second mutation did not start.');
    await until(()=>{if(second.exited)throw new Error('Second mutation completed without the customer lock.');return sql(`select coalesce((select wait_event_type='Lock' and ${pid(first)}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid(second)}),false);`)==='t';},'Writers did not serialize on the customer.');
    first.child.stdin.end('rollback;\n');assert.equal(await first.done,0);assert.equal(await second.done,0);assert.deepEqual(snapshot(),before,'Rollback must preserve votes, profile, brain and task state.');
  }
} finally {for(const item of sessions)if(!item.exited){item.child.kill('SIGKILL');await item.done;}}
console.log(JSON.stringify({verified:true,actualSessionsPerRound:2,blockingOrdersChecked:['feedback/preference','preference/feedback'],transactionsRolledBack:4,providerCalls:0,committedRaceClaimed:false}));
