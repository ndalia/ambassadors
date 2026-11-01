-- Idempotent foundation gap for earlier hosted commerce databases.
-- No data seeding, reset, historical row rewrite or external-agent cutover.
create schema if not exists ambassadors_hosted;
revoke all on schema ambassadors_hosted from public,anon,authenticated;
grant usage on schema ambassadors_hosted to service_role;
-- Managed Supabase may install pgcrypto in extensions instead of public.
do $crypto$ begin
 if to_regprocedure('public.digest(text,text)') is null then
  if to_regprocedure('extensions.digest(text,text)') is null then raise exception 'pgcrypto digest is required';end if;
  grant usage on schema extensions to service_role;
  execute 'create function public.digest(text,text) returns bytea language sql immutable strict security invoker set search_path=pg_catalog as ''select extensions.digest($1,$2)''';
  revoke all on function public.digest(text,text) from public,anon,authenticated;grant execute on function public.digest(text,text) to service_role;
 end if;
 if to_regprocedure('public.digest(bytea,text)') is null then
  if to_regprocedure('extensions.digest(bytea,text)') is null then raise exception 'pgcrypto byte digest is required';end if;
  grant usage on schema extensions to service_role;
  execute 'create function public.digest(bytea,text) returns bytea language sql immutable strict security invoker set search_path=pg_catalog as ''select extensions.digest($1,$2)''';
  revoke all on function public.digest(bytea,text) from public,anon,authenticated;grant execute on function public.digest(bytea,text) to service_role;
 end if;
 if to_regprocedure('public.gen_random_bytes(integer)') is null then
  if to_regprocedure('extensions.gen_random_bytes(integer)') is null then raise exception 'pgcrypto random bytes are required';end if;
  grant usage on schema extensions to service_role;
  execute 'create function public.gen_random_bytes(integer) returns bytea language sql volatile strict security invoker set search_path=pg_catalog as ''select extensions.gen_random_bytes($1)''';
  revoke all on function public.gen_random_bytes(integer) from public,anon,authenticated;grant execute on function public.gen_random_bytes(integer) to service_role;
 end if;
end $crypto$;
create or replace function ambassadors_hosted.strip_raw_credential_fields(p_value jsonb) returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare result jsonb;begin
 if jsonb_typeof(p_value)='object' then select coalesce(jsonb_object_agg(e.key,ambassadors_hosted.strip_raw_credential_fields(e.value)),'{}'::jsonb) into result from jsonb_each(p_value) e where e.key not in ('token','authorizationToken');return result;
 elsif jsonb_typeof(p_value)='array' then select coalesce(jsonb_agg(ambassadors_hosted.strip_raw_credential_fields(e.value) order by e.ordinality),'[]'::jsonb) into result from jsonb_array_elements(p_value) with ordinality e(value,ordinality);return result;
 end if;return p_value;
end $$;
revoke all on function ambassadors_hosted.strip_raw_credential_fields(jsonb) from public,anon,authenticated;
grant execute on function ambassadors_hosted.strip_raw_credential_fields(jsonb) to service_role;
-- Stable customer-owned agent identity, consented preference memory, and
-- resumable recommendation-only tasks. All access is through server RPCs.

create table if not exists public.customer_agents (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_id text not null references public.customers(id),
  status text not null default 'active' check (status in ('active','disabled')),
  brain_revision bigint not null default 0 check (brain_revision >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (org_id, customer_id),
  unique (id, org_id, customer_id)
);

create table if not exists public.agent_memory_consents (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_agent_id uuid not null,
  customer_id text not null,
  purpose text not null check (purpose = 'recommendations'),
  granted_by text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by text,
  scrubbed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id),
  unique (id, customer_agent_id, org_id, customer_id)
);

create index if not exists agent_memory_consents_scope_idx
  on public.agent_memory_consents(org_id, customer_agent_id, created_at desc);

create table if not exists public.customer_agent_receipts (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_agent_id uuid not null,
  customer_id text not null,
  memory_consent_id uuid not null,
  kind text not null check (kind = 'customer_confirmation'),
  action text not null check (action = 'memory_saved'),
  status text not null check (status = 'persisted'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id),
  foreign key (memory_consent_id, customer_agent_id, org_id, customer_id)
    references public.agent_memory_consents(id, customer_agent_id, org_id, customer_id),
  unique (id, customer_agent_id, org_id, customer_id, memory_consent_id)
);

create table if not exists public.agent_memories (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_agent_id uuid not null,
  customer_id text not null,
  memory_consent_id uuid not null,
  memory_key text not null check (memory_key in ('preferred_styles','preferred_colors')),
  value_json jsonb not null check (jsonb_typeof(value_json) = 'array' and jsonb_array_length(value_json) <= 8),
  revision integer not null check (revision > 0),
  status text not null default 'active' check (status in ('active','superseded','revoked','expired')),
  supersedes_id uuid,
  source_type text not null default 'customer_confirmation' check (source_type = 'customer_confirmation'),
  source_actor_id text not null,
  source_receipt_id uuid not null unique,
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id),
  foreign key (memory_consent_id, customer_agent_id, org_id, customer_id)
    references public.agent_memory_consents(id, customer_agent_id, org_id, customer_id),
  foreign key (source_receipt_id, customer_agent_id, org_id, customer_id, memory_consent_id)
    references public.customer_agent_receipts(id, customer_agent_id, org_id, customer_id, memory_consent_id),
  unique (customer_agent_id, memory_key, revision),
  unique (id, customer_agent_id, memory_key),
  foreign key (supersedes_id, customer_agent_id, memory_key)
    references public.agent_memories(id, customer_agent_id, memory_key)
);

create unique index if not exists agent_memories_one_active_key_idx
  on public.agent_memories(customer_agent_id, memory_key) where status = 'active';
create index if not exists agent_memories_consent_idx
  on public.agent_memories(org_id, customer_agent_id, memory_consent_id, status);

create table if not exists public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_agent_id uuid not null,
  customer_id text not null,
  kind text not null check (kind = 'prepare_recommendations'),
  state text not null default 'queued' check (state in ('queued','running','input_required','canceled')),
  version integer not null default 0 check (version >= 0),
  brain_revision bigint not null default 0 check (brain_revision >= 0),
  memory_consent_id uuid,
  checkpoint_json jsonb not null check (jsonb_typeof(checkpoint_json) = 'object'),
  receipt_json jsonb not null check (jsonb_typeof(receipt_json) = 'object'),
  idempotency_key text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id),
  foreign key (memory_consent_id, customer_agent_id, org_id, customer_id)
    references public.agent_memory_consents(id, customer_agent_id, org_id, customer_id),
  unique (org_id, customer_agent_id, idempotency_key)
);

create index if not exists agent_tasks_customer_state_idx
  on public.agent_tasks(org_id, customer_agent_id, state, created_at desc);

alter table public.customer_agents enable row level security;
alter table public.agent_memory_consents enable row level security;
alter table public.customer_agent_receipts enable row level security;
alter table public.agent_memories enable row level security;
alter table public.agent_tasks enable row level security;

revoke all on table public.customer_agents, public.agent_memory_consents, public.customer_agent_receipts,
  public.agent_memories, public.agent_tasks from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.customer_agents, public.agent_memory_consents, public.customer_agent_receipts,
      public.agent_memories, public.agent_tasks from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.customer_agents, public.agent_memory_consents, public.customer_agent_receipts,
      public.agent_memories, public.agent_tasks from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema public to service_role;
    grant all on table public.customer_agents, public.agent_memory_consents, public.customer_agent_receipts,
      public.agent_memories, public.agent_tasks to service_role;
  end if;
end $$;

revoke update, delete on table public.customer_agent_receipts from service_role;

do $policy$ begin if not exists(select 1 from pg_policies where schemaname='public' and tablename='customer_agents' and policyname='customer_agents_service_role') then create policy customer_agents_service_role on public.customer_agents
  for all to service_role using (true) with check (true); end if;end $policy$;
do $policy$ begin if not exists(select 1 from pg_policies where schemaname='public' and tablename='agent_memory_consents' and policyname='agent_memory_consents_service_role') then create policy agent_memory_consents_service_role on public.agent_memory_consents
  for all to service_role using (true) with check (true); end if;end $policy$;
do $policy$ begin if not exists(select 1 from pg_policies where schemaname='public' and tablename='customer_agent_receipts' and policyname='customer_agent_receipts_service_role') then create policy customer_agent_receipts_service_role on public.customer_agent_receipts
  for all to service_role using (true) with check (true); end if;end $policy$;
do $policy$ begin if not exists(select 1 from pg_policies where schemaname='public' and tablename='agent_memories' and policyname='agent_memories_service_role') then create policy agent_memories_service_role on public.agent_memories
  for all to service_role using (true) with check (true); end if;end $policy$;
do $policy$ begin if not exists(select 1 from pg_policies where schemaname='public' and tablename='agent_tasks' and policyname='agent_tasks_service_role') then create policy agent_tasks_service_role on public.agent_tasks
  for all to service_role using (true) with check (true); end if;end $policy$;

comment on table public.customer_agents is
  'One stable, server-derived personal agent identity per tenant customer.';
comment on table public.agent_memory_consents is
  'Explicit, expiring customer permission for recommendation preference memory.';
comment on table public.customer_agent_receipts is
  'Append-only non-commerce receipts for customer-confirmed agent memory writes; preference values are excluded.';
comment on table public.agent_memories is
  'Versioned customer-confirmed preference memories with source provenance; revoked values are scrubbed.';
comment on table public.agent_tasks is
  'Resumable recommendation-only customer agent tasks; checkpoints never authorize purchases.';

create or replace function public.ambassadors_invalidate_customer_agent_tasks(
  p_org text,
  p_agent uuid,
  p_brain_revision bigint,
  p_memory_consent_id uuid,
  p_reason text
) returns integer
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_task public.agent_tasks%rowtype;
  v_receipt jsonb;
  v_response jsonb;
  v_count integer := 0;
begin
  for v_task in
    select t.* from public.agent_tasks t
     where t.org_id = p_org and t.customer_agent_id = p_agent and t.state <> 'canceled'
       and (t.brain_revision <> p_brain_revision or t.memory_consent_id is distinct from p_memory_consent_id)
     for update
  loop
    update public.agent_tasks set state = 'queued', version = version + 1,
      brain_revision = p_brain_revision, memory_consent_id = p_memory_consent_id,
      checkpoint_json = jsonb_build_object('step','queued','brainRevision',p_brain_revision,'memoryConsentId',p_memory_consent_id),
      updated_at = clock_timestamp()
     where id = v_task.id returning * into v_task;
    v_receipt := jsonb_build_object(
      'id', gen_random_uuid(), 'taskId', v_task.id, 'kind', 'customer_agent_task',
      'action', 'invalidated', 'status', 'persisted', 'createdAt', clock_timestamp()
    );
    update public.agent_tasks set receipt_json = v_receipt where id = v_task.id returning * into v_task;
    v_response := jsonb_build_object(
      'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
      'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
      'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
      'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
      'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
    );
    update public.mutation_receipts mr set response_json = v_response
     where mr.org_id = p_org
       and mr.action in ('agent_task_create:' || v_task.customer_id, 'agent_task_advance:' || v_task.customer_id)
       and mr.response_json->>'id' = v_task.id::text;
    perform public.ambassadors_emit_event(
      p_org, null, 'customer_agent_task_invalidated', 'customer', 'ok', 'prepare_recommendations', null, null,
      'A recommendation task checkpoint was reset after customer memory changed.',
      jsonb_build_object('customerAgentId', p_agent, 'customerId', v_task.customer_id,
        'taskId', v_task.id, 'state', 'queued', 'step', 'queued', 'version', v_task.version,
        'brainRevision', p_brain_revision, 'reason', p_reason, 'receiptId', v_receipt->>'id')
    );
    v_count := v_count + 1;
  end loop;
  for v_task in
    select t.* from public.agent_tasks t
     where t.org_id = p_org and t.customer_agent_id = p_agent and t.state = 'canceled'
     for update
  loop
    v_response := jsonb_build_object(
      'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
      'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
      'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
      'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
      'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
    );
    update public.mutation_receipts mr set response_json = v_response
     where mr.org_id = p_org
       and mr.action in ('agent_task_create:' || v_task.customer_id, 'agent_task_advance:' || v_task.customer_id)
       and mr.response_json->>'id' = v_task.id::text;
  end loop;
  update public.mutation_receipts mr
     set response_json = jsonb_set(mr.response_json, '{brainRevision}', to_jsonb(p_brain_revision), true)
   where mr.org_id = p_org and mr.action like 'customer_agent_bootstrap:%'
     and mr.response_json->>'id' = p_agent::text;
  return v_count;
end;
$$;

create or replace function public.ambassadors_scrub_expired_customer_agent_memory(
  p_org text,
  p_agent uuid
) returns integer
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent public.customer_agents%rowtype;
  v_consent public.agent_memory_consents%rowtype;
  v_consent_id uuid;
  v_expired_count integer := 0;
  v_scrubbed_count integer := 0;
  v_scrubbed integer;
begin
  select a.* into v_agent from public.customer_agents a where a.id = p_agent and a.org_id = p_org;
  if not found then return 0; end if;
  for v_consent in
    select c.* from public.agent_memory_consents c
     where c.org_id = p_org and c.customer_agent_id = p_agent
       and c.revoked_at is null and c.expires_at <= clock_timestamp() and c.scrubbed_at is null
     for update
  loop
    update public.agent_memories set value_json = '[]'::jsonb, status = 'expired'
     where memory_consent_id = v_consent.id and customer_agent_id = p_agent
       and status <> 'revoked';
    get diagnostics v_scrubbed = row_count;
    v_scrubbed_count := v_scrubbed_count + v_scrubbed;
    update public.mutation_receipts mr set response_json = mr.response_json - 'value'
     where mr.org_id = p_org and mr.action = 'agent_memory_save:' || v_consent.customer_id
       and mr.response_json->>'id' in (
         select m.id::text from public.agent_memories m where m.memory_consent_id = v_consent.id
       );
    update public.agent_memory_consents set scrubbed_at = clock_timestamp() where id = v_consent.id;
    v_expired_count := v_expired_count + 1;
  end loop;
  if v_expired_count > 0 then
    update public.customer_agents set brain_revision = brain_revision + 1, updated_at = clock_timestamp()
     where id = p_agent and org_id = p_org returning * into v_agent;
    select c.id into v_consent_id from public.agent_memory_consents c
     where c.org_id = p_org and c.customer_agent_id = p_agent and c.purpose = 'recommendations'
       and c.revoked_at is null and c.expires_at > clock_timestamp()
     order by c.created_at desc, c.id desc limit 1;
    perform public.ambassadors_invalidate_customer_agent_tasks(
      p_org, p_agent, v_agent.brain_revision, v_consent_id, 'consent_expired'
    );
    perform public.ambassadors_emit_event(
      p_org, null, 'agent_memory_consent_expired', 'brand_agent', 'ok', 'expire_recommendation_memory_consent', null, null,
      'Expired recommendation memory was scrubbed and related task checkpoints were reset.',
      jsonb_build_object('customerAgentId', p_agent, 'expiredConsentCount', v_expired_count,
        'scrubbedMemoryCount', v_scrubbed_count, 'brainRevision', v_agent.brain_revision)
    );
  end if;
  return v_scrubbed_count;
end;
$$;

create or replace function public.ambassadors_resolve_customer_agent(
  p_org text,
  p_customer text
) returns uuid
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_customer), '') = '' then
    raise exception using message = 'UNAUTHORIZED', detail = 'A scoped customer agent is required.';
  end if;
  if not exists (
    select 1 from public.customers c
     where c.org_id = p_org and c.id = p_customer and c.consented
     for share
  ) then
    raise exception using message = 'UNAUTHORIZED', detail = 'This demo customer profile is not available for agent access.';
  end if;

  insert into public.customer_agents(org_id, customer_id)
  values (p_org, p_customer)
  on conflict (org_id, customer_id) do nothing
  returning id into v_agent_id;

  if v_agent_id is null then
    select a.id into v_agent_id from public.customer_agents a
     where a.org_id = p_org and a.customer_id = p_customer and a.status = 'active';
  else
    perform public.ambassadors_emit_event(
      p_org, null, 'customer_agent_created', 'customer', 'ok', 'customer_agent_bootstrap', null, null,
      'A customer-scoped personal agent identity was initialized.',
      jsonb_build_object('customerAgentId', v_agent_id, 'customerId', p_customer)
    );
  end if;
  if v_agent_id is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer agent is unavailable.';
  end if;
  return v_agent_id;
end;
$$;

create or replace function public.ambassadors_bootstrap_customer_agent(
  p_org text,
  p_actor text,
  p_key text
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_request jsonb;
  v_response jsonb;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = ''
     or length(coalesce(p_key, '')) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A customer and idempotency key are required.';
  end if;
  v_request := jsonb_build_object('customerId', p_actor);
  v_response := public.ambassadors_mutation_replay(p_org, 'customer_agent_bootstrap:' || p_actor, p_key, v_request);
  if v_response is not null then return v_response; end if;

  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_response := jsonb_build_object(
    'id', v_agent.id, 'customerId', v_agent.customer_id, 'status', v_agent.status,
    'createdAt', v_agent.created_at, 'brainRevision', v_agent.brain_revision
  );
  perform public.ambassadors_save_mutation(p_org, 'customer_agent_bootstrap:' || p_actor, p_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_get_customer_agent_brain(
  p_org text,
  p_actor text
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent public.agent_memory_consents%rowtype;
  v_memories jsonb := '[]'::jsonb;
begin
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a
   where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  select c.* into v_consent from public.agent_memory_consents c
   where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
     and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
   order by c.created_at desc, c.id desc limit 1;
  if found then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'key', m.memory_key, 'value', m.value_json, 'revision', m.revision,
      'agentId', m.customer_agent_id, 'consentId', m.memory_consent_id,
      'provenance', jsonb_build_object('kind', m.source_type, 'actorId', m.source_actor_id, 'receiptId', m.source_receipt_id),
      'supersedesId', m.supersedes_id,
      'createdAt', m.created_at
    ) order by m.memory_key), '[]'::jsonb)
      into v_memories from public.agent_memories m
     where m.org_id = p_org and m.customer_agent_id = v_agent.id and m.customer_id = p_actor
       and m.memory_consent_id = v_consent.id and m.status = 'active';
  end if;
  return jsonb_build_object(
    'agent', jsonb_build_object(
      'id', v_agent.id, 'customerId', v_agent.customer_id, 'status', v_agent.status,
      'createdAt', v_agent.created_at, 'brainRevision', v_agent.brain_revision
    ),
    'memoryConsentId', case when v_consent.id is null then null else v_consent.id end,
    'memoryConsentExpiresAt', case when v_consent.id is null then null else v_consent.expires_at end,
    'memories', v_memories
  );
end;
$$;

create or replace function public.ambassadors_grant_memory_consent(
  p_org text,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_seconds integer;
  v_key text := p_payload->>'idempotencyKey';
  v_request jsonb;
  v_response jsonb;
  v_consent public.agent_memory_consents%rowtype;
  v_previous public.agent_memory_consents%rowtype;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = ''
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['purpose','expiresInSeconds','idempotencyKey']) <> '{}'::jsonb
     or p_payload->>'purpose' is distinct from 'recommendations'
     or jsonb_typeof(p_payload->'expiresInSeconds') is distinct from 'number'
     or coalesce(p_payload->>'expiresInSeconds', '') !~ '^[0-9]{2,8}$'
     or length(coalesce(v_key, '')) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A bounded recommendation memory consent and idempotency key are required.';
  end if;
  v_seconds := (p_payload->>'expiresInSeconds')::integer;
  if v_seconds not between 60 and 2592000 then
    raise exception using message = 'INVALID_INPUT', detail = 'Recommendation memory consent lasts between 60 seconds and 30 days.';
  end if;
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_request := jsonb_build_object('customerId', p_actor, 'purpose', 'recommendations', 'expiresInSeconds', v_seconds);
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_memory_consent_grant:' || p_actor, v_key, v_request);
  if v_response is not null then return v_response; end if;

  for v_previous in
    select c.* from public.agent_memory_consents c
     where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
       and c.purpose = 'recommendations' and c.revoked_at is null
       and c.expires_at > clock_timestamp() and c.scrubbed_at is null
     for update
  loop
    update public.agent_memories set value_json = '[]'::jsonb, status = 'expired'
     where memory_consent_id = v_previous.id and customer_agent_id = v_agent.id
       and status <> 'revoked';
    update public.mutation_receipts mr set response_json = mr.response_json - 'value'
     where mr.org_id = p_org and mr.action = 'agent_memory_save:' || p_actor
       and mr.response_json->>'id' in (
         select m.id::text from public.agent_memories m where m.memory_consent_id = v_previous.id
       );
    update public.agent_memory_consents set expires_at = clock_timestamp(), scrubbed_at = clock_timestamp()
     where id = v_previous.id;
    update public.mutation_receipts mr
       set response_json = jsonb_set(mr.response_json, '{expiresAt}', to_jsonb(c.expires_at), true)
      from public.agent_memory_consents c
     where c.id = v_previous.id and mr.org_id = p_org
       and mr.action = 'agent_memory_consent_grant:' || p_actor
       and mr.response_json->>'id' = v_previous.id::text;
    perform public.ambassadors_emit_event(
      p_org, null, 'agent_memory_consent_superseded', 'customer', 'ok', 'grant_recommendation_memory_consent', null, null,
      'A prior recommendation memory consent was retired when the customer granted new consent.',
      jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor,
        'consentId', v_previous.id, 'reason', 'consent_replaced')
    );
  end loop;

  insert into public.agent_memory_consents(org_id, customer_agent_id, customer_id, purpose, granted_by, expires_at)
  values (p_org, v_agent.id, p_actor, 'recommendations', p_actor, clock_timestamp() + make_interval(secs => v_seconds))
  returning * into v_consent;
  update public.customer_agents set brain_revision = brain_revision + 1, updated_at = clock_timestamp()
   where id = v_agent.id and org_id = p_org returning * into v_agent;
  perform public.ambassadors_invalidate_customer_agent_tasks(p_org, v_agent.id, v_agent.brain_revision, v_consent.id, 'consent_granted');
  v_response := jsonb_build_object(
    'id', v_consent.id, 'agentId', v_agent.id, 'purpose', v_consent.purpose, 'expiresAt', v_consent.expires_at,
    'createdAt', v_consent.created_at, 'brainRevision', v_agent.brain_revision
  );
  perform public.ambassadors_emit_event(
    p_org, null, 'agent_memory_consent_granted', 'customer', 'ok', 'grant_recommendation_memory_consent', null, null,
    'A customer granted time-limited recommendation memory consent.',
    jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor, 'consentId', v_consent.id, 'expiresAt', v_consent.expires_at)
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_memory_consent_grant:' || p_actor, v_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_revoke_memory_consent(
  p_org text,
  p_actor text,
  p_consent_id uuid,
  p_key text
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent public.agent_memory_consents%rowtype;
  v_request jsonb;
  v_response jsonb;
  v_scrubbed integer := 0;
  v_current_id uuid;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = ''
     or p_consent_id is null or length(coalesce(p_key, '')) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A customer, consent, and idempotency key are required.';
  end if;
  -- Revocation must remain available after the customer's product-data consent
  -- is withdrawn, but only for an already-existing customer-owned identity.
  select a.id into v_agent_id
    from public.customer_agents a
    join public.customers c on c.org_id = a.org_id and c.id = a.customer_id
   where a.org_id = p_org and a.customer_id = p_actor
   for share of c;
  if v_agent_id is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'The existing customer agent is unavailable.';
  end if;
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_request := jsonb_build_object('customerId', p_actor, 'consentId', p_consent_id);
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_memory_consent_revoke:' || p_actor, p_key, v_request);
  if v_response is not null then return v_response; end if;
  select c.* into v_consent from public.agent_memory_consents c
   where c.id = p_consent_id and c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Recommendation memory consent was not found.';
  end if;
  if v_consent.revoked_at is null then
    update public.agent_memory_consents set revoked_at = clock_timestamp(), revoked_by = p_actor, scrubbed_at = clock_timestamp()
     where id = v_consent.id;
    update public.agent_memories set value_json = '[]'::jsonb, status = 'revoked', revoked_at = clock_timestamp()
     where memory_consent_id = v_consent.id and customer_agent_id = v_agent.id and status <> 'revoked';
    get diagnostics v_scrubbed = row_count;
    update public.mutation_receipts mr set response_json = mr.response_json - 'value'
     where mr.org_id = p_org and mr.action = 'agent_memory_save:' || p_actor
       and mr.response_json->>'id' in (
         select m.id::text from public.agent_memories m where m.memory_consent_id = v_consent.id
       );
    update public.customer_agents set brain_revision = brain_revision + 1, updated_at = clock_timestamp()
     where id = v_agent.id and org_id = p_org returning * into v_agent;
    select c.id into v_current_id from public.agent_memory_consents c
     where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
       and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
     order by c.created_at desc, c.id desc limit 1;
    perform public.ambassadors_invalidate_customer_agent_tasks(p_org, v_agent.id, v_agent.brain_revision, v_current_id, 'consent_revoked');
  end if;
  v_response := jsonb_build_object(
    'id', v_consent.id, 'agentId', v_agent.id, 'purpose', v_consent.purpose,
    'expiresAt', v_consent.expires_at, 'revokedAt', coalesce(v_consent.revoked_at, clock_timestamp()),
    'revoked', true, 'scrubbedMemoryCount', v_scrubbed,
    'brainRevision', v_agent.brain_revision
  );
  perform public.ambassadors_emit_event(
    p_org, null, 'agent_memory_consent_revoked', 'customer', 'ok', 'revoke_recommendation_memory_consent', null, null,
    'A customer revoked recommendation memory consent and stored values were scrubbed.',
    jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor, 'consentId', v_consent.id, 'scrubbedMemoryCount', v_scrubbed)
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_memory_consent_revoke:' || p_actor, p_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_save_agent_memory(
  p_org text,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent public.agent_memory_consents%rowtype;
  v_memory public.agent_memories%rowtype;
  v_current_id uuid;
  v_supersedes uuid;
  v_value jsonb := p_payload->'value';
  v_key text := p_payload->>'idempotencyKey';
  v_memory_key text := p_payload->>'key';
  v_consent_id uuid;
  v_revision integer;
  v_receipt_id uuid := gen_random_uuid();
  v_request jsonb;
  v_response jsonb;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = ''
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['consentId','key','value','supersedesId','idempotencyKey']) <> '{}'::jsonb
     or length(coalesce(v_key, '')) not between 8 and 160
     or v_memory_key is null or v_memory_key not in ('preferred_styles','preferred_colors')
     or jsonb_typeof(v_value) is distinct from 'array'
     or (case when jsonb_typeof(v_value) = 'array' then jsonb_array_length(v_value) > 8 else true end)
     or jsonb_typeof(p_payload->'consentId') is distinct from 'string'
     or coalesce(p_payload->>'consentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or (p_payload ? 'supersedesId' and p_payload->'supersedesId' <> 'null'::jsonb
       and (jsonb_typeof(p_payload->'supersedesId') is distinct from 'string'
         or coalesce(p_payload->>'supersedesId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) then
    raise exception using message = 'INVALID_INPUT', detail = 'A bounded, typed customer preference memory is required.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_value) e(value) where jsonb_typeof(e.value) is distinct from 'string')
     or exists (select 1 from jsonb_array_elements_text(v_value) e(value) where length(btrim(e.value)) not between 1 and 32 or e.value <> btrim(e.value))
     or (select count(distinct lower(e.value)) from jsonb_array_elements_text(v_value) e(value)) <> jsonb_array_length(v_value) then
    raise exception using message = 'INVALID_INPUT', detail = 'Preference values must be unique, short text items.';
  end if;
  v_consent_id := (p_payload->>'consentId')::uuid;
  if p_payload ? 'supersedesId' and p_payload->'supersedesId' <> 'null'::jsonb then
    v_supersedes := (p_payload->>'supersedesId')::uuid;
  end if;
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_request := jsonb_build_object(
    'customerId', p_actor, 'consentId', v_consent_id, 'key', v_memory_key,
    'value', v_value, 'supersedesId', v_supersedes
  );
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_memory_save:' || p_actor, v_key, v_request);
  if v_response is not null then
    if not (v_response ? 'value') then
      raise exception using message = 'CONSENT_REQUIRED', detail = 'The preference content is no longer available after consent ended.';
    end if;
    return v_response;
  end if;
  select c.* into v_consent from public.agent_memory_consents c
   where c.id = v_consent_id and c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
     and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
   for share;
  if not found then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'An active recommendation memory consent is required.';
  end if;
  if v_consent.id is distinct from (
    select c.id from public.agent_memory_consents c
     where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
       and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
     order by c.created_at desc, c.id desc limit 1
  ) then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'Use the current recommendation memory consent.';
  end if;
  if v_memory_key = 'preferred_styles' and exists (
    select 1 from jsonb_array_elements_text(v_value) e(value)
     where not exists (select 1 from public.products p where p.org_id = p_org and e.value = any(p.tags))
  ) then
    raise exception using message = 'INVALID_INPUT', detail = 'Preference values must use supported product styles.';
  end if;
  if v_memory_key = 'preferred_colors' and exists (
    select 1 from jsonb_array_elements_text(v_value) e(value)
     where not exists (select 1 from public.products p where p.org_id = p_org and p.color = e.value)
  ) then
    raise exception using message = 'INVALID_INPUT', detail = 'Preference values must use supported product colors.';
  end if;

  select m.id into v_current_id from public.agent_memories m
   where m.customer_agent_id = v_agent.id and m.memory_key = v_memory_key and m.status = 'active'
   for update;
  if (v_current_id is null and v_supersedes is not null)
     or (v_current_id is not null and v_supersedes is distinct from v_current_id) then
    raise exception using message = 'CONFLICT', detail = 'The current preference revision changed; reload before correcting it.';
  end if;
  if v_current_id is not null then
    update public.agent_memories set status = 'superseded' where id = v_current_id;
  end if;
  select coalesce(max(m.revision), 0) + 1 into v_revision from public.agent_memories m
   where m.customer_agent_id = v_agent.id and m.memory_key = v_memory_key;
  insert into public.customer_agent_receipts(
    id, org_id, customer_agent_id, customer_id, memory_consent_id, kind, action, status
  ) values (
    v_receipt_id, p_org, v_agent.id, p_actor, v_consent.id, 'customer_confirmation', 'memory_saved', 'persisted'
  );
  insert into public.agent_memories(
    org_id, customer_agent_id, customer_id, memory_consent_id, memory_key, value_json,
    revision, supersedes_id, source_type, source_actor_id, source_receipt_id
  ) values (
    p_org, v_agent.id, p_actor, v_consent.id, v_memory_key, v_value,
    v_revision, v_current_id, 'customer_confirmation', p_actor, v_receipt_id
  ) returning * into v_memory;
  update public.customer_agents set brain_revision = brain_revision + 1, updated_at = clock_timestamp()
   where id = v_agent.id and org_id = p_org returning * into v_agent;
  perform public.ambassadors_invalidate_customer_agent_tasks(p_org, v_agent.id, v_agent.brain_revision, v_consent.id, 'memory_changed');
  v_response := jsonb_build_object(
    'id', v_memory.id, 'agentId', v_memory.customer_agent_id, 'key', v_memory.memory_key,
    'value', v_memory.value_json, 'revision', v_memory.revision, 'consentId', v_memory.memory_consent_id,
    'provenance', jsonb_build_object('kind', v_memory.source_type, 'actorId', p_actor, 'receiptId', v_receipt_id),
    'supersedesId', v_memory.supersedes_id, 'createdAt', v_memory.created_at,
    'brainRevision', v_agent.brain_revision
  );
  perform public.ambassadors_emit_event(
    p_org, null, 'agent_memory_saved', 'customer', 'ok', 'save_customer_confirmed_preference', null, null,
    'A customer confirmed a recommendation preference memory.',
    jsonb_build_object(
      'customerAgentId', v_agent.id, 'customerId', p_actor, 'memoryId', v_memory.id,
      'memoryKey', v_memory_key, 'revision', v_revision, 'sourceReceiptId', v_receipt_id,
      'brainRevision', v_agent.brain_revision
    )
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_memory_save:' || p_actor, v_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_create_agent_task(
  p_org text,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent_id uuid;
  v_key text := p_payload->>'idempotencyKey';
  v_request jsonb;
  v_response jsonb;
  v_task public.agent_tasks%rowtype;
  v_receipt jsonb;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = ''
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['kind','idempotencyKey']) <> '{}'::jsonb
     or p_payload->>'kind' is distinct from 'prepare_recommendations'
     or length(coalesce(v_key, '')) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A recommendation task kind and idempotency key are required.';
  end if;
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_request := jsonb_build_object('customerId', p_actor, 'kind', 'prepare_recommendations');
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_task_create:' || p_actor, v_key, v_request);
  if v_response is not null then return v_response; end if;
  select c.id into v_consent_id from public.agent_memory_consents c
   where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
     and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
   order by c.created_at desc, c.id desc limit 1;
  insert into public.agent_tasks(
    org_id, customer_agent_id, customer_id, kind, state, version, brain_revision,
    memory_consent_id, checkpoint_json, receipt_json, idempotency_key
  ) values (
    p_org, v_agent.id, p_actor, 'prepare_recommendations', 'queued', 0, v_agent.brain_revision,
    v_consent_id, jsonb_build_object('step','queued','brainRevision',v_agent.brain_revision,'memoryConsentId',v_consent_id),
    '{}'::jsonb, v_key
  ) returning * into v_task;
  v_receipt := jsonb_build_object(
    'id', gen_random_uuid(), 'taskId', v_task.id, 'kind', 'customer_agent_task',
    'action', 'created', 'status', 'persisted', 'createdAt', clock_timestamp()
  );
  update public.agent_tasks set receipt_json = v_receipt where id = v_task.id returning * into v_task;
  v_response := jsonb_build_object(
    'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
    'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
    'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
    'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
    'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
  );
  perform public.ambassadors_emit_event(
    p_org, null, 'customer_agent_task_created', 'customer', 'ok', 'prepare_recommendations', null, null,
    'A recommendation-only customer agent task was created.',
    jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor, 'taskId', v_task.id,
      'state', v_task.state, 'step', 'queued', 'version', v_task.version, 'receiptId', v_receipt->>'id')
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_task_create:' || p_actor, v_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_get_agent_task(
  p_org text,
  p_actor text,
  p_task_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent_id uuid;
  v_task public.agent_tasks%rowtype;
begin
  if p_org is distinct from 'northline' or p_task_id is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A scoped recommendation task is required.';
  end if;
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  select c.id into v_consent_id from public.agent_memory_consents c
   where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
     and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
   order by c.created_at desc, c.id desc limit 1;
  select t.* into v_task from public.agent_tasks t
   where t.id = p_task_id and t.org_id = p_org and t.customer_agent_id = v_agent.id and t.customer_id = p_actor
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Recommendation task was not found.';
  end if;
  if v_task.state <> 'canceled'
     and (v_task.brain_revision <> v_agent.brain_revision or v_task.memory_consent_id is distinct from v_consent_id) then
    perform public.ambassadors_invalidate_customer_agent_tasks(p_org, v_agent.id, v_agent.brain_revision, v_consent_id, 'effective_consent_changed');
    select t.* into v_task from public.agent_tasks t
     where t.id = p_task_id and t.org_id = p_org and t.customer_agent_id = v_agent.id and t.customer_id = p_actor;
  end if;
  return jsonb_build_object(
    'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
    'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
    'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
    'checkpoint', v_task.checkpoint_json,
    'stale', false, 'receipt', v_task.receipt_json,
    'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
  );
end;
$$;

create or replace function public.ambassadors_advance_agent_task(
  p_org text,
  p_actor text,
  p_task_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_consent_id uuid;
  v_task public.agent_tasks%rowtype;
  v_key text := p_payload->>'idempotencyKey';
  v_expected_version integer;
  v_expected_brain bigint;
  v_expected_consent_id uuid;
  v_next_state text := p_payload->>'state';
  v_checkpoint jsonb := p_payload->'checkpoint';
  v_proposals jsonb;
  v_step text;
  v_request jsonb;
  v_response jsonb;
  v_receipt jsonb;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = '' or p_task_id is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['expectedVersion','brainRevision','memoryConsentId','state','checkpoint','idempotencyKey']) <> '{}'::jsonb
     or jsonb_typeof(p_payload->'expectedVersion') is distinct from 'number'
     or coalesce(p_payload->>'expectedVersion','') !~ '^[0-9]+$'
     or jsonb_typeof(p_payload->'brainRevision') is distinct from 'number'
     or coalesce(p_payload->>'brainRevision','') !~ '^[0-9]+$'
     or length(coalesce(v_key, '')) not between 8 and 160
     or v_next_state is null or v_next_state not in ('running','input_required')
     or jsonb_typeof(v_checkpoint) is distinct from 'object' then
    raise exception using message = 'INVALID_INPUT', detail = 'A versioned recommendation task checkpoint is required.';
  end if;
  v_expected_version := (p_payload->>'expectedVersion')::integer;
  v_expected_brain := (p_payload->>'brainRevision')::bigint;
  if p_payload->'memoryConsentId' is not null and p_payload->'memoryConsentId' <> 'null'::jsonb then
    if jsonb_typeof(p_payload->'memoryConsentId') is distinct from 'string'
       or coalesce(p_payload->>'memoryConsentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using message = 'INVALID_INPUT', detail = 'The memory consent reference is invalid.';
    end if;
    v_expected_consent_id := (p_payload->>'memoryConsentId')::uuid;
  end if;
  v_step := v_checkpoint->>'step';
  if (v_next_state = 'running' and v_step is distinct from 'profile_loaded')
     or (v_next_state = 'input_required' and v_step is distinct from 'proposals_ready')
     or (v_checkpoint - array['step','brainRevision','memoryConsentId','proposals']) <> '{}'::jsonb
     or v_checkpoint->>'brainRevision' is distinct from v_expected_brain::text
     or (v_checkpoint->'memoryConsentId') is distinct from coalesce(to_jsonb(v_expected_consent_id), 'null'::jsonb) then
    raise exception using message = 'INVALID_INPUT', detail = 'The checkpoint does not match the recommendation task state.';
  end if;
  if v_next_state = 'running' and v_checkpoint ? 'proposals' then
    raise exception using message = 'INVALID_INPUT', detail = 'Profile checkpoints cannot include recommendation data.';
  end if;
  if v_next_state = 'input_required' then
    if jsonb_typeof(v_checkpoint->'proposals') is distinct from 'object'
       or ((v_checkpoint->'proposals') - array['proposals','requiresCustomerApproval','simulated']) <> '{}'::jsonb
       or v_checkpoint->'proposals'->'requiresCustomerApproval' is distinct from 'true'::jsonb
       or v_checkpoint->'proposals'->'simulated' is distinct from 'true'::jsonb
       or jsonb_typeof(v_checkpoint->'proposals'->'proposals') is distinct from 'array' then
      raise exception using message = 'INVALID_INPUT', detail = 'Recommendation proposals are malformed or outside the catalog.';
    end if;
    v_proposals := v_checkpoint->'proposals'->'proposals';
    if jsonb_array_length(v_proposals) > 10 or exists (
      select 1 from jsonb_array_elements(v_proposals) e(item)
       where jsonb_typeof(e.item) is distinct from 'object'
          or (e.item - array['productId','priceCents','rationale']) <> '{}'::jsonb
          or jsonb_typeof(e.item->'productId') is distinct from 'string'
          or jsonb_typeof(e.item->'priceCents') is distinct from 'number'
          or coalesce(e.item->>'priceCents','') !~ '^[0-9]{1,8}$'
          or jsonb_typeof(e.item->'rationale') is distinct from 'string'
          or length(coalesce(e.item->>'rationale','')) > 500
          or not exists (
            select 1 from public.products p
            join public.customers c on c.org_id = p.org_id and c.id = p_actor and c.consented
             where p.org_id = p_org and p.id = e.item->>'productId'
               and p.price_cents = case when coalesce(e.item->>'priceCents','') ~ '^[0-9]{1,8}$'
                 then (e.item->>'priceCents')::integer else -1 end
               and p.price_cents <= c.budget_cents
               and exists (select 1 from public.inventory i where i.org_id = p_org
                 and i.product_id = p.id and i.qty > 0)
          )
    ) then
      raise exception using message = 'INVALID_INPUT', detail = 'Recommendation proposals are malformed or outside the catalog.';
    end if;
  end if;

  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  select c.id into v_consent_id from public.agent_memory_consents c
   where c.org_id = p_org and c.customer_agent_id = v_agent.id and c.customer_id = p_actor
     and c.purpose = 'recommendations' and c.revoked_at is null and c.expires_at > clock_timestamp()
   order by c.created_at desc, c.id desc limit 1;
  v_request := jsonb_build_object('customerId', p_actor, 'taskId', p_task_id, 'expectedVersion', v_expected_version);
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_task_advance:' || p_actor, v_key, v_request);
  if v_response is not null then return v_response; end if;
  select t.* into v_task from public.agent_tasks t
   where t.id = p_task_id and t.org_id = p_org and t.customer_agent_id = v_agent.id and t.customer_id = p_actor
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Recommendation task was not found.';
  end if;
  if v_task.state = 'canceled' then
    raise exception using message = 'CONFLICT', detail = 'A canceled recommendation task cannot be advanced.';
  end if;
  if v_task.brain_revision <> v_agent.brain_revision
     or v_task.memory_consent_id is distinct from v_consent_id
     or v_agent.brain_revision <> v_expected_brain
     or v_consent_id is distinct from v_expected_consent_id then
    perform public.ambassadors_invalidate_customer_agent_tasks(p_org, v_agent.id, v_agent.brain_revision, v_consent_id, 'effective_consent_changed');
    select t.* into v_task from public.agent_tasks t
     where t.id = p_task_id and t.org_id = p_org and t.customer_agent_id = v_agent.id and t.customer_id = p_actor;
    v_response := jsonb_build_object(
      'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
      'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
      'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
      'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
      'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
    );
    perform public.ambassadors_save_mutation(p_org, 'agent_task_advance:' || p_actor, v_key, v_request, v_response);
    return v_response;
  end if;
  if v_task.version <> v_expected_version then
    raise exception using message = 'CONFLICT', detail = 'The recommendation task version changed; reload before continuing.';
  end if;
  if not ((v_task.state = 'queued' and v_next_state = 'running')
       or (v_task.state = 'running' and v_next_state = 'input_required')) then
    raise exception using message = 'CONFLICT', detail = 'The recommendation task cannot advance from its current state.';
  end if;
  update public.agent_tasks set state = v_next_state, version = version + 1,
    brain_revision = v_expected_brain, memory_consent_id = v_expected_consent_id,
    checkpoint_json = v_checkpoint, updated_at = clock_timestamp()
   where id = v_task.id returning * into v_task;
  v_receipt := jsonb_build_object(
    'id', gen_random_uuid(), 'taskId', v_task.id, 'kind', 'customer_agent_task',
    'action', 'checkpoint_advanced', 'status', 'persisted', 'createdAt', clock_timestamp()
  );
  update public.agent_tasks set receipt_json = v_receipt where id = v_task.id returning * into v_task;
  v_response := jsonb_build_object(
    'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
    'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
    'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
    'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
    'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
  );
  perform public.ambassadors_emit_event(
    p_org, null, 'customer_agent_task_checkpointed', 'customer', 'ok', 'prepare_recommendations', null, null,
    'A recommendation-only customer agent task checkpoint was persisted.',
    jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor, 'taskId', v_task.id,
      'state', v_task.state, 'step', v_step, 'version', v_task.version,
      'brainRevision', v_agent.brain_revision, 'receiptId', v_receipt->>'id')
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_task_advance:' || p_actor, v_key, v_request, v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_cancel_agent_task(
  p_org text,
  p_actor text,
  p_task_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_agent public.customer_agents%rowtype;
  v_task public.agent_tasks%rowtype;
  v_key text := p_payload->>'idempotencyKey';
  v_expected_version integer;
  v_request jsonb;
  v_response jsonb;
  v_receipt jsonb;
begin
  if p_org is distinct from 'northline' or coalesce(trim(p_actor), '') = '' or p_task_id is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload - array['expectedVersion','idempotencyKey']) <> '{}'::jsonb
     or jsonb_typeof(p_payload->'expectedVersion') is distinct from 'number'
     or coalesce(p_payload->>'expectedVersion','') !~ '^[0-9]+$'
     or length(coalesce(v_key, '')) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A task version and idempotency key are required.';
  end if;
  v_expected_version := (p_payload->>'expectedVersion')::integer;
  v_agent_id := public.ambassadors_resolve_customer_agent(p_org, p_actor);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org for update;
  perform public.ambassadors_scrub_expired_customer_agent_memory(p_org, v_agent.id);
  select a.* into v_agent from public.customer_agents a where a.id = v_agent_id and a.org_id = p_org;
  v_request := jsonb_build_object('customerId', p_actor, 'taskId', p_task_id, 'expectedVersion', v_expected_version);
  v_response := public.ambassadors_mutation_replay(p_org, 'agent_task_cancel:' || p_actor, v_key, v_request);
  if v_response is not null then return v_response; end if;
  select t.* into v_task from public.agent_tasks t
   where t.id = p_task_id and t.org_id = p_org and t.customer_agent_id = v_agent.id and t.customer_id = p_actor
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Recommendation task was not found.';
  end if;
  if v_task.version <> v_expected_version then
    raise exception using message = 'CONFLICT', detail = 'The recommendation task version changed; reload before canceling.';
  end if;
  if v_task.state = 'canceled' then
    raise exception using message = 'CONFLICT', detail = 'The recommendation task is already canceled.';
  end if;
  update public.agent_tasks set state = 'canceled', version = version + 1,
    checkpoint_json = jsonb_build_object('step','queued','brainRevision',v_task.brain_revision,'memoryConsentId',v_task.memory_consent_id),
    updated_at = clock_timestamp()
   where id = v_task.id returning * into v_task;
  v_receipt := jsonb_build_object(
    'id', gen_random_uuid(), 'taskId', v_task.id, 'kind', 'customer_agent_task',
    'action', 'canceled', 'status', 'persisted', 'createdAt', clock_timestamp()
  );
  update public.agent_tasks set receipt_json = v_receipt where id = v_task.id returning * into v_task;
  perform public.ambassadors_emit_event(
    p_org, null, 'customer_agent_task_canceled', 'customer', 'ok', 'cancel_recommendations', null, null,
    'A customer canceled a recommendation-only task.',
    jsonb_build_object('customerAgentId', v_agent.id, 'customerId', p_actor, 'taskId', v_task.id,
      'state', v_task.state, 'version', v_task.version, 'receiptId', v_receipt->>'id')
  );
  v_response := jsonb_build_object(
    'id', v_task.id, 'agentId', v_task.customer_agent_id, 'customerId', v_task.customer_id,
    'kind', v_task.kind, 'state', v_task.state, 'version', v_task.version,
    'brainRevision', v_task.brain_revision, 'memoryConsentId', v_task.memory_consent_id,
    'checkpoint', v_task.checkpoint_json, 'stale', false, 'receipt', v_task.receipt_json,
    'createdAt', v_task.created_at, 'updatedAt', v_task.updated_at
  );
  perform public.ambassadors_save_mutation(p_org, 'agent_task_cancel:' || p_actor, v_key, v_request, v_response);
  return v_response;
end;
$$;

revoke all on function public.ambassadors_resolve_customer_agent(text,text) from public;
revoke all on function public.ambassadors_invalidate_customer_agent_tasks(text,uuid,bigint,uuid,text) from public;
revoke all on function public.ambassadors_scrub_expired_customer_agent_memory(text,uuid) from public;
revoke all on function public.ambassadors_bootstrap_customer_agent(text,text,text) from public;
revoke all on function public.ambassadors_get_customer_agent_brain(text,text) from public;
revoke all on function public.ambassadors_grant_memory_consent(text,text,jsonb) from public;
revoke all on function public.ambassadors_revoke_memory_consent(text,text,uuid,text) from public;
revoke all on function public.ambassadors_save_agent_memory(text,text,jsonb) from public;
revoke all on function public.ambassadors_create_agent_task(text,text,jsonb) from public;
revoke all on function public.ambassadors_get_agent_task(text,text,uuid) from public;
revoke all on function public.ambassadors_advance_agent_task(text,text,uuid,jsonb) from public;
revoke all on function public.ambassadors_cancel_agent_task(text,text,uuid,jsonb) from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.ambassadors_resolve_customer_agent(text,text),
      public.ambassadors_invalidate_customer_agent_tasks(text,uuid,bigint,uuid,text),
      public.ambassadors_scrub_expired_customer_agent_memory(text,uuid),
      public.ambassadors_bootstrap_customer_agent(text,text,text),
      public.ambassadors_get_customer_agent_brain(text,text),
      public.ambassadors_grant_memory_consent(text,text,jsonb),
      public.ambassadors_revoke_memory_consent(text,text,uuid,text),
      public.ambassadors_save_agent_memory(text,text,jsonb),
      public.ambassadors_create_agent_task(text,text,jsonb),
      public.ambassadors_get_agent_task(text,text,uuid),
      public.ambassadors_advance_agent_task(text,text,uuid,jsonb),
      public.ambassadors_cancel_agent_task(text,text,uuid,jsonb) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.ambassadors_resolve_customer_agent(text,text),
      public.ambassadors_invalidate_customer_agent_tasks(text,uuid,bigint,uuid,text),
      public.ambassadors_scrub_expired_customer_agent_memory(text,uuid),
      public.ambassadors_bootstrap_customer_agent(text,text,text),
      public.ambassadors_get_customer_agent_brain(text,text),
      public.ambassadors_grant_memory_consent(text,text,jsonb),
      public.ambassadors_revoke_memory_consent(text,text,uuid,text),
      public.ambassadors_save_agent_memory(text,text,jsonb),
      public.ambassadors_create_agent_task(text,text,jsonb),
      public.ambassadors_get_agent_task(text,text,uuid),
      public.ambassadors_advance_agent_task(text,text,uuid,jsonb),
      public.ambassadors_cancel_agent_task(text,text,uuid,jsonb) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ambassadors_resolve_customer_agent(text,text),
      public.ambassadors_invalidate_customer_agent_tasks(text,uuid,bigint,uuid,text),
      public.ambassadors_scrub_expired_customer_agent_memory(text,uuid),
      public.ambassadors_bootstrap_customer_agent(text,text,text),
      public.ambassadors_get_customer_agent_brain(text,text),
      public.ambassadors_grant_memory_consent(text,text,jsonb),
      public.ambassadors_revoke_memory_consent(text,text,uuid,text),
      public.ambassadors_save_agent_memory(text,text,jsonb),
      public.ambassadors_create_agent_task(text,text,jsonb),
      public.ambassadors_get_agent_task(text,text,uuid),
      public.ambassadors_advance_agent_task(text,text,uuid,jsonb),
      public.ambassadors_cancel_agent_task(text,text,uuid,jsonb) to service_role;
  end if;
end $$;

-- NOT VALID preserves legacy evidence byte-for-byte while enforcing all new writes.
do $$ begin if not exists(select 1 from pg_constraint where conrelid='public.mutation_receipts'::regclass and conname='mutation_receipts_no_raw_credential_fields') then
 alter table public.mutation_receipts add constraint mutation_receipts_no_raw_credential_fields check(not jsonb_path_exists(response_json,'$.**.token') and not jsonb_path_exists(response_json,'$.**.authorizationToken')) not valid;
end if;end $$;
create or replace function public.ambassadors_mutation_replay(
  p_org text,
  p_action text,
  p_key text,
  p_request jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_fingerprint text;
  v_existing_fingerprint text;
  v_response jsonb;
begin
  if coalesce(trim(p_org), '') = '' or coalesce(trim(p_action), '') = ''
     or coalesce(trim(p_key), '') = '' or p_request is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A tenant, action, idempotency key, and request are required.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org || ':' || p_action || ':' || p_key, 0));
  v_fingerprint := encode(digest(p_request::text, 'sha256'), 'hex');
  select mr.request_fingerprint, mr.response_json
    into v_existing_fingerprint, v_response
    from public.mutation_receipts mr
   where mr.org_id = p_org and mr.action = p_action and mr.idempotency_key = p_key;

  if found then
    if v_existing_fingerprint <> v_fingerprint then
      raise exception using message = 'CONFLICT', detail = 'The idempotency key was already used for a different request.';
    end if;
    if p_action in ('agent_delegation_issue', 'purchase_consent') then
      raise exception using message = 'CONFLICT',
        detail = jsonb_build_object('reason', 'CREDENTIAL_ALREADY_ISSUED', 'receipt', ambassadors_hosted.strip_raw_credential_fields(v_response))::text;
    end if;
    return v_response;
  end if;
  return null;
end;
$$;

create or replace function public.ambassadors_save_mutation(
  p_org text,
  p_action text,
  p_key text,
  p_request jsonb,
  p_response jsonb
) returns void
language plpgsql
security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_fingerprint text;
  v_existing_fingerprint text;
  v_existing_response jsonb;
  v_safe_response jsonb := p_response;
begin
  if coalesce(trim(p_org), '') = '' or coalesce(trim(p_action), '') = ''
     or coalesce(trim(p_key), '') = '' or p_request is null or p_response is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A tenant, action, idempotency key, request, and response are required.';
  end if;

  if p_action in ('agent_delegation_issue', 'purchase_consent') then
    v_safe_response := p_response - 'token' - 'authorizationToken';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org || ':' || p_action || ':' || p_key, 0));
  v_fingerprint := encode(digest(p_request::text, 'sha256'), 'hex');
  select mr.request_fingerprint, mr.response_json
    into v_existing_fingerprint, v_existing_response
    from public.mutation_receipts mr
   where mr.org_id = p_org and mr.action = p_action and mr.idempotency_key = p_key;
  if found then
    if v_existing_fingerprint <> v_fingerprint then
      raise exception using message = 'CONFLICT', detail = 'The idempotency key was already used for a different request.';
    end if;
    if v_existing_response <> v_safe_response then
      raise exception using message = 'CONFLICT', detail = 'The idempotency result does not match the stored response.';
    end if;
    return;
  end if;

  insert into public.mutation_receipts(org_id, action, idempotency_key, request_fingerprint, response_json)
  values (p_org, p_action, p_key, v_fingerprint, v_safe_response);
end;
$$;
