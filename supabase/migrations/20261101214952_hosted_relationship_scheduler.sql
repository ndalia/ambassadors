-- Database-only deterministic relationship supervision. No extension installation or schedules here.
-- Each queue calls one canonical operation in its own transaction; there are no provider/network calls.
create table if not exists ambassadors_hosted.scheduler_config(
 id boolean primary key default true check(id),enabled boolean not null default false,execution_enabled boolean not null default false,
 version integer not null default 1 check(version>0),updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_hosted.scheduler_progress(
 queue text primary key check(queue in ('observer','execution')),last_tick_at timestamptz,last_success_at timestamptz,last_processed_at timestamptz,
 last_outcome text check(last_outcome in ('disabled','idle','processed','planner_enabled','error')),last_result jsonb
);
insert into ambassadors_hosted.scheduler_config(id) values(true) on conflict do nothing;
insert into ambassadors_hosted.scheduler_progress(queue) values('observer'),('execution') on conflict do nothing;
alter table ambassadors_hosted.scheduler_config enable row level security;
alter table ambassadors_hosted.scheduler_progress enable row level security;
revoke all on ambassadors_hosted.scheduler_config,ambassadors_hosted.scheduler_progress from public,anon,authenticated;
grant select,update on ambassadors_hosted.scheduler_config,ambassadors_hosted.scheduler_progress to service_role;
do $$ declare t text;begin foreach t in array array['scheduler_config','scheduler_progress'] loop
 if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename=t and policyname='service_only') then
 execute format('create policy service_only on ambassadors_hosted.%I for all to service_role using(true) with check(true)',t);end if;end loop;end $$;

create or replace function public.ambassadors_hosted_scheduler_configure(p_enabled boolean,p_execution_enabled boolean,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare prior ambassadors_hosted.provision_commands;c ambassadors_hosted.scheduler_config;fp text;receipt jsonb;
begin
 if p_enabled is null or p_execution_enabled is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array('relationship_scheduler',p_enabled,p_execution_enabled)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('hosted-scheduler-config:'||p_key,0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 -- Keep this order consistent with scheduler_tick: scheduler configuration, planner configuration, domain work.
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into c from ambassadors_hosted.scheduler_config where id for update;
 if p_enabled then
  perform 1 from ambassadors_local_relationship_planning.config where id for share;
  if coalesce((select enabled from ambassadors_local_relationship_planning.config where id),true) then raise exception 'NOT_CONFIGURED';end if;
 end if;
 update ambassadors_hosted.scheduler_config set enabled=p_enabled,execution_enabled=p_execution_enabled,version=version+1,updated_at=clock_timestamp() where id returning * into c;
 receipt:=jsonb_build_object('action','scheduler_configure','idempotencyKey',p_key,'enabled',c.enabled,'executionEnabled',c.execution_enabled,'version',c.version,'createdAt',c.updated_at);
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values(p_key,fp,receipt);
 return receipt;
end $$;

create or replace function public.ambassadors_hosted_scheduler_tick(p_queue text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.scheduler_config;result jsonb;outcome text;at_time timestamptz;error_code text;
begin
 if p_queue is null or p_queue not in ('observer','execution') then raise exception 'INVALID_INPUT';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if not pg_try_advisory_xact_lock(hashtextextended('hosted-relationship-scheduler:'||p_queue,0)) then
  return jsonb_build_object('processed',false,'queue',p_queue,'outcome','overlap');end if;
 select * into c from ambassadors_hosted.scheduler_config where id for share;
 at_time:=clock_timestamp();
 if not c.enabled or (p_queue='execution' and not c.execution_enabled) then outcome:='disabled';
 else
  perform 1 from ambassadors_local_relationship_planning.config where id for share;
  if coalesce((select enabled from ambassadors_local_relationship_planning.config where id),true) then outcome:='planner_enabled';
  else
   begin
    if p_queue='observer' then result:=public.ambassadors_relationship_due_tick('northline');
    else result:=public.ambassadors_relationship_execution_tick('northline');end if;
    outcome:=case when coalesce((result->>'processed')::boolean,false) then 'processed' else 'idle' end;
   exception when others then
    -- Domain subtransaction rolls back atomically; only a finite diagnostic survives this tick.
    error_code:=case when sqlerrm in ('CONFLICT','UNAUTHORIZED','NOT_CONFIGURED','NOT_FOUND','CONSENT_REQUIRED','INSUFFICIENT_STOCK','INVALID_INPUT') then sqlerrm else 'DATABASE_ERROR' end;
    outcome:='error';result:=jsonb_build_object('errorCode',error_code);
   end;
  end if;
 end if;
 result:=coalesce(result,'{}'::jsonb)||jsonb_build_object('processed',outcome='processed','queue',p_queue,'outcome',outcome);
 update ambassadors_hosted.scheduler_progress set last_tick_at=at_time,last_outcome=outcome,last_result=result,
  last_success_at=case when outcome in ('processed','idle') then clock_timestamp() else last_success_at end,
  last_processed_at=case when outcome='processed' then clock_timestamp() else last_processed_at end where queue=p_queue;
 return result;
end $$;

-- Metadata only. Do not grant application roles unrestricted access to cron commands/history.
create or replace function ambassadors_hosted.scheduler_cron_status() returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
declare jobs jsonb;
begin
 if to_regclass('cron.job') is null then return jsonb_build_object('installed',false,'jobs','[]'::jsonb);end if;
 execute $query$
  select coalesce(jsonb_agg(jsonb_build_object('name',j.jobname,'schedule',j.schedule,'active',j.active,
   'lastRun',case when r.runid is null then null else jsonb_build_object('status',r.status,'startedAt',r.start_time,'endedAt',r.end_time) end) order by j.jobname),'[]'::jsonb)
  from cron.job j left join lateral(select runid,status,start_time,end_time from cron.job_run_details where jobid=j.jobid order by runid desc limit 1) r on true
  where j.jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')
 $query$ into jobs;
 return jsonb_build_object('installed',true,'jobs',jobs);
end $$;
create or replace function public.ambassadors_hosted_scheduler_status() returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.scheduler_config;progress jsonb;state text;
begin
 select * into c from ambassadors_hosted.scheduler_config where id;
 state:=case when not c.enabled then 'disabled'
  when coalesce((select enabled from ambassadors_local_relationship_planning.config where id),true) then 'blocked'
  when exists(select 1 from ambassadors_hosted.scheduler_progress where (queue='observer' or c.execution_enabled) and (last_tick_at is null or last_tick_at<c.updated_at)) then 'unknown'
  when exists(select 1 from ambassadors_hosted.scheduler_progress where (queue='observer' or c.execution_enabled) and last_tick_at<clock_timestamp()-interval '180 seconds') then 'stale'
  when exists(select 1 from ambassadors_hosted.scheduler_progress where (queue='observer' or c.execution_enabled) and last_outcome in ('error','planner_enabled')) then 'attention' else 'reporting' end;
 select jsonb_agg(jsonb_build_object('queue',queue,'lastTickAt',last_tick_at,'lastSuccessAt',last_success_at,'lastProcessedAt',last_processed_at,'outcome',last_outcome,'result',last_result) order by queue) into progress from ambassadors_hosted.scheduler_progress;
 return jsonb_build_object('enabled',c.enabled,'executionEnabled',c.execution_enabled,'version',c.version,'status',state,'asOf',clock_timestamp(),
  'modelCalls',0,'externalActions',0,'progress',progress,'cron',ambassadors_hosted.scheduler_cron_status());
end $$;
revoke all on function ambassadors_hosted.scheduler_cron_status() from public,anon,authenticated;
grant execute on function ambassadors_hosted.scheduler_cron_status() to service_role;
revoke all on function public.ambassadors_hosted_scheduler_configure(boolean,boolean,text),public.ambassadors_hosted_scheduler_tick(text),public.ambassadors_hosted_scheduler_status() from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_scheduler_configure(boolean,boolean,text),public.ambassadors_hosted_scheduler_tick(text),public.ambassadors_hosted_scheduler_status() to service_role;
notify pgrst,'reload schema';
