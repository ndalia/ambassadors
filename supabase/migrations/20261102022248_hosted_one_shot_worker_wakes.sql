-- Supabase-managed pg_net grants cannot be narrowed by the project role.
-- Queue only a short-lived, single-use wake capability; never a reusable bearer or Vault secret.
alter table ambassadors_hosted.http_scheduler_config add column if not exists transport text not null default 'legacy_bearer' check(transport in ('legacy_bearer','one_shot'));
create table if not exists ambassadors_hosted.http_wakes(
 id uuid primary key references ambassadors_hosted.http_dispatches(id),queue text not null references ambassadors_hosted.http_scheduler_config(queue),
 token_hash text not null check(length(token_hash)=64),config_version integer not null,deadline_at timestamptz not null,consumed_at timestamptz
);
alter table ambassadors_hosted.http_wakes enable row level security;
revoke all on ambassadors_hosted.http_wakes from public,anon,authenticated;
grant select,update on ambassadors_hosted.http_wakes to service_role;
do $$begin if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='http_wakes' and policyname='service_only') then
 create policy service_only on ambassadors_hosted.http_wakes for all to service_role using(true) with check(true);end if;end$$;

create or replace function ambassadors_hosted.http_wake_network_ready() returns boolean
language sql stable security invoker set search_path=pg_catalog as $$
 select to_regclass('net.http_request_queue') is not null and to_regclass('net._http_response') is not null
  and to_regprocedure('net.http_get(text,jsonb,jsonb,integer)') is not null
$$;
-- The project-owned definer keeps minted tokens out of return values and ordinary logs.
-- PUBLIC can see the queued token on hosted pg_net; it grants only this fixed one-shot wake.
create or replace function ambassadors_hosted.http_wake_enqueue(p_queue text) returns uuid
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare c ambassadors_hosted.http_scheduler_config;dispatch_id uuid:=gen_random_uuid();token text;rid bigint;at_time timestamptz;target text;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') or not ambassadors_hosted.http_wake_network_ready() then raise exception 'NOT_CONFIGURED';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue for share;
 if not c.enabled or c.transport<>'one_shot' then raise exception 'NOT_CONFIGURED';end if;
 token:=rtrim(translate(encode(public.gen_random_bytes(32),'base64'),'+/','-_'),'=');
 target:='https://ambassadors-mvp.vercel.app'||case p_queue when 'relationship' then '/api/internal/relationship-agent/run' else '/api/internal/telegram/run' end;
 execute 'select net.http_get(url:=$1,params:=''{}''::jsonb,headers:=$2,timeout_milliseconds:=$3)' into rid
 using target,jsonb_build_object('x-ambassadors-wake-id',dispatch_id::text,'x-ambassadors-wake-token',token,'Accept','application/json'),case p_queue when 'relationship' then 35000 else 65000 end;
 at_time:=clock_timestamp();
 insert into ambassadors_hosted.http_dispatches(id,queue,config_version,request_id,queued_at,deadline_at)
 values(dispatch_id,p_queue,c.version,rid,at_time,at_time+interval '120 seconds');
 insert into ambassadors_hosted.http_wakes(id,queue,token_hash,config_version,deadline_at)
 values(dispatch_id,p_queue,encode(public.digest(token,'sha256'),'hex'),c.version,at_time+interval '120 seconds');
 return dispatch_id;
end$$;

create or replace function public.ambassadors_hosted_http_scheduler_configure_v2(p_queue text,p_enabled boolean,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare prior ambassadors_hosted.provision_commands;c ambassadors_hosted.http_scheduler_config;fp text;receipt jsonb;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') or p_enabled is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array('http_scheduler_v2',p_queue,p_enabled)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('hosted-http-scheduler-config',0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue for update;
 if p_enabled then
  if not ambassadors_hosted.http_wake_network_ready() then raise exception 'NOT_CONFIGURED';end if;
  if p_queue='relationship' and exists(select 1 from ambassadors_hosted.scheduler_config where id and enabled) then raise exception 'CONFLICT';end if;
 end if;
 update ambassadors_hosted.http_scheduler_config set enabled=p_enabled,transport='one_shot',secret_id=null,version=version+1,updated_at=clock_timestamp()
 where queue=p_queue returning * into c;
 receipt:=jsonb_build_object('action','http_scheduler_configure_v2','queue',p_queue,'transport','one_shot','idempotencyKey',p_key,'enabled',c.enabled,'version',c.version,'createdAt',c.updated_at);
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values(p_key,fp,receipt);return receipt;
end$$;
-- Historical exact receipts remain recoverable. Fresh reusable-bearer configuration is unsupported.
create or replace function public.ambassadors_hosted_http_scheduler_configure(p_queue text,p_enabled boolean,p_secret_id uuid,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare prior ambassadors_hosted.provision_commands;fp text;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') or p_enabled is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array('http_scheduler',p_queue,p_enabled,p_secret_id)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('hosted-http-scheduler-config',0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 raise exception 'NOT_CONFIGURED';
end$$;

create or replace function public.ambassadors_hosted_http_scheduler_consume(p_queue text,p_dispatch uuid,p_token text) returns boolean
language plpgsql security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.http_scheduler_config;w ambassadors_hosted.http_wakes;d ambassadors_hosted.http_dispatches;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') or p_dispatch is null or p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then return false;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue for share;
 select * into d from ambassadors_hosted.http_dispatches where id=p_dispatch and queue=p_queue for update;
 select * into w from ambassadors_hosted.http_wakes where id=p_dispatch and queue=p_queue for update;
 if not found or d.id is null or d.outcome<>'queued' or d.config_version<>c.version or d.deadline_at<=clock_timestamp()
  or not c.enabled or c.transport<>'one_shot' or w.config_version<>c.version or w.consumed_at is not null
  or w.deadline_at<=clock_timestamp() or w.token_hash<>encode(public.digest(p_token,'sha256'),'hex') then return false;end if;
 update ambassadors_hosted.http_wakes set consumed_at=clock_timestamp() where id=w.id;return true;
end$$;

create or replace function public.ambassadors_hosted_http_scheduler_tick(p_queue text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.http_scheduler_config;d ambassadors_hosted.http_dispatches;r jsonb;at_time timestamptz;dispatch_id uuid;outcome text;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') then raise exception 'INVALID_INPUT';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if not pg_try_advisory_xact_lock(hashtextextended('hosted-http-scheduler:'||p_queue,0)) then return jsonb_build_object('queued',false,'queue',p_queue,'outcome','overlap');end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue for share;
 select * into d from ambassadors_hosted.http_dispatches where queue=p_queue and http_dispatches.outcome='queued' for update;
 at_time:=clock_timestamp();
 if found then
  r:=ambassadors_hosted.http_response(d.request_id);
  if r is not null or at_time>=d.deadline_at then
   update ambassadors_hosted.http_dispatches set outcome=coalesce(r->>'outcome','unknown'),http_status=(r->>'httpStatus')::integer,
    processed=(r->>'processed')::boolean,observed_at=at_time where id=d.id;
  else outcome:='pending';end if;
 end if;
 if outcome is null then
  if not c.enabled then outcome:='disabled';
  elsif c.transport<>'one_shot' then outcome:='error';
  else begin dispatch_id:=ambassadors_hosted.http_wake_enqueue(p_queue);outcome:='queued';exception when others then outcome:='error';end;end if;
 end if;
 update ambassadors_hosted.http_scheduler_config set last_tick_at=clock_timestamp(),last_outcome=outcome where queue=p_queue;
 return jsonb_build_object('queued',outcome='queued','queue',p_queue,'outcome',outcome,'dispatchId',case when outcome='queued' then dispatch_id when outcome='pending' then d.id else null end);
end$$;
create or replace function public.ambassadors_hosted_http_scheduler_status(p_queue text) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.http_scheduler_config;latest ambassadors_hosted.http_dispatches;completed ambassadors_hosted.http_dispatches;state text;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') then raise exception 'INVALID_INPUT';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue;
 select * into latest from ambassadors_hosted.http_dispatches where queue=p_queue order by queued_at desc,id desc limit 1;
 select * into completed from ambassadors_hosted.http_dispatches where queue=p_queue and outcome<>'queued' order by queued_at desc,id desc limit 1;
 state:=case when not c.enabled then 'disabled' when c.transport<>'one_shot' or not ambassadors_hosted.http_wake_network_ready() then 'blocked'
  when c.last_tick_at is null or c.last_tick_at<c.updated_at then 'unknown' when c.last_tick_at<clock_timestamp()-interval '180 seconds' then 'stale'
  when c.last_outcome='error' then 'attention' when latest.outcome='queued' and latest.deadline_at<=clock_timestamp() then 'unknown'
  when latest.outcome='queued' then 'pending' when latest.outcome in ('unknown','http_error') then 'attention' else 'reporting' end;
 return jsonb_build_object('queue',p_queue,'transport',c.transport,'enabled',c.enabled,'version',c.version,'status',state,'asOf',clock_timestamp(),'lastTickAt',c.last_tick_at,'lastOutcome',c.last_outcome,
  'latest',case when latest.id is null then null else jsonb_build_object('id',latest.id,'queuedAt',latest.queued_at,'deadlineAt',latest.deadline_at,'outcome',latest.outcome,'httpStatus',latest.http_status,'observedAt',latest.observed_at,'processed',latest.processed) end,
  'lastCompleted',case when completed.id is null then null else jsonb_build_object('id',completed.id,'queuedAt',completed.queued_at,'outcome',completed.outcome,'httpStatus',completed.http_status,'observedAt',completed.observed_at,'processed',completed.processed) end,
  'cron',ambassadors_hosted.http_cron_status(p_queue));
end$$;
revoke all on function ambassadors_hosted.http_wake_network_ready(),ambassadors_hosted.http_wake_enqueue(text) from public,anon,authenticated;
grant execute on function ambassadors_hosted.http_wake_network_ready(),ambassadors_hosted.http_wake_enqueue(text) to service_role;
revoke all on function public.ambassadors_hosted_http_scheduler_configure_v2(text,boolean,text),public.ambassadors_hosted_http_scheduler_consume(text,uuid,text) from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_http_scheduler_configure_v2(text,boolean,text),public.ambassadors_hosted_http_scheduler_consume(text,uuid,text) to service_role;
notify pgrst,'reload schema';
