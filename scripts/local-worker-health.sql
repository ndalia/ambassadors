-- C19 observations only: no queue claims or business writes.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Worker health requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_worker_health;
revoke all on schema ambassadors_local_worker_health from public,anon,authenticated;
grant usage on schema ambassadors_local_worker_health to service_role;
create table if not exists ambassadors_local_worker_health.processes(
 id uuid primary key,sequence bigint not null default 0,stopped boolean not null default false,last_seen_at timestamptz,
 dispatch_sequence bigint not null default 0,dispatch jsonb,dispatch_observed_at timestamptz
);
alter table ambassadors_local_worker_health.processes enable row level security;
revoke all on all tables in schema ambassadors_local_worker_health from public,anon,authenticated;
grant select,insert,update on all tables in schema ambassadors_local_worker_health to service_role;
create or replace function public.ambassadors_local_worker_heartbeat(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_worker_health.processes%rowtype;v_payload jsonb;v_prior jsonb;v_now timestamptz;begin
 if p_process is null or p_sequence is null or p_sequence not between 1 and 9007199254740991 or p_stopped is null or p_dispatch_sequence is null or p_dispatch_sequence not between 0 and 9007199254740991
  or (p_dispatch_sequence=0)<>(p_dispatch is null) then raise exception 'INVALID_INPUT';end if;
 if p_dispatch is not null and (jsonb_typeof(p_dispatch)<>'object' or (select count(*) from jsonb_object_keys(p_dispatch))<>3
  or not p_dispatch ?& array['queue','outcome','errorCode']
  or coalesce(p_dispatch->>'queue','') not in ('purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience','purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation')
  or coalesce(p_dispatch->>'outcome','') not in ('idle','processed','error')
  or (p_dispatch->>'outcome'='error' and coalesce(p_dispatch->>'errorCode','') not in ('HTTP_ERROR','TIMEOUT','INVALID_RESPONSE','TRANSPORT_ERROR'))
  or (p_dispatch->>'outcome'<>'error' and p_dispatch->'errorCode'<>'null'::jsonb)) then raise exception 'INVALID_INPUT';end if;
 v_payload:=jsonb_build_object('stopped',p_stopped,'dispatchSequence',p_dispatch_sequence,'lastDispatch',p_dispatch);
 insert into ambassadors_local_worker_health.processes(id) values(p_process) on conflict do nothing;
 select * into r from ambassadors_local_worker_health.processes where id=p_process for update;
 v_prior:=jsonb_build_object('stopped',r.stopped,'dispatchSequence',r.dispatch_sequence,'lastDispatch',r.dispatch);
 if p_sequence=r.sequence then
  if v_prior<>v_payload then raise exception 'CONFLICT';end if;
  return jsonb_build_object('recorded',true);
 end if;
 if p_sequence<=r.sequence or r.stopped or p_dispatch_sequence<r.dispatch_sequence
  or (p_dispatch_sequence=r.dispatch_sequence and p_dispatch is distinct from r.dispatch) then raise exception 'CONFLICT';end if;
 v_now:=clock_timestamp();
 update ambassadors_local_worker_health.processes set sequence=p_sequence,stopped=p_stopped,last_seen_at=v_now,
  dispatch_sequence=p_dispatch_sequence,dispatch=p_dispatch,
  dispatch_observed_at=case when p_dispatch_sequence>r.dispatch_sequence then v_now else r.dispatch_observed_at end where id=p_process;
 return jsonb_build_object('recorded',true);
end $$;
create or replace function public.ambassadors_local_worker_health()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 with moment as(select statement_timestamp() as ts),raw as(
 select 'purchase_workflow' as id,state,lease_until,created_at from ambassadors_local_workflow_jobs.jobs where org_id='northline'
 union all select 'customer_reply',status,lease_until,created_at from ambassadors_local_replies.responses where org_id='northline'
 union all select 'recommendation_refresh',state,lease_until,created_at from ambassadors_local_telegram_feedback.refreshes where org_id='northline'
 union all select 'merchant_order',state,lease_until,created_at from ambassadors_local_merchant.notifications where org_id='northline'
 union all select 'manual_experience',state,lease_until,created_at from ambassadors_local_customer_experiences.commands where org_id='northline'
 ),ids as(select unnest(array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']) as id),queues as(
 select ids.id,count(*) filter(where r.state='queued') as queued,count(*) filter(where r.state='running') as running,
 count(*) filter(where r.state='running' and (r.lease_until is null or r.lease_until<=m.ts)) as expired,
 count(*) filter(where r.state='needs_attention') as attention,min(r.created_at) filter(where r.state='queued') as oldest
 from ids cross join moment m left join raw r on r.id=ids.id group by ids.id
 ) select jsonb_build_object('asOf',m.ts,'databaseEnabled',coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false),
 'lastSeenAt',(select max(last_seen_at) from ambassadors_local_worker_health.processes),
 'activeProcesses',(select count(*) from ambassadors_local_worker_health.processes where not stopped and last_seen_at>m.ts-interval '45 seconds'),
 'lastDispatch',(select case when dispatch is null then null else dispatch||jsonb_build_object('observedAt',dispatch_observed_at) end
 from ambassadors_local_worker_health.processes where last_seen_at is not null order by last_seen_at desc,id limit 1),
 'queues',(select jsonb_agg(jsonb_build_object('id',id,'queued',queued,'running',running,'expiredLeases',expired,'needsAttention',attention,'oldestQueuedAt',oldest) order by id) from queues)) from moment m;
$$;
revoke all on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health() from public,anon,authenticated;
grant execute on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health() to service_role;
commit;
