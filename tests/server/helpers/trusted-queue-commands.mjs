// Test harness only. No production imports or executable SQL at module load.
export const TARGET='postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test';
export const DB_NAME='ambassadors_a2a_worker_queue_test';
const lit=v=>`'${String(v).replaceAll("'","''")}'`;
const json=v=>`${lit(JSON.stringify(v))}::jsonb`;
const num=v=>{if(!Number.isSafeInteger(v))throw new Error('INVALID_COMMAND');return String(v);};
const list=v=>v.length?v.map(lit).join(','):'null';
const own="'northline','maya','personal_agent_demo'";
const proposal={proposals:[{productId:'tee-black-01',priceCents:3200,rationale:'Matches the current profile.'}],requiresCustomerApproval:true,simulated:true};
const params=w=>`${lit(w.jobId)}::uuid,${num(w.revision)},${num(w.claim.version)},${num(w.claim.leaseFence)},${lit(w.claim.leaseToken)}`;
export function command(op,a={}) {
 const w=a.work; const f=a.fixture;
 switch(op) {
 case 'identity':return "select json_build_object('database',current_database(),'host',host(inet_server_addr()),'port',inet_server_port(),'user',session_user,'pid',pg_backend_pid());";
 case 'configure':return "set statement_timeout='50s';set lock_timeout='45s';";
 case 'begin':return 'begin;set local role service_role;';
 case 'commit':return 'commit;';case 'rollback':return 'rollback;set role neha;';
 case 'clock':return 'select floor(extract(epoch from clock_timestamp())*1000)::bigint;';
 case 'clock_reached':return `select (clock_timestamp()>=${typeof a.at==='string'?lit(a.at)+'::timestamptz':`to_timestamp(${num(a.at)}/1000.0)`})::text;`;
 case 'grant_expiry':return `select jsonb_build_object('at',expires_at,'ms',floor(extract(epoch from expires_at)*1000)) from public.agent_delegations where id=${lit(a.grant)};`;
 case 'lock_state':return `select jsonb_build_object('holderPid',${num(a.holder)},'holderPresent',exists(select 1 from pg_stat_activity where pid=${num(a.holder)} and datname=${lit(DB_NAME)} and application_name=${lit(a.holderLabel)} and usename='neha'),
  'waiterPid',pid,'waitType',wait_event_type,'waitEvent',wait_event,'blockers',pg_blocking_pids(pid)) from pg_stat_activity where pid=${num(a.waiter)} and datname=${lit(DB_NAME)} and application_name=${lit(a.waiterLabel)} and usename='neha';`;
 case 'session_gone':return `select (not exists(select 1 from pg_stat_activity where pid=${num(a.pid)} and datname=${lit(DB_NAME)} and application_name=${lit(a.label)}))::text;`;
 case 'session_count':return `select count(*) from pg_stat_activity where datname=${lit(DB_NAME)} and application_name like 'queue-harness-%' and pid<>pg_backend_pid();`;
 case 'terminate_backend':return `select coalesce((select pg_terminate_backend(pid) from pg_stat_activity where pid=${num(a.pid)} and datname=${lit(DB_NAME)} and application_name=${lit(a.label)} and usename='neha'),false)::text;`;
 case 'cancel_backend':return `select coalesce((select pg_cancel_backend(pid) from pg_stat_activity where pid=${num(a.pid)} and datname=${lit(DB_NAME)} and application_name=${lit(a.label)} and usename='neha'),false)::text;`;
 case 'audit':return "select coalesce(jsonb_agg(jsonb_build_object('id',id,'hash',md5(row_to_json(e)::text)) order by id),'[]'::jsonb) from public.agent_events e;";
 case 'preflight':return `select jsonb_build_object('users',(select count(*) from auth.users),'sessions',(select count(*) from auth.sessions),
  'bindings',(select count(*) from public.auth_bindings),'grants',(select count(*) from public.agent_delegations),
  'agents',(select count(*) from public.customer_agents),'tasks',(select count(*) from public.a2a_task_snapshots),'journal',(select count(*) from public.a2a_task_messages),
  'queue',(select count(*) from ambassadors_worker_private.jobs),'orders',(select count(*) from public.orders),'receipts',(select count(*) from public.action_receipts),
  'messages',(select count(*) from public.agent_messages),'mutations',(select count(*) from public.mutation_receipts),
  'customers',(select count(*) from public.customers where org_id='northline'),'products',(select count(*) from public.products where org_id='northline'),
  'inventory',(select count(*) from public.inventory where org_id='northline'),'stock',(select md5(string_agg(id||':'||qty,',' order by id)) from public.inventory),
  'negative',(select count(*) from public.inventory where qty<0),'consented',(select consented from public.customers where id='maya' and org_id='northline'));`;
 case 'acl':return `select jsonb_build_object('schema',not has_schema_privilege('anon','ambassadors_worker_private','USAGE') and not has_schema_privilege('authenticated','ambassadors_worker_private','USAGE'),
  'count',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('ambassadors_worker_enroll','ambassadors_worker_take_due','ambassadors_worker_inspect','ambassadors_worker_reconcile','ambassadors_worker_defer','ambassadors_worker_stop','ambassadors_worker_renew','ambassadors_worker_advance')),
  'safe',not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_worker_private' or (n.nspname='public' and p.proname like 'ambassadors_worker_%')) and
   (p.prosecdef or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or not has_function_privilege('service_role',p.oid,'EXECUTE'))));`;
 case 'setup':return `begin;insert into auth.users(id) values(${lit(f.users[0])}),(${lit(f.users[1])});
  insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values(${lit(f.users[0])},'northline','maya','customer','maya'),(${lit(f.users[1])},'northline','jordan','customer','jordan');
  insert into public.customer_agents(id,org_id,customer_id) values(${lit(f.agents[0])},'northline','maya'),(${lit(f.agents[1])},'northline','jordan');
  insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at) values
  ${f.grants.map((g,i)=>`(${lit(g)},'northline',${lit(i===2?'jordan':'maya')},${lit(f.users[i===2?1:0])},${lit(f.hashes[i])},clock_timestamp()+make_interval(secs=>${num(i===0?f.ttl:900)}))`).join(',')};commit;`;
 case 'original':return `select public.${a.legacy?'ambassadors_a2a_checkpoint_claim':'ambassadors_a2a_claim_with_delegation'}(${a.customer==='jordan'?"'northline','jordan','personal_agent_demo'":own},${a.legacy?'':lit(f.grants[a.customer==='jordan'?2:0])+','}${lit(a.hash)},${lit(a.mode??'sync')},${json(a.customer==='jordan'?{intent:'recommend_and_prepare_cart',budgetCents:1000,preferredStyles:[]}:{intent:'recommend_and_prepare_cart',budgetCents:15000,preferredStyles:['minimal']})},null,null,null,10);`;
 case 'agent':return `select id from public.customer_agents where org_id='northline' and customer_id=${lit(a.customer??'maya')};`;
 case 'enroll':return `select public.ambassadors_worker_enroll(${lit(a.agent)}::uuid,${lit(a.hash)},to_timestamp(${num(a.due)}/1000.0),to_timestamp(${num(a.deadline)}/1000.0));`;
 case 'take':return `select public.ambassadors_worker_take_due(${lit(a.customer??'maya')},${num(a.limit??1)});`;
 case 'inspect':return `select public.ambassadors_worker_inspect(${params(w)});`;
 case 'renew':return `select public.ambassadors_worker_renew(${params(w)});`;
 case 'advance':return `select public.ambassadors_worker_advance(${params(w)},${lit(a.step)},${a.step==='proposals_ready'?json(proposal):'null'});`;
 case 'reconcile':return `select public.ambassadors_worker_reconcile(${params(w)},${lit(a.step)});`;
 case 'defer':return `select public.ambassadors_worker_defer(${params(w)},to_timestamp(${num(a.at)}/1000.0));`;
 case 'stop':return `select public.ambassadors_worker_stop(${params(w)},${lit(a.code)});`;
 case 'cancel_task':return `select public.ambassadors_a2a_cancel_with_delegation(${own},${lit(f.grants[0])},${lit(a.task)});`;
 case 'canonical_advance':return `select public.ambassadors_a2a_advance_with_delegation(${own},${lit(f.grants[0])},${lit(a.hash)},${lit(a.claim.task.id)},${num(a.claim.version)},${lit(a.claim.leaseToken)},${num(a.claim.leaseFence)},${lit(a.step)},${a.step==='proposals_ready'?json(proposal):'null'});`;
 case 'revoke':return `select public.ambassadors_revoke_agent_delegation('northline','maya',${lit(f.grants[0])},${lit(a.key)});`;
 case 'consent':return `update public.customers c set consented=${a.value?'true':'false'} where c.org_id='northline' and c.id='maya' and exists(select 1 from public.auth_bindings b where b.auth_user_id=${lit(f.users[0])} and b.org_id=c.org_id and b.customer_id=c.id and b.role='customer');`;
 case 'disable':return `update public.auth_bindings set enabled=false where auth_user_id=${lit(f.users[0])};`;
 case 'lock_task':return `select 1 from public.a2a_task_snapshots where org_id='northline' and task_id=${lit(a.task)} for update;`;
 case 'lock_message':return `select 1 from public.a2a_task_messages where org_id='northline' and customer_agent_id=${lit(a.agent)} and message_id_hash=${lit(a.hash)} for update;`;
 case 'lock_queue':return `select 1 from ambassadors_worker_private.jobs where id=${lit(a.job)} for update;`;
 case 'immutable':{
  const expressions={deadline_at:"deadline_at+interval '1 second'",enrolled_due_at:"enrolled_due_at-interval '1 second'",max_attempts:'2',lease_seconds:'10',delegation_id:lit(f.grants[1]),task_id:lit('synthetic-other-task')};
  if(!Object.hasOwn(expressions,a.field))throw new Error('INVALID_COMMAND');
  return `update ambassadors_worker_private.jobs set ${a.field}=${expressions[a.field]} where id=${lit(a.job)};`;
 }
 case 'capture':return `select jsonb_build_object('task',(select jsonb_build_object('state',t.status_state,'version',t.version,'step',t.checkpoint_step,'fence',t.lease_fence,'token',t.lease_token_hash,'expiry',floor(extract(epoch from t.lease_expires_at)*1000),'expiryAt',t.lease_expires_at,'snapshot',md5(t.snapshot::text),'inputNull',t.job_input is null,'artifacts',jsonb_array_length(t.snapshot->'artifacts')) from public.a2a_task_snapshots t where t.org_id='northline' and t.task_id=${lit(a.task)}),
  'journal',(select jsonb_build_object('grant',m.delegation_id,'fingerprint',m.request_fingerprint,'complete',m.message_complete,'version',m.last_task_version) from public.a2a_task_messages m where m.org_id='northline' and m.task_id=${lit(a.task)}),
  'queue',(select jsonb_build_object('id',q.id,'revision',q.revision,'state',q.state,'attempt',q.attempt,'due',floor(extract(epoch from q.due_at)*1000),'originalDue',floor(extract(epoch from q.enrolled_due_at)*1000),'deadline',floor(extract(epoch from q.deadline_at)*1000),'max',q.max_attempts,'code',q.last_error,'version',q.claimed_version,'fence',q.claimed_fence) from ambassadors_worker_private.jobs q where q.task_id=${lit(a.task)}),
  'events',(select count(*) from public.agent_events where redacted_data->>'taskId'=${lit(a.task)}),'exchanges',(select count(*) from public.agent_messages where request_redacted->>'taskId'=${lit(a.task)}));`;
 case 'trace':{
  const newer=a.before.length?`id not in (${list(a.before)})`:'true';
  return `with owned_tasks as (select distinct t.task_id,t.status_state from public.a2a_task_snapshots t join public.a2a_task_messages m
    on m.org_id=t.org_id and m.customer_agent_id=t.customer_agent_id and m.task_id=t.task_id
    where m.org_id='northline' and m.message_id_hash in (${list(f.messages)}) and m.customer_agent_id in (${list(f.agents)})),
   revoked as (select id::text from public.agent_delegations where id in (${list(f.grants)}) and issuer_auth_user_id in (${list(f.users)}) and revoked_at is not null),
   expected as (select 'northline'::text org,'a2a_requested'::text kind,task_id locator from owned_tasks where status_state=3
    union all select 'northline','a2a_completed',task_id from owned_tasks where status_state=3
    union all select 'northline','agent_delegation_revoked',id from revoked),
   actual as (select org_id org,event_type kind,coalesce(redacted_data->>'taskId',redacted_data->>'delegationId') locator from public.agent_events where ${newer}),
   expected_counts as (select org,kind,locator,count(*) n from expected group by org,kind,locator),
   actual_counts as (select org,kind,locator,count(*) n from actual group by org,kind,locator)
   select jsonb_build_object('valid',not exists((select * from expected_counts except select * from actual_counts) union all (select * from actual_counts except select * from expected_counts)),
    'events',(select count(*) from actual),'exchanges',(select count(*) from public.agent_messages where org_id='northline' and request_redacted->>'taskId' in (select task_id from owned_tasks)),
    'expectedExchanges',(select count(*) from owned_tasks where status_state=3),
    'receipts',(select count(*) from public.mutation_receipts where org_id='northline'),
    'expectedReceipts',(select count(*) from owned_tasks where status_state=3)+(select count(*) from revoked));`;
 }
 case 'cleanup':{
  const taskQuery=`select task_id from public.a2a_task_messages where org_id='northline' and message_id_hash in (${list(f.messages)}) and customer_agent_id in (${list(f.agents)})`;
  return `begin;update public.customers set consented=true where id='maya' and org_id='northline' and exists(select 1 from auth.users where id=${lit(f.users[0])});
   delete from public.agent_messages where org_id='northline' and request_redacted->>'taskId' in (${taskQuery});
   delete from public.mutation_receipts where org_id='northline' and ((action='a2a_exchange' and idempotency_key in (${taskQuery})) or (action='agent_delegation_revoke' and idempotency_key in (${list(f.keys)})));
   delete from public.a2a_task_snapshots where org_id='northline' and task_id in (${taskQuery});
   delete from public.agent_delegations where id in (${list(f.grants)}) and issuer_auth_user_id in (${list(f.users)});
   delete from auth.users where id in (${list(f.users)});
   delete from public.customer_agents a where id in (${list(f.agents)}) and not exists(select 1 from public.a2a_task_snapshots t where t.customer_agent_id=a.id);commit;`;
 }
 default:throw new Error('INVALID_COMMAND');
 }
}
export const SERVICE_OPS=new Set(['original','enroll','take','inspect','renew','advance','reconcile','defer','stop','cancel_task','canonical_advance','revoke','consent','disable','lock_task','lock_message','lock_queue','immutable']);
