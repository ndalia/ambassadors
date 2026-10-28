do $$
begin
  if current_database() <> 'ambassadors_a2a_scheduler_test' then
    raise exception 'A2A local coordinator fixtures are restricted to ambassadors_a2a_scheduler_test';
  end if;
end
$$;

create schema if not exists a2a_test_support;
drop function if exists a2a_test_support.expire_lease_for_test(uuid, bigint);
revoke all on schema a2a_test_support from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on schema a2a_test_support from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on schema a2a_test_support from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema a2a_test_support to service_role;
  end if;
end $$;

create table if not exists a2a_test_support.authority_fixtures (
  id uuid primary key default gen_random_uuid(),
  org_id text not null check (org_id = 'northline'),
  customer_id text not null references public.customers(id),
  active boolean not null default true,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique (id, org_id, customer_id),
  check ((active and revoked_at is null) or (not active and revoked_at is not null))
);

create table if not exists a2a_test_support.coordinator_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id text not null check (org_id = 'northline'),
  customer_id text not null references public.customers(id),
  customer_agent_id uuid not null,
  authority_id uuid not null,
  task_id text not null,
  context_id text not null,
  message_id_hash text not null check (message_id_hash ~ '^[0-9a-f]{64}$'),
  mode text not null default 'sync' check (mode = 'sync'),
  state text not null default 'ready' check (state in ('ready','leased','retry_wait','completed','stopped')),
  attempt smallint not null default 0 check (attempt between 0 and 3),
  max_attempts smallint not null default 3 check (max_attempts between 1 and 3),
  lease_duration_ms integer not null default 30000 check (lease_duration_ms between 10000 and 60000 and lease_duration_ms % 1000 = 0),
  due_at timestamptz not null,
  deadline_at timestamptz not null,
  queue_revision bigint not null default 0 check (queue_revision >= 0),
  lease_fence bigint not null default 0 check (lease_fence >= 0),
  last_safe_code text check (last_safe_code is null or last_safe_code in (
    'TRANSIENT_PRETERMINAL','COMMIT_UNCERTAIN','STEP_FAILED','UNSUPPORTED_JOB',
    'AUTHORITY_REVOKED','PROFILE_CONSENT_REVOKED','CANCELED','TERMINAL','FENCED',
    'DEADLINE_EXCEEDED'
  )),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (authority_id, org_id, customer_id)
    references a2a_test_support.authority_fixtures(id, org_id, customer_id),
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id),
  foreign key (org_id, customer_agent_id, task_id)
    references public.a2a_task_snapshots(org_id, customer_agent_id, task_id),
  foreign key (org_id, customer_agent_id, message_id_hash)
    references public.a2a_task_messages(org_id, customer_agent_id, message_id_hash),
  unique (org_id, customer_agent_id, task_id, message_id_hash),
  check (attempt <= max_attempts)
);

do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname from pg_constraint
     where conrelid = 'a2a_test_support.coordinator_jobs'::regclass
       and contype = 'c'
       and (pg_get_constraintdef(oid) like '%deadline_at > due_at%'
         or pg_get_constraintdef(oid) like '%deadline_at >= due_at%')
  loop
    execute format('alter table a2a_test_support.coordinator_jobs drop constraint %I', v_constraint.conname);
  end loop;
  alter table a2a_test_support.coordinator_jobs
    drop constraint if exists a2a_local_coordinator_deadline_due_check;
  alter table a2a_test_support.coordinator_jobs
    add constraint a2a_local_coordinator_deadline_due_check check (deadline_at >= due_at);
end;
$$;

create index if not exists coordinator_jobs_due_idx
  on a2a_test_support.coordinator_jobs(org_id, customer_id, due_at, id)
  where state in ('ready','retry_wait','leased');

create table if not exists a2a_test_support.coordinator_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references a2a_test_support.coordinator_jobs(id) on delete cascade,
  queue_revision bigint not null check (queue_revision >= 0),
  attempt smallint not null check (attempt between 0 and 3),
  event_type text not null check (event_type in ('enqueued','claimed','renewed','advanced','deferred','completed','stopped')),
  safe_code text check (safe_code is null or safe_code in (
    'TRANSIENT_PRETERMINAL','COMMIT_UNCERTAIN','STEP_FAILED','UNSUPPORTED_JOB',
    'AUTHORITY_REVOKED','PROFILE_CONSENT_REVOKED','CANCELED','TERMINAL','FENCED',
    'DEADLINE_EXCEEDED'
  )),
  task_version integer check (task_version is null or task_version >= 0),
  lease_fence bigint check (lease_fence is null or lease_fence >= 0),
  created_at timestamptz not null default clock_timestamp(),
  unique (job_id, queue_revision, event_type)
);

create table if not exists a2a_test_support.coordinator_renewals (
  id bigint generated always as identity primary key,
  job_id uuid not null references a2a_test_support.coordinator_jobs(id) on delete cascade,
  queue_revision bigint not null check (queue_revision >= 0),
  lease_fence bigint not null check (lease_fence >= 1),
  previous_expires_at timestamptz not null,
  renewed_expires_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  check (renewed_expires_at <> previous_expires_at)
);

alter table a2a_test_support.authority_fixtures enable row level security;
alter table a2a_test_support.coordinator_jobs enable row level security;
alter table a2a_test_support.coordinator_events enable row level security;
alter table a2a_test_support.coordinator_renewals enable row level security;

revoke all on all tables in schema a2a_test_support from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema a2a_test_support from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on all tables in schema a2a_test_support from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on all tables in schema a2a_test_support to service_role;
    grant usage, select on all sequences in schema a2a_test_support to service_role;
  end if;
end $$;

drop policy if exists authority_fixtures_service_role on a2a_test_support.authority_fixtures;
drop policy if exists coordinator_jobs_service_role on a2a_test_support.coordinator_jobs;
drop policy if exists coordinator_events_service_role on a2a_test_support.coordinator_events;
drop policy if exists coordinator_renewals_service_role on a2a_test_support.coordinator_renewals;

create policy authority_fixtures_service_role on a2a_test_support.authority_fixtures
  for all to service_role using (true) with check (true);
create policy coordinator_jobs_service_role on a2a_test_support.coordinator_jobs
  for all to service_role using (true) with check (true);
create policy coordinator_events_service_role on a2a_test_support.coordinator_events
  for all to service_role using (true) with check (true);
create policy coordinator_renewals_service_role on a2a_test_support.coordinator_renewals
  for all to service_role using (true) with check (true);

create or replace function a2a_test_support.assert_local_database()
returns void
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_database() <> 'ambassadors_a2a_scheduler_test' then
    raise exception using message = 'UNSAFE_DATABASE', detail = 'Local coordinator fixture database mismatch.';
  end if;
end;
$$;

create or replace function a2a_test_support.create_authority(
  p_customer_id text,
  p_expires_at timestamptz
) returns uuid
language plpgsql security invoker
set search_path = public, a2a_test_support, pg_temp
as $$
declare
  v_customer public.customers%rowtype;
  v_id uuid;
begin
  perform a2a_test_support.assert_local_database();
  if p_customer_id not in ('maya','jordan','priya') or p_expires_at is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'A bound local coordinator authority is required.';
  end if;
  select c.* into v_customer from public.customers c
   where c.org_id = 'northline' and c.id = p_customer_id for share;
  if not found or not v_customer.consented then
    raise exception using message = 'PROFILE_CONSENT_REVOKED', detail = 'The local coordinator customer is unavailable.';
  end if;
  insert into a2a_test_support.authority_fixtures(org_id, customer_id, expires_at)
  values ('northline', p_customer_id, p_expires_at)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function a2a_test_support.enqueue_job(
  p_authority_id uuid,
  p_customer_id text,
  p_message_id_hash text,
  p_input jsonb,
  p_due_at_ms bigint,
  p_deadline_at_ms bigint,
  p_lease_duration_ms integer default 30000,
  p_checkpoint_step text default 'queued'
) returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_customer public.customers%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_claim jsonb;
  v_task public.a2a_task_snapshots%rowtype;
  v_message public.a2a_task_messages%rowtype;
  v_job a2a_test_support.coordinator_jobs%rowtype;
begin
  perform a2a_test_support.assert_local_database();
  if p_customer_id not in ('maya','jordan','priya')
     or p_message_id_hash is null or p_message_id_hash !~ '^[0-9a-f]{64}$'
     or p_due_at_ms is null or p_deadline_at_ms is null or p_deadline_at_ms <= p_due_at_ms
     or p_lease_duration_ms is null or p_lease_duration_ms not between 10000 and 60000
     or p_lease_duration_ms % 1000 <> 0
     or p_checkpoint_step not in ('queued','profile_loaded') then
    raise exception using message = 'INVALID_INPUT', detail = 'A bounded local coordinator job is required.';
  end if;

  select c.* into v_customer from public.customers c
   where c.org_id = 'northline' and c.id = p_customer_id for share;
  if not found or not v_customer.consented then
    raise exception using message = 'PROFILE_CONSENT_REVOKED', detail = 'The local coordinator customer is unavailable.';
  end if;
  select a.* into v_authority from a2a_test_support.authority_fixtures a
   where a.id = p_authority_id and a.org_id = 'northline' and a.customer_id = p_customer_id
   for share;
  if not found or not v_authority.active or v_authority.revoked_at is not null
     or v_authority.expires_at <= clock_timestamp() then
    raise exception using message = 'AUTHORITY_REVOKED', detail = 'The local coordinator authority is unavailable.';
  end if;

  v_claim := public.ambassadors_a2a_checkpoint_claim(
    'northline', p_customer_id, 'personal_agent_demo', p_message_id_hash, 'sync',
    p_input, null, null, null, p_lease_duration_ms / 1000
  );
  if v_claim->>'claimState' is distinct from 'claimed'
     or v_claim->>'messageComplete' is distinct from 'false'
     or coalesce(v_claim->>'leaseToken','') = '' then
    raise exception using message = 'CONFLICT', detail = 'A fresh local sync claim could not be created.';
  end if;

  if p_checkpoint_step = 'profile_loaded' then
    v_claim := public.ambassadors_a2a_checkpoint_advance(
      'northline', p_customer_id, 'personal_agent_demo', p_message_id_hash,
      v_claim->'task'->>'id', (v_claim->>'version')::bigint,
      v_claim->>'leaseToken', (v_claim->>'leaseFence')::bigint, 'profile_loaded', null
    );
  end if;

  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = 'northline' and t.customer_id = p_customer_id
     and t.task_id = v_claim->'task'->>'id'
   for update;
  if not found or v_task.job_mode is distinct from 'sync'
     or v_task.checkpoint_step is distinct from p_checkpoint_step then
    raise exception using message = 'CONFLICT', detail = 'The canonical task did not match the local job.';
  end if;
  select m.* into v_message from public.a2a_task_messages m
   where m.org_id = 'northline' and m.customer_agent_id = v_task.customer_agent_id
     and m.message_id_hash = p_message_id_hash;
  if not found or v_message.task_id is distinct from v_task.task_id
     or v_message.request_mode is distinct from 'sync' then
    raise exception using message = 'CONFLICT', detail = 'The canonical message does not match the local task.';
  end if;

  -- The fixture claim only creates the canonical task/message. The queue will
  -- acquire the actual execution lease in take_due_job, so release this setup
  -- lease without persisting its token.
  update public.a2a_task_snapshots t set
    lease_message_id_hash = null,
    lease_token_hash = null,
    lease_expires_at = null,
    lease_fence = t.lease_fence + 1,
    updated_at = clock_timestamp()
   where t.org_id = 'northline' and t.customer_agent_id = v_task.customer_agent_id
     and t.task_id = v_task.task_id
  returning * into v_task;

  insert into a2a_test_support.coordinator_jobs(
    org_id, customer_id, customer_agent_id, authority_id, task_id, context_id,
    message_id_hash, mode, state, attempt, max_attempts, lease_duration_ms,
    due_at, deadline_at, queue_revision, lease_fence
  ) values (
    'northline', p_customer_id, v_task.customer_agent_id, p_authority_id,
    v_task.task_id, v_task.context_id, p_message_id_hash, 'sync', 'ready', 0, 3,
    p_lease_duration_ms, to_timestamp(p_due_at_ms::double precision / 1000),
    to_timestamp(p_deadline_at_ms::double precision / 1000), 1,
    v_task.lease_fence
  ) returning * into v_job;
  insert into a2a_test_support.coordinator_events(
    job_id, queue_revision, attempt, event_type, task_version, lease_fence
  ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'enqueued', v_task.version, v_job.lease_fence);

  return jsonb_build_object(
    'jobId', v_job.id, 'authorityId', v_job.authority_id, 'orgId', v_job.org_id,
    'customerId', v_job.customer_id, 'taskId', v_job.task_id, 'contextId', v_job.context_id,
    'messageIdHash', v_job.message_id_hash, 'deadlineAtMs', p_deadline_at_ms,
    'leaseDurationMs', v_job.lease_duration_ms
  );
end;
$$;

create or replace function a2a_test_support.work_json(p_job_id uuid, p_claim jsonb)
returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, pg_temp
as $$
declare
  v_job a2a_test_support.coordinator_jobs%rowtype;
begin
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = p_job_id;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The local coordinator job is unavailable.';
  end if;
  return jsonb_build_object(
    'jobId', v_job.id,
    'authorityId', v_job.authority_id,
    'orgId', v_job.org_id,
    'customerId', v_job.customer_id,
    'claim', p_claim,
    'queueRevision', v_job.queue_revision,
    'attempt', v_job.attempt,
    'deadlineAtMs', floor(extract(epoch from v_job.deadline_at) * 1000)::bigint,
    'leaseDurationMs', v_job.lease_duration_ms
  );
end;
$$;

create or replace function a2a_test_support.transition_job(
  p_job_id uuid,
  p_state text,
  p_safe_code text,
  p_event_type text,
  p_task_version integer,
  p_lease_fence bigint
) returns void
language plpgsql security invoker
set search_path = a2a_test_support, pg_temp
as $$
declare
  v_job a2a_test_support.coordinator_jobs%rowtype;
begin
  if p_state not in ('completed','stopped','retry_wait','leased')
     or p_event_type not in ('claimed','renewed','advanced','deferred','completed','stopped') then
    raise exception using message = 'INVALID_INPUT', detail = 'A safe coordinator transition is required.';
  end if;
  update a2a_test_support.coordinator_jobs set
    state = p_state,
    queue_revision = queue_revision + 1,
    last_safe_code = p_safe_code,
    lease_fence = coalesce(p_lease_fence, lease_fence),
    updated_at = clock_timestamp()
   where id = p_job_id and state <> 'completed'
  returning * into v_job;
  if not found then
    return;
  end if;
  insert into a2a_test_support.coordinator_events(
    job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
  ) values (
    v_job.id, v_job.queue_revision, v_job.attempt, p_event_type, p_safe_code,
    p_task_version, v_job.lease_fence
  );
end;
$$;

create or replace function a2a_test_support.inspect_job(p_work jsonb, p_now_ms bigint)
returns text
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_job_id uuid;
  v_now timestamptz;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_customer public.customers%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_message public.a2a_task_messages%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
  v_claim jsonb;
  v_token text;
  v_guard text;
  v_terminal_state text;
  v_safe_code text;
begin
  perform a2a_test_support.assert_local_database();
  if jsonb_typeof(p_work) is distinct from 'object' or p_now_ms is null
     or coalesce(p_work->>'jobId','') !~* '^[0-9a-f-]{36}$' then
    return 'fenced';
  end if;
  v_job_id := (p_work->>'jobId')::uuid;
  v_now := to_timestamp(p_now_ms::double precision / 1000);
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id;
  if not found or p_work->>'orgId' is distinct from v_job.org_id
     or p_work->>'customerId' is distinct from v_job.customer_id
     or p_work->>'authorityId' is distinct from v_job.authority_id::text then
    return 'fenced';
  end if;

  select c.* into v_customer from public.customers c
   where c.org_id = v_job.org_id and c.id = v_job.customer_id for share;
  select a.* into v_authority from a2a_test_support.authority_fixtures a
   where a.id = v_job.authority_id and a.org_id = v_job.org_id and a.customer_id = v_job.customer_id for share;
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id for update;
  if not found then return 'fenced'; end if;

  v_claim := p_work->'claim';
  if p_work->>'orgId' is distinct from v_job.org_id
     or p_work->>'customerId' is distinct from v_job.customer_id
     or p_work->>'authorityId' is distinct from v_job.authority_id::text
     or (p_work->>'queueRevision') is distinct from v_job.queue_revision::text
     or (p_work->>'attempt') is distinct from v_job.attempt::text
     or coalesce(v_claim #>> '{task,id}','') is distinct from v_job.task_id
     or coalesce(v_claim #>> '{task,contextId}','') is distinct from v_job.context_id
     or coalesce(v_claim->>'messageIdHash','') is distinct from v_job.message_id_hash then
    return 'fenced';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    v_job.org_id || ':a2a-message:' || v_job.customer_id || ':' || v_job.message_id_hash, 0
  ));

  if v_customer.id is null or not v_customer.consented then
    if v_job.state not in ('completed','stopped') then
      v_safe_code := 'PROFILE_CONSENT_REVOKED';
      perform a2a_test_support.transition_job(v_job.id,'stopped',v_safe_code,'stopped',null,v_job.lease_fence);
    end if;
    return 'profile_consent_revoked';
  end if;
  if v_authority.id is null or not v_authority.active or v_authority.revoked_at is not null
     or v_authority.expires_at <= v_now then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','AUTHORITY_REVOKED','stopped',null,v_job.lease_fence);
    end if;
    return 'authority_revoked';
  end if;
  if v_job.deadline_at <= v_now then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','DEADLINE_EXCEEDED','stopped',null,v_job.lease_fence);
    end if;
    return 'expired';
  end if;

  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id
     and t.task_id = v_job.task_id for update;
  if not found or v_task.customer_id is distinct from v_job.customer_id
     or v_task.context_id is distinct from v_job.context_id
     or v_task.job_mode is distinct from 'sync' then
    perform a2a_test_support.transition_job(v_job.id,'stopped','UNSUPPORTED_JOB','stopped',null,v_job.lease_fence);
    return 'fenced';
  end if;
  select m.* into v_message from public.a2a_task_messages m
   where m.org_id = v_job.org_id and m.customer_agent_id = v_job.customer_agent_id
     and m.task_id = v_job.task_id and m.message_id_hash = v_job.message_id_hash;
  if not found or v_message.request_mode is distinct from 'sync' then
    perform a2a_test_support.transition_job(v_job.id,'stopped','UNSUPPORTED_JOB','stopped',v_task.version,v_task.lease_fence);
    return 'fenced';
  end if;

  if v_task.job_input is null
     or not public.ambassadors_a2a_profile_matches(v_job.org_id, v_job.customer_id, v_task.job_input) then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(
        v_job.id,'stopped','PROFILE_CONSENT_REVOKED','stopped',v_task.version,v_task.lease_fence
      );
    end if;
    return 'profile_consent_revoked';
  end if;

  if v_task.status_state in (3,4,5,7,8) and not v_message.message_complete then
    return 'fenced';
  end if;

  if v_job.state = 'completed' then
    if v_task.status_state not in (3,4,5,7,8) or v_task.checkpoint_step <> 'proposals_ready' then
      return 'fenced';
    end if;
    return 'terminal';
  end if;
  if v_job.state = 'stopped' then
    return case when v_job.last_safe_code = 'CANCELED' then 'canceled' else 'terminal' end;
  end if;
  if v_task.status_state in (3,4,5,7,8) then
    v_terminal_state := case when v_task.checkpoint_step = 'proposals_ready' then 'completed' else 'stopped' end;
    v_safe_code := case when v_task.checkpoint_step = 'proposals_ready' then null
      when v_task.checkpoint_step = 'canceled' then 'CANCELED' else 'TERMINAL' end;
    perform a2a_test_support.transition_job(
      v_job.id, v_terminal_state, v_safe_code,
      case when v_terminal_state = 'completed' then 'completed' else 'stopped' end,
      v_task.version, v_task.lease_fence
    );
    return case when v_task.checkpoint_step = 'canceled' then 'canceled' else 'terminal' end;
  end if;

  v_token := v_claim->>'leaseToken';
  if v_job.state is distinct from 'leased'
     or (v_claim->>'version') is distinct from v_task.version::text
     or (v_claim->>'leaseFence') is distinct from v_task.lease_fence::text
     or v_claim->>'mode' is distinct from 'sync'
     or (v_claim->>'leaseExpiresAt')::timestamptz is distinct from v_task.lease_expires_at
     or coalesce(v_token,'') = ''
     or v_task.lease_message_id_hash is distinct from v_job.message_id_hash
     or v_task.lease_token_hash is distinct from encode(pg_catalog.sha256(pg_catalog.convert_to(v_token,'UTF8')),'hex') then
    return 'fenced';
  end if;
  if v_task.lease_expires_at is null or v_task.lease_expires_at <= v_now then
    return 'expired';
  end if;
  return 'ready';
end;
$$;

create or replace function a2a_test_support.renew_job(p_work jsonb, p_now_ms bigint)
returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_guard text;
  v_job_id uuid;
  v_now timestamptz;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
  v_claim jsonb;
  v_expiry timestamptz;
begin
  perform a2a_test_support.assert_local_database();
  v_guard := a2a_test_support.inspect_job(p_work, p_now_ms);
  if v_guard <> 'ready' then
    raise exception using message = 'GUARD_' || upper(v_guard), detail = 'The local work lease is no longer eligible.';
  end if;
  v_job_id := (p_work->>'jobId')::uuid;
  v_now := to_timestamp(p_now_ms::double precision / 1000);
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id for update;
  select a.* into v_authority from a2a_test_support.authority_fixtures a
   where a.id = v_job.authority_id and a.org_id = v_job.org_id and a.customer_id = v_job.customer_id for share;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id
   for update;
  v_expiry := least(
    v_now + make_interval(secs => v_job.lease_duration_ms / 1000),
    v_job.deadline_at, v_authority.expires_at
  );
  if v_expiry <= v_now or v_expiry <= clock_timestamp() then
    raise exception using message = case when v_authority.expires_at <= v_now then 'GUARD_AUTHORITY_REVOKED' else 'GUARD_EXPIRED' end,
      detail = 'The bounded local lease cannot be renewed.';
  end if;
  if v_expiry = v_task.lease_expires_at then
    v_claim := public.ambassadors_a2a_job_envelope(
      v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
      'claimed', false, p_work->'claim'->>'leaseToken', v_task.lease_fence, v_expiry, v_job.message_id_hash
    );
    return a2a_test_support.work_json(v_job.id, v_claim);
  end if;
  update public.a2a_task_snapshots set lease_expires_at = v_expiry, updated_at = clock_timestamp()
   where org_id = v_job.org_id and customer_agent_id = v_job.customer_agent_id and task_id = v_job.task_id
  returning * into v_task;
  update a2a_test_support.coordinator_jobs set due_at = v_expiry,
    updated_at = clock_timestamp() where id = v_job.id returning * into v_job;
  perform a2a_test_support.transition_job(v_job.id, 'leased', null, 'renewed', v_task.version, v_task.lease_fence);
  insert into a2a_test_support.coordinator_renewals(
    job_id, queue_revision, lease_fence, previous_expires_at, renewed_expires_at
  ) values (
    v_job.id, v_job.queue_revision + 1, v_task.lease_fence,
    (p_work->'claim'->>'leaseExpiresAt')::timestamptz, v_expiry
  );
  v_claim := public.ambassadors_a2a_job_envelope(
    v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
    'claimed', false, p_work->'claim'->>'leaseToken', v_task.lease_fence, v_expiry, v_job.message_id_hash
  );
  return a2a_test_support.work_json(v_job.id, v_claim);
end;
$$;

create or replace function a2a_test_support.advance_job(
  p_work jsonb,
  p_step text,
  p_response jsonb,
  p_now_ms bigint
) returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_guard text;
  v_job_id uuid;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_claim jsonb;
  v_task public.a2a_task_snapshots%rowtype;
  v_state text;
  v_event text;
begin
  perform a2a_test_support.assert_local_database();
  if p_step not in ('profile_loaded','proposals_ready') then
    raise exception using message = 'UNSUPPORTED_JOB', detail = 'Only local sync checkpoints are supported.';
  end if;
  v_guard := a2a_test_support.inspect_job(p_work, p_now_ms);
  if v_guard <> 'ready' then
    raise exception using message = 'GUARD_' || upper(v_guard), detail = 'The local work lease is no longer eligible.';
  end if;
  v_job_id := (p_work->>'jobId')::uuid;
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id for update;
  v_claim := public.ambassadors_a2a_checkpoint_advance(
    v_job.org_id, v_job.customer_id, 'personal_agent_demo', v_job.message_id_hash,
    v_job.task_id, (p_work->'claim'->>'version')::bigint,
    p_work->'claim'->>'leaseToken', (p_work->'claim'->>'leaseFence')::bigint,
    p_step, p_response
  );
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id;
  v_state := case when p_step = 'proposals_ready' then 'completed' else 'leased' end;
  v_event := case when p_step = 'proposals_ready' then 'completed' else 'advanced' end;
  if p_step = 'profile_loaded' then
    update a2a_test_support.coordinator_jobs set due_at = v_task.lease_expires_at,
      updated_at = clock_timestamp() where id = v_job.id returning * into v_job;
  end if;
  perform a2a_test_support.transition_job(v_job.id, v_state, null, v_event, v_task.version, v_task.lease_fence);
  if p_step = 'proposals_ready' then
    select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job.id;
    insert into a2a_test_support.coordinator_events(
      job_id, queue_revision, attempt, event_type, task_version, lease_fence
    ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'advanced', v_task.version, v_task.lease_fence);
  end if;
  return a2a_test_support.work_json(v_job.id, v_claim);
end;
$$;

create or replace function a2a_test_support.reconcile_job(p_work jsonb, p_now_ms bigint)
returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_job_id uuid;
  v_now timestamptz;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_customer public.customers%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
  v_message public.a2a_task_messages%rowtype;
  v_token text;
  v_token_hash text;
  v_old_step text;
  v_old_revision bigint;
  v_old_fence bigint;
  v_old_version integer;
  v_owns_lease boolean := false;
  v_terminal boolean := false;
  v_guard text;
  v_claim jsonb;
begin
  perform a2a_test_support.assert_local_database();
  if jsonb_typeof(p_work) is distinct from 'object' or p_now_ms is null
     or coalesce(p_work->>'jobId','') !~* '^[0-9a-f-]{36}$' then
    return jsonb_build_object('guard','fenced');
  end if;
  v_job_id := (p_work->>'jobId')::uuid;
  v_now := to_timestamp(p_now_ms::double precision / 1000);
  v_old_revision := (p_work->>'queueRevision')::bigint;
  v_old_fence := (p_work->'claim'->>'leaseFence')::bigint;
  v_old_version := (p_work->'claim'->>'version')::integer;
  v_old_step := p_work->'claim'->>'checkpointStep';
  v_token := p_work->'claim'->>'leaseToken';
  v_token_hash := case when coalesce(v_token,'') = '' then null
    else encode(pg_catalog.sha256(pg_catalog.convert_to(v_token,'UTF8')),'hex') end;
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id;
  if not found or p_work->>'orgId' is distinct from v_job.org_id
     or p_work->>'customerId' is distinct from v_job.customer_id
     or p_work->>'authorityId' is distinct from v_job.authority_id::text then
    return jsonb_build_object('guard','fenced');
  end if;

  -- Authorization locks precede queue, message, and canonical task locks.
  select c.* into v_customer from public.customers c
   where c.org_id = v_job.org_id and c.id = v_job.customer_id for share;
  select a.* into v_authority from a2a_test_support.authority_fixtures a
   where a.id = v_job.authority_id and a.org_id = v_job.org_id and a.customer_id = v_job.customer_id for share;
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id for update;
  if not found or p_work->>'orgId' is distinct from v_job.org_id
     or p_work->>'customerId' is distinct from v_job.customer_id
     or p_work->>'authorityId' is distinct from v_job.authority_id::text
     or p_work->'claim'->>'messageIdHash' is distinct from v_job.message_id_hash
     or p_work->'claim' #>> '{task,id}' is distinct from v_job.task_id
     or p_work->'claim' #>> '{task,contextId}' is distinct from v_job.context_id
     or (p_work->>'attempt')::smallint is distinct from v_job.attempt
     or v_old_revision not in (v_job.queue_revision, v_job.queue_revision - 1) then
    return jsonb_build_object('guard','fenced');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    v_job.org_id || ':a2a-message:' || v_job.customer_id || ':' || v_job.message_id_hash, 0
  ));
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id
   for update;
  if not found or v_task.context_id is distinct from v_job.context_id
     or v_task.customer_id is distinct from v_job.customer_id
     or v_task.job_mode is distinct from 'sync' then
    return jsonb_build_object('guard','fenced');
  end if;
  select m.* into v_message from public.a2a_task_messages m
   where m.org_id = v_job.org_id and m.customer_agent_id = v_job.customer_agent_id
     and m.task_id = v_job.task_id and m.message_id_hash = v_job.message_id_hash;
  if not found or v_message.request_mode is distinct from 'sync' then
    return jsonb_build_object('guard','fenced');
  end if;

  if v_customer.id is null or not v_customer.consented then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','PROFILE_CONSENT_REVOKED','stopped',null,v_job.lease_fence);
    end if;
    return jsonb_build_object('guard','profile_consent_revoked');
  end if;
  if v_authority.id is null or not v_authority.active or v_authority.revoked_at is not null
     or v_authority.expires_at <= v_now then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','AUTHORITY_REVOKED','stopped',null,v_job.lease_fence);
    end if;
    return jsonb_build_object('guard','authority_revoked');
  end if;
  if v_job.deadline_at <= v_now then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','DEADLINE_EXCEEDED','stopped',null,v_job.lease_fence);
    end if;
    return jsonb_build_object('guard','expired');
  end if;
  if v_task.job_input is null or not public.ambassadors_a2a_profile_matches(v_job.org_id,v_job.customer_id,v_task.job_input) then
    if v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','PROFILE_CONSENT_REVOKED','stopped',v_task.version,v_task.lease_fence);
    end if;
    return jsonb_build_object('guard','profile_consent_revoked');
  end if;

  if v_task.status_state in (3,4,5,7,8) then
    if v_task.checkpoint_step = 'proposals_ready' and not (
      (v_job.state = 'completed' and v_old_revision = v_job.queue_revision
        and v_old_step = 'proposals_ready' and v_old_fence = v_task.lease_fence
        and v_old_version = v_task.version)
      or (v_job.state in ('leased','completed') and v_old_revision + 1 = v_job.queue_revision
        and p_work->>'attempt' = v_job.attempt::text and v_old_step = 'profile_loaded'
        and v_old_fence + 1 = v_task.lease_fence and v_old_version + 1 = v_task.version)
    ) then
      return jsonb_build_object('guard','fenced');
    end if;
    if v_task.checkpoint_step = 'canceled' and not (
      v_job.state in ('leased','stopped') and v_old_revision in (v_job.queue_revision, v_job.queue_revision - 1)
      and v_old_step in ('queued','profile_loaded') and v_old_fence + 1 = v_task.lease_fence
    ) then
      return jsonb_build_object('guard','fenced');
    end if;
    if v_task.checkpoint_step not in ('proposals_ready','canceled') then
      if v_job.state not in ('completed','stopped') and v_old_revision = v_job.queue_revision then
        perform a2a_test_support.transition_job(v_job.id,'stopped','TERMINAL','stopped',v_task.version,v_task.lease_fence);
      end if;
      return jsonb_build_object('guard','terminal');
    end if;
    if not v_message.message_complete then
      return jsonb_build_object('guard','fenced');
    end if;
    v_terminal := true;
    if v_task.checkpoint_step = 'canceled' and v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','CANCELED','stopped',v_task.version,v_task.lease_fence);
    elsif v_task.checkpoint_step = 'proposals_ready' and v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'completed',null,'completed',v_task.version,v_task.lease_fence);
    elsif v_job.state not in ('completed','stopped') then
      perform a2a_test_support.transition_job(v_job.id,'stopped','TERMINAL','stopped',v_task.version,v_task.lease_fence);
    end if;
    select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = v_job_id;
  else
    if v_job.state in ('completed','stopped') then
      return jsonb_build_object('guard','terminal');
    end if;
    if v_task.job_mode is distinct from 'sync' or v_message.request_mode is distinct from 'sync'
       or v_message.message_complete then
      return jsonb_build_object('guard','fenced');
    end if;
    v_owns_lease := v_job.state = 'leased'
      and v_old_revision = v_job.queue_revision
      and p_work->>'attempt' = v_job.attempt::text
      and v_task.lease_message_id_hash = v_job.message_id_hash
      and coalesce(v_token,'') <> ''
      and v_task.lease_token_hash = v_token_hash
      and v_task.lease_expires_at > v_now
      and v_task.lease_expires_at > clock_timestamp()
      and v_task.lease_fence = v_old_fence
      and v_task.version = v_old_version
      and v_task.checkpoint_step = v_old_step;

    if not v_owns_lease and v_job.state = 'leased'
       and v_old_revision + 1 = v_job.queue_revision
       and p_work->>'attempt' = v_job.attempt::text
       and v_task.job_mode = 'sync' and v_task.checkpoint_step = 'profile_loaded'
       and v_old_step = 'queued' and v_task.version = v_old_version + 1
       and v_task.lease_message_id_hash = v_job.message_id_hash
       and v_task.lease_token_hash = v_token_hash and v_task.lease_fence = v_old_fence
       and v_task.lease_expires_at > v_now and v_task.lease_expires_at > clock_timestamp() then
      v_owns_lease := true;
    end if;

    if not v_owns_lease then
      return jsonb_build_object('guard','fenced');
    end if;
  end if;

  v_claim := public.ambassadors_a2a_job_envelope(
    v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
    case when v_terminal then 'terminal' else 'claimed' end,
    v_message.message_complete or v_terminal,
    case when v_owns_lease and not v_terminal then v_token else null end,
    v_task.lease_fence, case when v_owns_lease and not v_terminal then v_task.lease_expires_at else null end,
    v_job.message_id_hash
  );
  return a2a_test_support.work_json(v_job.id, v_claim);
end;
$$;

create or replace function a2a_test_support.defer_job(
  p_work jsonb,
  p_now_ms bigint,
  p_next_attempt_at_ms bigint,
  p_safe_code text
) returns void
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_guard text;
  v_now timestamptz;
  v_next timestamptz;
  v_minimum_next timestamptz;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
begin
  perform a2a_test_support.assert_local_database();
  if p_safe_code not in ('TRANSIENT_PRETERMINAL','COMMIT_UNCERTAIN') then
    raise exception using message = 'INVALID_INPUT', detail = 'Only a classified preterminal retry can be deferred.';
  end if;
  v_guard := a2a_test_support.inspect_job(p_work, p_now_ms);
  if v_guard <> 'ready' then
    raise exception using message = 'GUARD_' || upper(v_guard), detail = 'The local work lease is no longer eligible.';
  end if;
  v_now := to_timestamp(p_now_ms::double precision / 1000);
  v_next := to_timestamp(p_next_attempt_at_ms::double precision / 1000);
  select j.* into v_job from a2a_test_support.coordinator_jobs j
   where j.id = (p_work->>'jobId')::uuid for update;
  if v_job.attempt >= v_job.max_attempts or v_next <= v_now or v_next >= v_job.deadline_at then
    raise exception using message = 'GUARD_EXPIRED', detail = 'The bounded retry window is exhausted.';
  end if;
  v_minimum_next := v_now + make_interval(secs => (v_job.lease_duration_ms * v_job.attempt) / 1000);
  if v_next < v_minimum_next then
    raise exception using message = 'INVALID_INPUT', detail = 'A deterministic bounded retry delay is required.';
  end if;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id
   for update;
  update public.a2a_task_snapshots set lease_message_id_hash = null,
    lease_token_hash = null, lease_expires_at = null, lease_fence = lease_fence + 1,
    updated_at = clock_timestamp()
   where org_id = v_job.org_id and customer_agent_id = v_job.customer_agent_id and task_id = v_job.task_id
  returning * into v_task;
  update a2a_test_support.coordinator_jobs set due_at = v_next,
    lease_fence = v_task.lease_fence, updated_at = clock_timestamp()
   where id = v_job.id returning * into v_job;
  perform a2a_test_support.transition_job(
    v_job.id, 'retry_wait', p_safe_code, 'deferred', v_task.version, v_task.lease_fence
  );
end;
$$;

create or replace function a2a_test_support.stop_job(
  p_work jsonb,
  p_now_ms bigint,
  p_safe_code text
) returns void
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_guard text;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
begin
  perform a2a_test_support.assert_local_database();
  if p_safe_code is null or p_safe_code not in (
    'TRANSIENT_PRETERMINAL','COMMIT_UNCERTAIN','STEP_FAILED','UNSUPPORTED_JOB',
    'AUTHORITY_REVOKED','PROFILE_CONSENT_REVOKED','CANCELED','TERMINAL','FENCED','DEADLINE_EXCEEDED'
  ) then
    raise exception using message = 'INVALID_INPUT', detail = 'A fixed local stop reason is required.';
  end if;
  v_guard := a2a_test_support.inspect_job(p_work, p_now_ms);
  if coalesce(p_work->>'jobId','') !~* '^[0-9a-f-]{36}$' then
    raise exception using message = 'FENCED', detail = 'The local work association is unavailable.';
  end if;
  select j.* into v_job from a2a_test_support.coordinator_jobs j
   where j.id = (p_work->>'jobId')::uuid for update;
  if not found or p_work->>'orgId' is distinct from v_job.org_id
     or p_work->>'customerId' is distinct from v_job.customer_id
     or p_work->>'authorityId' is distinct from v_job.authority_id::text then
    raise exception using message = 'FENCED', detail = 'The local work association is unavailable.';
  end if;
  if v_job.state = 'completed' then return; end if;
  if v_job.state = 'stopped' then
    if v_job.queue_revision = (p_work->>'queueRevision')::bigint + 1
       and v_job.last_safe_code = p_safe_code then
      return;
    end if;
    if v_job.queue_revision = (p_work->>'queueRevision')::bigint
       and v_job.last_safe_code = p_safe_code then
      return;
    end if;
    raise exception using message = 'GUARD_FENCED', detail = 'The local work lease was replaced.';
  end if;
  if v_guard = 'fenced' then
    raise exception using message = 'GUARD_FENCED', detail = 'The local work lease was replaced.';
  end if;
  if p_work->>'queueRevision' is distinct from v_job.queue_revision::text
     or p_work->>'attempt' is distinct from v_job.attempt::text
     or p_work->'claim'->>'messageIdHash' is distinct from v_job.message_id_hash then
    raise exception using message = 'GUARD_FENCED', detail = 'The local work lease was replaced.';
  end if;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id;
  perform a2a_test_support.transition_job(
    v_job.id, 'stopped', p_safe_code, 'stopped', v_task.version, v_task.lease_fence
  );
end;
$$;

create or replace function a2a_test_support.revoke_authority(p_authority_id uuid)
returns void
language plpgsql security invoker
set search_path = a2a_test_support, pg_temp
as $$
begin
  perform a2a_test_support.assert_local_database();
  update a2a_test_support.authority_fixtures set active = false, revoked_at = clock_timestamp()
   where id = p_authority_id and org_id = 'northline';
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The local authority fixture was not found.';
  end if;
end;
$$;

create or replace function a2a_test_support.set_customer_consent(p_customer_id text, p_consented boolean)
returns void
language plpgsql security invoker
set search_path = public, a2a_test_support, pg_temp
as $$
begin
  perform a2a_test_support.assert_local_database();
  if p_customer_id not in ('maya','jordan','priya') or p_consented is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A scoped local profile fixture is required.';
  end if;
  update public.customers set consented = p_consented
   where org_id = 'northline' and id = p_customer_id;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The local profile fixture was not found.';
  end if;
end;
$$;

create or replace function a2a_test_support.cancel_job(p_job_id uuid)
returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_customer public.customers%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
begin
  perform a2a_test_support.assert_local_database();
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = p_job_id;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The local coordinator job was not found.';
  end if;
  select c.* into v_customer from public.customers c
   where c.org_id = v_job.org_id and c.id = v_job.customer_id for share;
  select a.* into v_authority from a2a_test_support.authority_fixtures a
   where a.id = v_job.authority_id and a.org_id = v_job.org_id and a.customer_id = v_job.customer_id for share;
  select j.* into v_job from a2a_test_support.coordinator_jobs j where j.id = p_job_id for update;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The canonical task was not found.';
  end if;
  if v_task.status_state = 5 then return v_task.snapshot; end if;
  if v_task.status_state in (3,4,7,8) then
    raise exception using message = 'CONFLICT', detail = 'A terminal local task cannot be canceled.';
  end if;
  if v_customer.id is null or v_authority.id is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'The local task authority is unavailable.';
  end if;
  return public.ambassadors_a2a_checkpoint_cancel(v_job.org_id, v_job.customer_id, 'personal_agent_demo', v_job.task_id);
end;
$$;

create or replace function a2a_test_support.read_job(p_job_id uuid)
returns jsonb
language sql stable security invoker
set search_path = public, a2a_test_support, pg_temp
as $$
  select jsonb_build_object(
    'jobId', j.id,
    'state', j.state,
    'attempt', j.attempt,
    'dueAtMs', floor(extract(epoch from j.due_at) * 1000)::bigint,
    'deadlineAtMs', floor(extract(epoch from j.deadline_at) * 1000)::bigint,
    'queueRevision', j.queue_revision,
    'leaseFence', j.lease_fence,
    'taskStatus', t.status_state,
    'checkpointStep', t.checkpoint_step,
    'version', t.version,
    'leaseActive', coalesce(t.lease_expires_at > clock_timestamp(), false),
    'authorityActive', (a.active and a.revoked_at is null and a.expires_at > clock_timestamp()),
    'messageCount', (select count(*) from public.a2a_task_messages m
      where m.org_id = j.org_id and m.customer_agent_id = j.customer_agent_id and m.task_id = j.task_id),
    'a2aRequested', (select count(*) from public.agent_events e
      where e.org_id = j.org_id and e.event_type = 'a2a_requested' and e.redacted_data->>'taskId' = j.task_id),
    'a2aCompleted', (select count(*) from public.agent_events e
      where e.org_id = j.org_id and e.event_type = 'a2a_completed' and e.redacted_data->>'taskId' = j.task_id),
    'a2aExchanges', (select count(*) from public.agent_messages m
      where m.org_id = j.org_id and m.customer_id = j.customer_id
        and m.request_kind = 'a2a_recommend_and_prepare_cart' and m.request_redacted->>'taskId' = j.task_id)
  )
  from a2a_test_support.coordinator_jobs j
  join public.a2a_task_snapshots t on t.org_id = j.org_id
    and t.customer_agent_id = j.customer_agent_id and t.task_id = j.task_id
  join a2a_test_support.authority_fixtures a on a.id = j.authority_id
  where j.id = p_job_id and j.org_id = 'northline'
$$;

create or replace function a2a_test_support.read_events(p_job_id uuid)
returns jsonb
language sql stable security invoker
set search_path = a2a_test_support, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'eventId', e.id, 'eventType', e.event_type, 'safeCode', e.safe_code,
    'queueRevision', e.queue_revision, 'attempt', e.attempt,
    'taskVersion', e.task_version, 'leaseFence', e.lease_fence
  ) order by e.id), '[]'::jsonb)
  from a2a_test_support.coordinator_events e
  where e.job_id = p_job_id
$$;

create or replace function a2a_test_support.renewal_count(p_job_id uuid)
returns integer
language sql stable security invoker
set search_path = a2a_test_support, pg_temp
as $$
  select count(*)::integer from a2a_test_support.coordinator_renewals r where r.job_id = p_job_id
$$;

create or replace function a2a_test_support.purchase_side_effect_counts()
returns jsonb
language sql stable security invoker
set search_path = public, a2a_test_support, pg_temp
as $$
  select jsonb_build_object(
    'orders', (select count(*) from public.orders where org_id = 'northline'),
    'actionReceipts', (select count(*) from public.action_receipts where org_id = 'northline')
  )
$$;

create or replace function a2a_test_support.report_jobs(p_customer_id text, p_now_ms bigint)
returns jsonb
language sql stable security invoker
set search_path = a2a_test_support, pg_temp
as $$
  select jsonb_build_object(
    'ready', count(*) filter (where j.state = 'ready'),
    'leased', count(*) filter (where j.state = 'leased'),
    'retrying', count(*) filter (where j.state = 'retry_wait'),
    'completed', count(*) filter (where j.state = 'completed'),
    'stopped', count(*) filter (where j.state = 'stopped')
  )
  from a2a_test_support.coordinator_jobs j
  where j.org_id = 'northline' and j.customer_id = p_customer_id
$$;

create or replace function a2a_test_support.clear_fixtures()
returns void
language plpgsql security invoker
set search_path = a2a_test_support, pg_temp
as $$
begin
  perform a2a_test_support.assert_local_database();
  delete from a2a_test_support.coordinator_jobs;
  delete from a2a_test_support.authority_fixtures;
end;
$$;

create or replace function a2a_test_support.take_due_jobs(
  p_customer_id text,
  p_now_ms bigint,
  p_limit integer
) returns jsonb
language plpgsql security invoker
set search_path = public, a2a_test_support, extensions, pg_temp
as $$
declare
  v_now timestamptz;
  v_candidate record;
  v_customer public.customers%rowtype;
  v_authority a2a_test_support.authority_fixtures%rowtype;
  v_job a2a_test_support.coordinator_jobs%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
  v_claim jsonb;
  v_result jsonb := '[]'::jsonb;
  v_expiry timestamptz;
  v_safe_code text;
begin
  perform a2a_test_support.assert_local_database();
  if p_customer_id not in ('maya','jordan','priya') or p_now_ms is null
     or p_limit is null or p_limit not between 1 and 100 then
    raise exception using message = 'INVALID_INPUT', detail = 'A bounded local coordinator poll is required.';
  end if;
  v_now := to_timestamp(p_now_ms::double precision / 1000);

  for v_candidate in
    select j.id from a2a_test_support.coordinator_jobs j
     where j.org_id = 'northline' and j.customer_id = p_customer_id
       and j.state in ('ready','retry_wait','leased') and j.due_at <= v_now
     order by j.due_at, j.id limit p_limit * 8
  loop
    exit when jsonb_array_length(v_result) >= p_limit;

    -- Lock in authorization order before the queue and canonical task rows.
    select c.* into v_customer from public.customers c
     where c.org_id = 'northline' and c.id = p_customer_id for share;
    select a.* into v_authority from a2a_test_support.authority_fixtures a
     join a2a_test_support.coordinator_jobs j on j.authority_id = a.id
     where j.id = v_candidate.id and a.org_id = 'northline' and a.customer_id = p_customer_id
     for share of a;
    select j.* into v_job from a2a_test_support.coordinator_jobs j
     where j.id = v_candidate.id
     for update skip locked;
    if not found or v_job.state not in ('ready','retry_wait','leased') or v_job.due_at > v_now then
      continue;
    end if;

    if v_customer.id is null or not v_customer.consented then
      v_safe_code := 'PROFILE_CONSENT_REVOKED';
    elsif v_authority.id is null or not v_authority.active or v_authority.revoked_at is not null
       or v_authority.expires_at <= v_now then
      v_safe_code := 'AUTHORITY_REVOKED';
    elsif v_job.deadline_at <= v_now then
      v_safe_code := 'DEADLINE_EXCEEDED';
    elsif v_job.attempt >= v_job.max_attempts then
      v_safe_code := 'STEP_FAILED';
    else
      v_safe_code := null;
    end if;

    if v_safe_code is not null then
      update a2a_test_support.coordinator_jobs set state = 'stopped',
        queue_revision = queue_revision + 1, last_safe_code = v_safe_code,
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'stopped', v_safe_code, v_job.lease_fence);
      continue;
    end if;

    select t.* into v_task from public.a2a_task_snapshots t
     where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id
       and t.task_id = v_job.task_id;
    if not found or v_task.customer_id is distinct from p_customer_id
       or v_task.context_id is distinct from v_job.context_id
       or v_task.job_mode is distinct from 'sync'
       or not exists (
         select 1 from public.a2a_task_messages m
          where m.org_id = v_job.org_id and m.customer_agent_id = v_job.customer_agent_id
            and m.task_id = v_job.task_id and m.message_id_hash = v_job.message_id_hash
            and m.request_mode = 'sync'
       ) then
      update a2a_test_support.coordinator_jobs set state = 'stopped',
        queue_revision = queue_revision + 1, last_safe_code = 'UNSUPPORTED_JOB',
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'stopped', 'UNSUPPORTED_JOB', v_task.version, v_job.lease_fence);
      continue;
    end if;

    if v_task.status_state in (3,4,5,7,8) then
      select t.* into v_task from public.a2a_task_snapshots t
       where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id
         and t.task_id = v_job.task_id for update;
      if not found or v_task.status_state not in (3,4,5,7,8) then
        continue;
      end if;
      update a2a_test_support.coordinator_jobs set
        state = case when v_task.checkpoint_step = 'proposals_ready' then 'completed' else 'stopped' end,
        queue_revision = queue_revision + 1,
        lease_fence = v_task.lease_fence,
        last_safe_code = case when v_task.checkpoint_step = 'proposals_ready' then null
          when v_task.checkpoint_step = 'canceled' then 'CANCELED' else 'TERMINAL' end,
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt,
        case when v_job.state = 'completed' then 'completed' else 'stopped' end,
        v_job.last_safe_code, v_task.version, v_task.lease_fence);
      continue;
    end if;

    if v_task.checkpoint_step not in ('queued','profile_loaded') or v_task.job_input is null then
      update a2a_test_support.coordinator_jobs set state = 'stopped',
        queue_revision = queue_revision + 1, last_safe_code = 'UNSUPPORTED_JOB',
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'stopped', 'UNSUPPORTED_JOB', v_task.version, v_job.lease_fence);
      continue;
    end if;
    if not public.ambassadors_a2a_profile_matches(v_job.org_id,v_job.customer_id,v_task.job_input) then
      update a2a_test_support.coordinator_jobs set state = 'stopped',
        queue_revision = queue_revision + 1, last_safe_code = 'PROFILE_CONSENT_REVOKED',
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'stopped', 'PROFILE_CONSENT_REVOKED', v_task.version, v_job.lease_fence);
      continue;
    end if;

    if v_task.lease_expires_at is not null and v_task.lease_fence = v_job.lease_fence
       and v_task.lease_expires_at > clock_timestamp()
       and v_task.lease_expires_at <= v_now then
      -- Test-clock expiry is translated only on this bound task. The matching
      -- canonical advisory lock is acquired before touching the task so the
      -- real claim RPC can run next in its normal message/task lock order.
      perform pg_advisory_xact_lock(hashtextextended(
        v_job.org_id || ':a2a-message:' || v_job.customer_id || ':' || v_job.message_id_hash, 0
      ));
      update public.a2a_task_snapshots set lease_expires_at = clock_timestamp() - interval '1 millisecond',
        updated_at = clock_timestamp()
       where org_id = v_job.org_id and customer_agent_id = v_job.customer_agent_id and task_id = v_job.task_id
         and job_mode = 'sync' and checkpoint_step in ('queued','profile_loaded')
         and lease_message_id_hash = v_job.message_id_hash
         and lease_fence = v_job.lease_fence
         and lease_expires_at > clock_timestamp() and lease_expires_at <= v_now
      returning * into v_task;
      if not found then
        select t.* into v_task from public.a2a_task_snapshots t
         where t.org_id = v_job.org_id and t.customer_agent_id = v_job.customer_agent_id and t.task_id = v_job.task_id;
      end if;
    end if;

    if v_task.lease_expires_at > clock_timestamp() then
      update a2a_test_support.coordinator_jobs set due_at = v_task.lease_expires_at,
        updated_at = clock_timestamp() where id = v_job.id;
      continue;
    end if;

    v_claim := public.ambassadors_a2a_checkpoint_claim(
      v_job.org_id, v_job.customer_id, 'personal_agent_demo', v_job.message_id_hash, 'sync',
      v_task.job_input || jsonb_build_object('intent','recommend_and_prepare_cart'),
      null, null, null, v_job.lease_duration_ms / 1000
    );
    if v_claim->>'claimState' in ('terminal','replay')
       or v_claim->>'messageComplete' = 'true' then
      update a2a_test_support.coordinator_jobs set
        state = case when v_claim->>'checkpointStep' = 'proposals_ready' then 'completed' else 'stopped' end,
        queue_revision = queue_revision + 1,
        lease_fence = (v_claim->>'leaseFence')::bigint,
        last_safe_code = case when v_claim->>'checkpointStep' = 'proposals_ready' then null
          when v_claim->>'checkpointStep' = 'canceled' then 'CANCELED' else 'TERMINAL' end,
        updated_at = clock_timestamp()
       where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt,
        case when v_job.state = 'completed' then 'completed' else 'stopped' end,
        v_job.last_safe_code, (v_claim->>'version')::integer, (v_claim->>'leaseFence')::bigint);
      continue;
    end if;
    if v_claim->>'claimState' is distinct from 'claimed'
       or v_claim->>'messageComplete' is distinct from 'false'
       or coalesce(v_claim->>'leaseToken','') = '' then
      update a2a_test_support.coordinator_jobs set due_at = coalesce((v_claim->>'leaseExpiresAt')::timestamptz, v_job.due_at),
        updated_at = clock_timestamp() where id = v_job.id;
      continue;
    end if;

    v_expiry := least(
      v_now + make_interval(secs => v_job.lease_duration_ms / 1000),
      v_job.deadline_at, v_authority.expires_at
    );
    if v_expiry <= clock_timestamp() then
      update public.a2a_task_snapshots set lease_message_id_hash = null, lease_token_hash = null,
        lease_expires_at = null, lease_fence = lease_fence + 1, updated_at = clock_timestamp()
       where org_id = v_job.org_id and customer_agent_id = v_job.customer_agent_id and task_id = v_job.task_id
      returning * into v_task;
      update a2a_test_support.coordinator_jobs set state = 'stopped',
        queue_revision = queue_revision + 1, lease_fence = v_task.lease_fence,
        last_safe_code = case when v_job.deadline_at <= v_now then 'DEADLINE_EXCEEDED' else 'AUTHORITY_REVOKED' end,
        updated_at = clock_timestamp() where id = v_job.id returning * into v_job;
      insert into a2a_test_support.coordinator_events(
        job_id, queue_revision, attempt, event_type, safe_code, task_version, lease_fence
      ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'stopped', v_job.last_safe_code, v_task.version, v_task.lease_fence);
      continue;
    end if;

    update public.a2a_task_snapshots set lease_expires_at = v_expiry, updated_at = clock_timestamp()
     where org_id = v_job.org_id and customer_agent_id = v_job.customer_agent_id and task_id = v_job.task_id
    returning * into v_task;
    v_claim := jsonb_set(v_claim, '{leaseExpiresAt}', to_jsonb(v_expiry), true);
    update a2a_test_support.coordinator_jobs set state = 'leased', attempt = attempt + 1,
      queue_revision = queue_revision + 1, lease_fence = v_task.lease_fence,
      due_at = v_expiry, updated_at = clock_timestamp()
     where id = v_job.id returning * into v_job;
    insert into a2a_test_support.coordinator_events(
      job_id, queue_revision, attempt, event_type, task_version, lease_fence
    ) values (v_job.id, v_job.queue_revision, v_job.attempt, 'claimed', v_task.version, v_task.lease_fence);
    v_result := v_result || jsonb_build_array(a2a_test_support.work_json(v_job.id, v_claim));
  end loop;
  return v_result;
end;
$$;

revoke all on all functions in schema a2a_test_support from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all functions in schema a2a_test_support from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on all functions in schema a2a_test_support from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on all functions in schema a2a_test_support to service_role;
  end if;
end $$;
