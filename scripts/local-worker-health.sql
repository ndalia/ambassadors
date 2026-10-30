-- C19/C43 observations only: no queue claims or business writes.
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
alter table ambassadors_local_worker_health.processes add column if not exists dispatch_observations jsonb;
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
 if r.dispatch_observations is not null then raise exception 'CONFLICT';end if;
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
create or replace function public.ambassadors_local_worker_heartbeat_v2(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb,p_observations jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_worker_health.processes%rowtype;v_entry jsonb;v_old jsonb;v_observations jsonb;v_prior jsonb;v_saved jsonb:='[]';v_max jsonb;v_now timestamptz;begin
 if p_process is null or p_sequence is null or p_sequence not between 1 and 9007199254740991 or p_stopped is null
  or p_dispatch_sequence is null or p_dispatch_sequence not between 0 and 9007199254740991
  or p_observations is null or jsonb_typeof(p_observations)<>'array' then raise exception 'INVALID_INPUT';end if;
 if jsonb_array_length(p_observations)>9 then raise exception 'INVALID_INPUT';end if;
 for v_entry in select value from jsonb_array_elements(p_observations) loop
  if jsonb_typeof(v_entry)<>'object' then raise exception 'INVALID_INPUT';end if;
  if (select count(*) from jsonb_object_keys(v_entry))<>4 or not v_entry ?& array['queue','sequence','outcome','errorCode']
   or jsonb_typeof(v_entry->'queue')<>'string' or jsonb_typeof(v_entry->'outcome')<>'string'
   or coalesce(v_entry->>'queue','') not in ('purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience','purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation')
   or coalesce(v_entry->>'outcome','') not in ('idle','processed','error')
   or (v_entry->>'outcome'='error' and (jsonb_typeof(v_entry->'errorCode')<>'string' or coalesce(v_entry->>'errorCode','') not in ('HTTP_ERROR','TIMEOUT','INVALID_RESPONSE','TRANSPORT_ERROR')))
   or (v_entry->>'outcome'<>'error' and v_entry->'errorCode'<>'null'::jsonb)
   or jsonb_typeof(v_entry->'sequence')<>'number' then raise exception 'INVALID_INPUT';end if;
  if (v_entry->>'sequence')::numeric not between 1 and 9007199254740991
   or trunc((v_entry->>'sequence')::numeric)<>(v_entry->>'sequence')::numeric then raise exception 'INVALID_INPUT';end if;
 end loop;
 if (select count(distinct value->>'queue') from jsonb_array_elements(p_observations))<>jsonb_array_length(p_observations)
  or (select count(distinct (value->>'sequence')::bigint) from jsonb_array_elements(p_observations))<>jsonb_array_length(p_observations) then raise exception 'INVALID_INPUT';end if;
 select coalesce(jsonb_agg(value order by value->>'queue'),'[]'::jsonb) into v_observations from jsonb_array_elements(p_observations);
 select value into v_max from jsonb_array_elements(v_observations) order by (value->>'sequence')::bigint desc limit 1;
 if p_dispatch_sequence is distinct from coalesce((v_max->>'sequence')::bigint,0)
  or p_dispatch is distinct from (v_max-'sequence') then raise exception 'INVALID_INPUT';end if;
 insert into ambassadors_local_worker_health.processes(id,dispatch_observations) values(p_process,'[]') on conflict do nothing;
 select * into r from ambassadors_local_worker_health.processes where id=p_process for update;
 if r.dispatch_observations is null then raise exception 'CONFLICT';end if;
 select coalesce(jsonb_agg(value-'observedAt' order by value->>'queue'),'[]'::jsonb) into v_prior from jsonb_array_elements(r.dispatch_observations);
 if p_sequence=r.sequence then
  if p_stopped is distinct from r.stopped or p_dispatch_sequence is distinct from r.dispatch_sequence
   or p_dispatch is distinct from r.dispatch or v_observations is distinct from v_prior then raise exception 'CONFLICT';end if;
  return jsonb_build_object('recorded',true);
 end if;
 if p_sequence<=r.sequence or r.stopped or p_dispatch_sequence<r.dispatch_sequence then raise exception 'CONFLICT';end if;
 if exists(select 1 from jsonb_array_elements(r.dispatch_observations) old where not exists(
  select 1 from jsonb_array_elements(v_observations) incoming where incoming->>'queue'=old->>'queue')) then raise exception 'CONFLICT';end if;
 v_now:=clock_timestamp();
 for v_entry in select value from jsonb_array_elements(v_observations) loop
  select value into v_old from jsonb_array_elements(r.dispatch_observations) where value->>'queue'=v_entry->>'queue';
  if v_entry is distinct from (v_old-'observedAt') then
   if (v_entry->>'sequence')::bigint<=r.dispatch_sequence then raise exception 'CONFLICT';end if;
   v_saved:=v_saved||jsonb_build_array(v_entry||jsonb_build_object('observedAt',v_now));
  else
   v_saved:=v_saved||jsonb_build_array(v_old);
  end if;
 end loop;
 update ambassadors_local_worker_health.processes set sequence=p_sequence,stopped=p_stopped,last_seen_at=v_now,
  dispatch_sequence=p_dispatch_sequence,dispatch=p_dispatch,dispatch_observations=v_saved,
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
create or replace function public.ambassadors_local_worker_health_v2()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 with moment as(select statement_timestamp() as ts),selected as materialized(
 select * from ambassadors_local_worker_health.processes where last_seen_at is not null order by last_seen_at desc,id limit 1
 ),raw as(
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
 'lastSeenAt',(select last_seen_at from selected),
 'activeProcesses',(select count(*) from ambassadors_local_worker_health.processes where not stopped and last_seen_at>m.ts-interval '45 seconds'),
 'lastDispatch',(select case when dispatch is null then null else dispatch||jsonb_build_object('observedAt',dispatch_observed_at) end
 from selected),
 'selectedProcess',(select jsonb_build_object('id',id,'stopped',stopped,'lastSeenAt',last_seen_at,'dispatchSequence',dispatch_sequence,
  'observationMode',case when dispatch_observations is null then 'legacy' else 'per_dispatch' end,'observations',dispatch_observations) from selected),
 'queues',(select jsonb_agg(jsonb_build_object('id',id,'queued',queued,'running',running,'expiredLeases',expired,'needsAttention',attention,'oldestQueuedAt',oldest) order by id) from queues)) from moment m;
$$;
revoke all on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health(),public.ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb),public.ambassadors_local_worker_health_v2() from public,anon,authenticated;
grant execute on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health(),public.ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb),public.ambassadors_local_worker_health_v2() to service_role;
commit;
