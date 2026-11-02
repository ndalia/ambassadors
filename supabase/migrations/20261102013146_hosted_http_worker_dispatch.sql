-- Fixed-purpose asynchronous HTTP supervision. Definitions only: no extensions, secrets or jobs are installed.
create table if not exists ambassadors_hosted.http_scheduler_config(
 queue text primary key check(queue in ('relationship','telegram')),enabled boolean not null default false,secret_id uuid,
 version integer not null default 1 check(version>0),updated_at timestamptz not null default clock_timestamp(),last_tick_at timestamptz,last_outcome text
);
create table if not exists ambassadors_hosted.http_dispatches(
 id uuid primary key default gen_random_uuid(),queue text not null references ambassadors_hosted.http_scheduler_config(queue),config_version integer not null,
 request_id bigint not null,queued_at timestamptz not null default clock_timestamp(),deadline_at timestamptz not null,
 outcome text not null default 'queued' check(outcome in ('queued','accepted','http_error','unknown')),http_status integer check(http_status between 100 and 599),
 observed_at timestamptz,processed boolean
);
create unique index if not exists http_dispatches_one_pending on ambassadors_hosted.http_dispatches(queue) where outcome='queued';
insert into ambassadors_hosted.http_scheduler_config(queue) values('relationship'),('telegram') on conflict do nothing;
alter table ambassadors_hosted.http_scheduler_config enable row level security;
alter table ambassadors_hosted.http_dispatches enable row level security;
revoke all on ambassadors_hosted.http_scheduler_config,ambassadors_hosted.http_dispatches from public,anon,authenticated;
grant select,update on ambassadors_hosted.http_scheduler_config to service_role;
grant select,insert,update on ambassadors_hosted.http_dispatches to service_role;
do $$declare t text;begin foreach t in array array['http_scheduler_config','http_dispatches'] loop
 if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename=t and policyname='service_only') then
 execute format('create policy service_only on ambassadors_hosted.%I for all to service_role using(true) with check(true)',t);end if;end loop;end$$;

-- This check never returns a secret. Existing non-admin LOGIN grants are not silently revoked.
create or replace function ambassadors_hosted.http_network_ready() returns boolean
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
 if to_regclass('net.http_request_queue') is null or to_regclass('net._http_response') is null
  or to_regprocedure('net.http_get(text,jsonb,jsonb,integer)') is null or to_regclass('vault.decrypted_secrets') is null then return false;end if;
 return not exists(select 1 from pg_roles r where not r.rolsuper and r.rolname not in ('postgres','supabase_admin','service_role')
  and (r.rolcanlogin or r.rolname in ('anon','authenticated','authenticator')) and
  (has_table_privilege(r.oid,'net.http_request_queue','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   or has_any_column_privilege(r.oid,'net.http_request_queue','SELECT,INSERT,UPDATE')
   or has_table_privilege(r.oid,'net._http_response','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   or has_any_column_privilege(r.oid,'net._http_response','SELECT,INSERT,UPDATE') or has_any_column_privilege(r.oid,'vault.decrypted_secrets','SELECT,INSERT,UPDATE')));
end$$;
create or replace function ambassadors_hosted.http_network_harden() returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if to_regclass('net.http_request_queue') is null or to_regclass('net._http_response') is null or to_regclass('vault.decrypted_secrets') is null then raise exception 'NOT_CONFIGURED';end if;
 revoke all on net.http_request_queue,net._http_response from public,anon,authenticated,authenticator;
 revoke all on vault.decrypted_secrets from public,anon,authenticated,authenticator;
 if to_regclass('net.http_request_queue_id_seq') is not null then revoke all on sequence net.http_request_queue_id_seq from public,anon,authenticated,authenticator;end if;
 if not ambassadors_hosted.http_network_ready() then raise exception 'NOT_CONFIGURED';end if;
end$$;
create or replace function ambassadors_hosted.http_secret_ready(p_queue text,p_secret_id uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare valid boolean;
begin
 if not ambassadors_hosted.http_network_ready() then return false;end if;
 execute $q$select exists(select 1 from vault.decrypted_secrets s where s.id=$1 and s.name=$2 and length(s.decrypted_secret)>=32 and s.decrypted_secret !~ '\s'
  and not exists(select 1 from ambassadors_hosted.http_scheduler_config c join vault.decrypted_secrets other on other.id=c.secret_id
   where c.queue<>$3 and c.enabled and other.decrypted_secret=s.decrypted_secret))$q$
 into valid using p_secret_id,case p_queue when 'relationship' then 'ambassadors_relationship_worker' when 'telegram' then 'ambassadors_telegram_worker' end,p_queue;
 return coalesce(valid,false);
end$$;
create or replace function ambassadors_hosted.http_enqueue(p_queue text,p_secret_id uuid) returns bigint
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare bearer text;request_id bigint;target text;
begin
 if p_queue not in ('relationship','telegram') or not ambassadors_hosted.http_secret_ready(p_queue,p_secret_id) then raise exception 'NOT_CONFIGURED';end if;
 execute 'select decrypted_secret from vault.decrypted_secrets where id=$1' into bearer using p_secret_id;
 target:='https://ambassadors-mvp.vercel.app'||case p_queue when 'relationship' then '/api/internal/relationship-agent/run' else '/api/internal/telegram/run' end;
 execute 'select net.http_get(url:=$1,params:=''{}''::jsonb,headers:=$2,timeout_milliseconds:=$3)'
 into request_id using target,jsonb_build_object('Authorization','Bearer '||bearer,'Accept','application/json'),case p_queue when 'relationship' then 35000 else 65000 end;
 return request_id;
end$$;
-- Reduce the untrusted response to finite fields. Never expose headers, body or error text.
create or replace function ambassadors_hosted.http_response(p_request_id bigint) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
declare r record;body jsonb;result jsonb;matched integer;
begin
 if to_regclass('net._http_response') is null then return null;end if;
 execute 'select status_code,content,timed_out,error_msg is not null as has_error from net._http_response where id=$1 order by created desc limit 1' into r using p_request_id;
 get diagnostics matched=row_count;
 if matched=0 then return null;end if;
 result:=jsonb_build_object('outcome','unknown','httpStatus',case when r.status_code between 100 and 599 then r.status_code else null end);
 if r.timed_out is true or r.has_error then return result;end if;
 if r.status_code between 300 and 599 then return result||jsonb_build_object('outcome','http_error');end if;
 if r.status_code between 200 and 299 and octet_length(r.content)<=8192 then
  begin body:=r.content::jsonb;exception when others then return result;end;
  if body->'ok'='true'::jsonb and jsonb_typeof(body->'data')='object' and jsonb_typeof(body->'data'->'processed')='boolean' then
   return result||jsonb_build_object('outcome','accepted','processed',(body->'data'->>'processed')::boolean);end if;
 end if;
 return result;
end$$;

create or replace function public.ambassadors_hosted_http_scheduler_configure(p_queue text,p_enabled boolean,p_secret_id uuid,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare prior ambassadors_hosted.provision_commands;c ambassadors_hosted.http_scheduler_config;fp text;receipt jsonb;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') or p_enabled is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array('http_scheduler',p_queue,p_enabled,p_secret_id)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('hosted-http-scheduler-config',0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue for update;
 if p_enabled then
  if p_secret_id is null or not ambassadors_hosted.http_secret_ready(p_queue,p_secret_id) then raise exception 'NOT_CONFIGURED';end if;
  if p_queue='relationship' and exists(select 1 from ambassadors_hosted.scheduler_config where id and enabled) then raise exception 'CONFLICT';end if;
 end if;
 update ambassadors_hosted.http_scheduler_config set enabled=p_enabled,secret_id=case when p_enabled then p_secret_id else secret_id end,
  version=version+1,updated_at=clock_timestamp() where queue=p_queue returning * into c;
 receipt:=jsonb_build_object('action','http_scheduler_configure','queue',p_queue,'idempotencyKey',p_key,'enabled',c.enabled,'version',c.version,'createdAt',c.updated_at);
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values(p_key,fp,receipt);
 return receipt;
end$$;
create or replace function public.ambassadors_hosted_http_scheduler_tick(p_queue text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.http_scheduler_config;d ambassadors_hosted.http_dispatches;r jsonb;at_time timestamptz;rid bigint;outcome text;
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
  else
   begin
    rid:=ambassadors_hosted.http_enqueue(p_queue,c.secret_id);
    insert into ambassadors_hosted.http_dispatches(queue,config_version,request_id,queued_at,deadline_at)
    values(p_queue,c.version,rid,clock_timestamp(),clock_timestamp()+interval '120 seconds') returning * into d;
    outcome:='queued';
   exception when others then outcome:='error';end;
  end if;
 end if;
 update ambassadors_hosted.http_scheduler_config set last_tick_at=clock_timestamp(),last_outcome=outcome where queue=p_queue;
 return jsonb_build_object('queued',outcome='queued','queue',p_queue,'outcome',outcome,'dispatchId',case when outcome in ('queued','pending') then d.id else null end);
end$$;
create or replace function ambassadors_hosted.http_cron_status(p_queue text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
declare result jsonb;
begin
 if to_regclass('cron.job') is null then return jsonb_build_object('installed',false,'jobs','[]'::jsonb);end if;
 execute $q$select coalesce(jsonb_agg(jsonb_build_object('name',jobname,'schedule',schedule,'active',active)),'[]'::jsonb) from cron.job where jobname=$1$q$
 into result using 'ambassadors-http-'||p_queue;
 return jsonb_build_object('installed',true,'jobs',result);
end$$;
create or replace function public.ambassadors_hosted_http_scheduler_status(p_queue text) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare c ambassadors_hosted.http_scheduler_config;latest ambassadors_hosted.http_dispatches;completed ambassadors_hosted.http_dispatches;state text;
begin
 if p_queue is null or p_queue not in ('relationship','telegram') then raise exception 'INVALID_INPUT';end if;
 select * into c from ambassadors_hosted.http_scheduler_config where queue=p_queue;
 select * into latest from ambassadors_hosted.http_dispatches where queue=p_queue order by queued_at desc,id desc limit 1;
 select * into completed from ambassadors_hosted.http_dispatches where queue=p_queue and outcome<>'queued' order by queued_at desc,id desc limit 1;
 state:=case when not c.enabled then 'disabled' when not ambassadors_hosted.http_network_ready() then 'blocked'
  when c.last_tick_at is null or c.last_tick_at<c.updated_at then 'unknown'
  when c.last_tick_at<clock_timestamp()-interval '180 seconds' then 'stale'
  when c.last_outcome='error' then 'attention' when latest.outcome='queued' and latest.deadline_at<=clock_timestamp() then 'unknown'
  when latest.outcome='queued' then 'pending' when latest.outcome in ('unknown','http_error') then 'attention' else 'reporting' end;
 return jsonb_build_object('queue',p_queue,'enabled',c.enabled,'version',c.version,'status',state,'asOf',clock_timestamp(),'lastTickAt',c.last_tick_at,
  'lastOutcome',c.last_outcome,'latest',case when latest.id is null then null else jsonb_build_object('id',latest.id,'queuedAt',latest.queued_at,'deadlineAt',latest.deadline_at,
   'outcome',latest.outcome,'httpStatus',latest.http_status,'observedAt',latest.observed_at,'processed',latest.processed) end,
  'lastCompleted',case when completed.id is null then null else jsonb_build_object('id',completed.id,'queuedAt',completed.queued_at,'outcome',completed.outcome,
   'httpStatus',completed.http_status,'observedAt',completed.observed_at,'processed',completed.processed) end,
  'cron',ambassadors_hosted.http_cron_status(p_queue));
end$$;
revoke all on function ambassadors_hosted.http_network_ready(),ambassadors_hosted.http_network_harden(),ambassadors_hosted.http_secret_ready(text,uuid),ambassadors_hosted.http_enqueue(text,uuid),ambassadors_hosted.http_response(bigint),ambassadors_hosted.http_cron_status(text) from public,anon,authenticated;
grant execute on function ambassadors_hosted.http_network_ready(),ambassadors_hosted.http_secret_ready(text,uuid),ambassadors_hosted.http_enqueue(text,uuid),ambassadors_hosted.http_response(bigint),ambassadors_hosted.http_cron_status(text) to service_role;
-- Only the owner/admin performs network hardening; service RPCs cannot alter extension ACLs.
revoke all on function ambassadors_hosted.http_network_harden() from service_role;
revoke all on function public.ambassadors_hosted_http_scheduler_configure(text,boolean,uuid,text),public.ambassadors_hosted_http_scheduler_tick(text),public.ambassadors_hosted_http_scheduler_status(text) from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_http_scheduler_configure(text,boolean,uuid,text),public.ambassadors_hosted_http_scheduler_tick(text),public.ambassadors_hosted_http_scheduler_status(text) to service_role;
notify pgrst,'reload schema';
