-- Hosted, single-workspace Manager review and Operator offboarding.
-- This migration keeps Auth sessions intact: the enabled service-owned binding
-- is the authority checked by every hosted resolve/refresh request.

alter table public.auth_bindings
  add column if not exists version integer not null default 1;
alter table public.auth_bindings
  add column if not exists disabled_at timestamptz;
do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.auth_bindings'::regclass and conname='auth_bindings_version_ck'
  ) then
    alter table public.auth_bindings add constraint auth_bindings_version_ck check (version > 0);
  end if;
end $$;
create index if not exists idx_auth_bindings_team_access
  on public.auth_bindings(org_id,role,actor_id,enabled);

create schema if not exists ambassadors_hosted;
revoke all on schema ambassadors_hosted from public,anon,authenticated;
grant usage on schema ambassadors_hosted to service_role;

create table if not exists ambassadors_hosted.team_access_commands(
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  manager_actor_id text not null,
  target_actor_id text not null,
  expected_version integer not null check(expected_version > 0),
  version integer not null check(version > 0),
  idempotency_key text not null check(length(idempotency_key) between 8 and 160),
  request_fingerprint text not null check(request_fingerprint ~ '^[a-f0-9]{64}$'),
  receipt jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(org_id,manager_actor_id,idempotency_key)
);
create table if not exists ambassadors_hosted.team_access_audit(
  id uuid primary key default gen_random_uuid(),
  command_id uuid not null references ambassadors_hosted.team_access_commands(id),
  org_id text not null references public.organizations(id),
  manager_actor_id text not null,
  target_actor_id text not null,
  action text not null check(action='disable'),
  from_enabled boolean not null,
  enabled boolean not null,
  from_version integer not null check(from_version > 0),
  version integer not null check(version > 0),
  occurred_at timestamptz not null default clock_timestamp()
);
create unique index if not exists idx_team_access_audit_command on ambassadors_hosted.team_access_audit(command_id);

alter table ambassadors_hosted.team_access_commands enable row level security;
alter table ambassadors_hosted.team_access_audit enable row level security;
revoke all on ambassadors_hosted.team_access_commands,ambassadors_hosted.team_access_audit from public,anon,authenticated,service_role;
grant select,insert on ambassadors_hosted.team_access_commands,ambassadors_hosted.team_access_audit to service_role;
do $$ begin
  if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='team_access_commands' and policyname='service_only') then
    create policy service_only on ambassadors_hosted.team_access_commands for all to service_role using(true) with check(true);
  end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='team_access_audit' and policyname='service_only') then
    create policy service_only on ambassadors_hosted.team_access_audit for all to service_role using(true) with check(true);
  end if;
end $$;

create or replace function ambassadors_hosted.reject_team_access_mutation()
returns trigger
language plpgsql
security invoker
set search_path=pg_catalog
as $$
begin
  raise exception using message='CONFLICT', detail='Team access command and audit rows are append-only.';
end;
$$;
drop trigger if exists team_access_commands_immutable on ambassadors_hosted.team_access_commands;
create trigger team_access_commands_immutable
  before update or delete on ambassadors_hosted.team_access_commands
  for each row execute function ambassadors_hosted.reject_team_access_mutation();
drop trigger if exists team_access_audit_immutable on ambassadors_hosted.team_access_audit;
create trigger team_access_audit_immutable
  before update or delete on ambassadors_hosted.team_access_audit
  for each row execute function ambassadors_hosted.reject_team_access_mutation();

create or replace function public.ambassadors_team_access_roster(p_org text,p_actor text)
returns jsonb
language plpgsql
security invoker
set search_path=pg_catalog,public
as $$
declare manager_enabled boolean;
begin
  if p_org is distinct from 'northline' or p_actor is null or length(p_actor) not between 1 and 120 then
    raise exception 'UNAUTHORIZED';
  end if;
  select exists(
    select 1 from public.auth_bindings b
    where b.org_id='northline' and b.actor_id=p_actor and b.actor_id='manager_demo'
      and b.role='manager' and b.customer_id is null and b.enabled
  ) into manager_enabled;
  if not manager_enabled then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object(
    'asOf',clock_timestamp(),
    'items',coalesce((
      select jsonb_agg(jsonb_build_object(
        'actorId',b.actor_id,'role',b.role,'enabled',b.enabled,'version',b.version,
        'createdAt',b.created_at,'disabledAt',b.disabled_at
      ) order by case when b.actor_id='operator_demo' then 0 else 1 end,b.actor_id)
      from public.auth_bindings b
      where b.org_id='northline'
        and ((b.actor_id='operator_demo' and b.role='operator' and b.customer_id is null)
          or (b.actor_id='manager_demo' and b.role='manager' and b.customer_id is null))
    ),'[]'::jsonb),
    'scope','single_workspace','mode','hosted'
  );
end;
$$;

create or replace function public.ambassadors_team_access_disable(
  p_org text,p_actor text,p_target_actor text,p_expected_version integer,p_key text
)
returns jsonb
language plpgsql
security invoker
set search_path=pg_catalog,public,ambassadors_hosted
as $$
declare
  v_manager public.auth_bindings%rowtype;
  v_binding public.auth_bindings%rowtype;
  v_command ambassadors_hosted.team_access_commands%rowtype;
  v_id uuid;
  v_fingerprint text;
  v_receipt jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is null or length(p_actor) not between 1 and 120
    or not exists(select 1 from public.auth_bindings b where b.org_id='northline' and b.actor_id=p_actor
      and b.actor_id='manager_demo' and b.role='manager' and b.customer_id is null and b.enabled) then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_target_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_expected_version is null or p_expected_version <= 0 or p_key is null
    or p_key<>btrim(p_key) or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;

  -- Serialize with the owner-only pilot provisioner. A disabled binding must
  -- never be re-enabled or have its version reset behind a concurrent command.
  perform pg_advisory_xact_lock(hashtextextended('hosted-pilot-bindings:'||p_org,0));
  select * into v_manager from public.auth_bindings b
    where b.org_id='northline' and b.actor_id='manager_demo' and b.role='manager' and b.customer_id is null
    for update;
  if not found or not v_manager.enabled then raise exception 'UNAUTHORIZED'; end if;
  v_fingerprint:=encode(public.digest(jsonb_build_object(
    'orgId',p_org,'managerActorId',p_actor,'targetActorId',p_target_actor,
    'expectedVersion',p_expected_version
  )::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('team-access-command:'||p_org||':'||p_actor||':'||p_key,0));
  select * into v_command from ambassadors_hosted.team_access_commands
    where org_id=p_org and manager_actor_id=p_actor and idempotency_key=p_key;
  if found then
    if v_command.request_fingerprint<>v_fingerprint then raise exception 'CONFLICT'; end if;
    return jsonb_set(v_command.receipt,'{replayed}','true'::jsonb,true);
  end if;

  select * into v_binding from public.auth_bindings b
    where b.org_id='northline' and b.actor_id='operator_demo' for update;
  if not found or v_binding.role<>'operator' or v_binding.customer_id is not null then raise exception 'UNAUTHORIZED'; end if;
  if not v_binding.enabled or v_binding.version<>p_expected_version then raise exception 'CONFLICT'; end if;
  if v_binding.version>=2147483647 then raise exception 'CONFLICT'; end if;

  update public.auth_bindings b
    set enabled=false,disabled_at=clock_timestamp(),version=b.version+1
    where b.auth_user_id=v_binding.auth_user_id
    returning b.* into v_binding;
  v_id:=gen_random_uuid();
  v_receipt:=jsonb_build_object(
    'id',v_id,'actorId',v_binding.actor_id,'enabled',false,'version',v_binding.version,
    'disabledAt',v_binding.disabled_at,'disabledBy',p_actor,'replayed',false
  );
  insert into ambassadors_hosted.team_access_commands(
    id,org_id,manager_actor_id,target_actor_id,expected_version,version,idempotency_key,request_fingerprint,receipt
  ) values(v_id,p_org,p_actor,p_target_actor,p_expected_version,v_binding.version,p_key,v_fingerprint,v_receipt);
  insert into ambassadors_hosted.team_access_audit(
    command_id,org_id,manager_actor_id,target_actor_id,action,from_enabled,enabled,from_version,version
  ) values(v_id,p_org,p_actor,p_target_actor,'disable',true,false,p_expected_version,v_binding.version);
  return v_receipt;
end;
$$;

-- Preserve monotonic binding versions when the owner-only pilot provisioner
-- re-enables the same fictional account. This operation is intentionally not
-- represented as a team-access UI audit event.
create or replace function public.ambassadors_hosted_bind_pilot_logins(p_bindings jsonb,p_key text)
returns jsonb
language plpgsql
security invoker
set search_path=pg_catalog,public
as $$
declare
  prior ambassadors_hosted.provision_commands;
  fp text;
  receipt jsonb;
  item jsonb;
  actor text;
  role_name text;
  user_key uuid;
  existing public.auth_bindings%rowtype;
  allowed_actors text[]:=array['maya','jordan','priya','operator_demo','manager_demo'];
begin
  if p_key is null or p_key<>btrim(p_key) or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_bindings::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('hosted-pilot-bindings:'||'northline',0));
  select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
  if found then
    if prior.fingerprint<>fp then raise exception 'CONFLICT'; end if;
    return prior.receipt;
  end if;
  allowed_actors:=allowed_actors||array(select 'customer-00000000-0000-4000-8000-'||lpad(n::text,12,'0') from generate_series(4,12) n);
  if jsonb_typeof(p_bindings) is distinct from 'array' or jsonb_array_length(p_bindings)<>14 then raise exception 'INVALID_INPUT'; end if;
  if (select count(distinct e->>'actorId') from jsonb_array_elements(p_bindings) e)<>14
    or (select count(distinct e->>'userId') from jsonb_array_elements(p_bindings) e)<>14 then raise exception 'INVALID_INPUT'; end if;
  for item in select value from jsonb_array_elements(p_bindings) loop
    if jsonb_typeof(item) is distinct from 'object' or (select count(*) from jsonb_object_keys(item))<>3
      or not item ?& array['userId','actorId','role'] then raise exception 'INVALID_INPUT'; end if;
    actor:=item->>'actorId'; role_name:=item->>'role'; user_key:=(item->>'userId')::uuid;
    if not actor=any(allowed_actors) or role_name is distinct from (case actor when 'operator_demo' then 'operator' when 'manager_demo' then 'manager' else 'customer' end) then raise exception 'UNAUTHORIZED'; end if;
    if not exists(select 1 from auth.users u where u.id=user_key and u.email like actor||'.%@ambassadors-pilot.example') then raise exception 'UNAUTHORIZED'; end if;
    if role_name='customer' and not exists(select 1 from public.customers where id=actor and org_id='northline' and consented) then raise exception 'UNAUTHORIZED'; end if;
    if exists(select 1 from public.auth_bindings b where b.auth_user_id=user_key and (b.org_id<>'northline' or b.actor_id<>actor)) then raise exception 'CONFLICT'; end if;
  end loop;
  for item in select value from jsonb_array_elements(p_bindings) loop
    actor:=item->>'actorId'; role_name:=item->>'role'; user_key:=(item->>'userId')::uuid;
    select * into existing from public.auth_bindings b where b.org_id='northline' and b.actor_id=actor for update;
    if found and existing.auth_user_id=user_key then
      update public.auth_bindings set enabled=true,disabled_at=null,version=version+1 where auth_user_id=user_key;
    elsif found then
      delete from public.auth_bindings where auth_user_id=existing.auth_user_id;
      insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id,enabled,version,disabled_at)
        values(user_key,'northline',actor,role_name,case when role_name='customer' then actor else null end,true,existing.version+1,null);
    else
      insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id,enabled,version,disabled_at)
        values(user_key,'northline',actor,role_name,case when role_name='customer' then actor else null end,true,1,null);
    end if;
  end loop;
  receipt:=jsonb_build_object('bound',14,'idempotencyKey',p_key);
  insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values(p_key,fp,receipt);
  return receipt;
end;
$$;

revoke all on function ambassadors_hosted.reject_team_access_mutation() from public,anon,authenticated;
revoke all on function public.ambassadors_team_access_roster(text,text),public.ambassadors_team_access_disable(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_team_access_roster(text,text),public.ambassadors_team_access_disable(text,text,text,integer,text) to service_role;
notify pgrst,'reload schema';
