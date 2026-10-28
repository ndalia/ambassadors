-- Durable A2A execution checkpoints and message deduplication. These rows are
-- transport-owned and never reuse first-party customer-agent task or memory data.

create or replace function public.ambassadors_a2a_safe_input(p_input jsonb)
returns boolean
language plpgsql immutable security invoker
set search_path = ''
as $$
begin
  if jsonb_typeof(p_input) is distinct from 'object'
     or (p_input - array['budgetCents','preferredStyles']) <> '{}'::jsonb
     or jsonb_typeof(p_input->'budgetCents') is distinct from 'number'
     or coalesce(p_input->>'budgetCents','') !~ '^[1-9][0-9]{0,7}$'
     or jsonb_typeof(p_input->'preferredStyles') is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p_input->'preferredStyles') > 20 then return false; end if;
  if exists (
    select 1 from jsonb_array_elements(p_input->'preferredStyles') e(value)
     where jsonb_typeof(e.value) is distinct from 'string'
        or length(btrim(e.value #>> '{}')) not between 1 and 32
        or (e.value #>> '{}') <> btrim(e.value #>> '{}')
  ) then
    return false;
  end if;
  if (select count(distinct lower(e.value #>> '{}'))
        from jsonb_array_elements(p_input->'preferredStyles') e(value))
       <> jsonb_array_length(p_input->'preferredStyles') then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.ambassadors_a2a_safe_request(p_request jsonb)
returns boolean
language plpgsql immutable security invoker
set search_path = ''
as $$
begin
  if jsonb_typeof(p_request) is distinct from 'object'
     or (p_request - array['intent','budgetCents','preferredStyles']) <> '{}'::jsonb
     or p_request->>'intent' is distinct from 'recommend_and_prepare_cart' then
    return false;
  end if;
  return public.ambassadors_a2a_safe_input(p_request - 'intent');
end;
$$;

create or replace function public.ambassadors_a2a_safe_task_shape(p_task jsonb, p_state integer)
returns boolean
language plpgsql immutable security invoker
set search_path = ''
as $$
declare
  v_artifacts jsonb;
  v_artifact jsonb;
  v_part jsonb;
  v_content jsonb;
  v_response jsonb;
  v_control jsonb;
  v_metadata jsonb;
  v_checkpoint text;
  v_checkpoint_version integer;
  v_proposal_count integer;
begin
  if jsonb_typeof(p_task) is distinct from 'object'
     or (p_task - array['id','contextId','status','artifacts','history','metadata']) <> '{}'::jsonb
     or coalesce(length(p_task->>'id'), 0) not between 1 and 200
     or coalesce(length(p_task->>'contextId'), 0) not between 1 and 200
     or jsonb_typeof(p_task->'status') is distinct from 'object'
     or ((p_task->'status') - array['state','timestamp']) <> '{}'::jsonb
     or p_task->'status'->>'state' is distinct from p_state::text
     or jsonb_typeof(p_task->'status'->'timestamp') is distinct from 'string'
     or coalesce(p_task->>'history', '') <> '[]'
     or jsonb_typeof(p_task->'metadata') is distinct from 'object'
     or (p_task->'metadata') - array['simulated','transportTaskDurability','urn:northline:a2a:checkpoint-control:v1'] <> '{}'::jsonb
     or p_task->'metadata'->'simulated' is distinct from 'true'::jsonb
     or p_task->'metadata'->>'transportTaskDurability' is distinct from 'durable_task_snapshot'
     or jsonb_typeof(p_task->'artifacts') is distinct from 'array' then
    return false;
  end if;

  v_metadata := p_task->'metadata';
  if v_metadata ? 'urn:northline:a2a:checkpoint-control:v1' then
    v_control := v_metadata->'urn:northline:a2a:checkpoint-control:v1';
    if jsonb_typeof(v_control) is distinct from 'object'
       or (v_control - array['checkpoint','checkpointVersion']) <> '{}'::jsonb
       or jsonb_typeof(v_control->'checkpointVersion') is distinct from 'number'
       or coalesce(v_control->>'checkpointVersion','') !~ '^(0|[1-9][0-9]{0,8})$' then
      return false;
    end if;
    v_checkpoint := v_control->>'checkpoint';
    v_checkpoint_version := (v_control->>'checkpointVersion')::integer;
    if not ((p_state = 2 and v_checkpoint is null and v_checkpoint_version = 0)
         or (p_state = 6 and v_checkpoint = 'profile_validation' and v_checkpoint_version = 1)
         or (p_state = 3 and v_checkpoint = 'proposals' and v_checkpoint_version = 2)
         or (p_state in (3,4,5,7) and v_checkpoint is null and v_checkpoint_version in (0,1,2))) then
      return false;
    end if;
  elsif p_state = 6 then
    return false;
  end if;

  v_artifacts := p_task->'artifacts';
  if jsonb_array_length(v_artifacts) > 1 then return false; end if;
  if jsonb_array_length(v_artifacts) = 0 then
    return true;
  end if;
  if p_state <> 3 then return false; end if;

  v_artifact := v_artifacts->0;
  if jsonb_typeof(v_artifact) is distinct from 'object'
     or (v_artifact - array['artifactId','name','description','parts','metadata','extensions']) <> '{}'::jsonb
     or v_artifact->>'artifactId' is distinct from 'recommendation-proposals'
     or v_artifact->>'name' is distinct from 'Personalized product proposals'
     or v_artifact->>'description' is distinct from 'Simulated recommendations that require separate customer approval.'
     or v_artifact->'metadata' <> jsonb_build_object('simulated', true, 'requiresCustomerApproval', true)
     or v_artifact->'extensions' <> '[]'::jsonb
     or jsonb_typeof(v_artifact->'parts') is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(v_artifact->'parts') <> 1 then return false; end if;

  v_part := v_artifact->'parts'->0;
  if jsonb_typeof(v_part) is distinct from 'object'
     or (v_part - array['content','mediaType','filename']) <> '{}'::jsonb
     or v_part->>'mediaType' is distinct from 'application/json'
     or v_part->>'filename' is distinct from ''
     or jsonb_typeof(v_part->'content') is distinct from 'object' then
    return false;
  end if;
  v_content := v_part->'content';
  if (v_content - array['$case','value']) <> '{}'::jsonb
     or v_content->>'$case' is distinct from 'data'
     or jsonb_typeof(v_content->'value') is distinct from 'object' then
    return false;
  end if;
  v_response := v_content->'value';
  if (v_response - array['proposals','requiresCustomerApproval','simulated']) <> '{}'::jsonb
     or jsonb_typeof(v_response->'proposals') is distinct from 'array'
     or v_response->'requiresCustomerApproval' is distinct from 'true'::jsonb
     or v_response->'simulated' is distinct from 'true'::jsonb then
    return false;
  end if;
  v_proposal_count := jsonb_array_length(v_response->'proposals');
  return v_proposal_count <= 3;
end;
$$;

alter table public.a2a_task_snapshots
  drop constraint a2a_task_snapshots_status_state_check;
alter table public.a2a_task_snapshots
  add constraint a2a_task_snapshots_status_state_check check (status_state between 1 and 8),
  add column job_mode text check (job_mode is null or job_mode in ('sync','checkpointed')),
  add column job_input jsonb check (job_input is null or public.ambassadors_a2a_safe_input(job_input)),
  add column checkpoint_step text check (checkpoint_step is null or checkpoint_step in
    ('queued','profile_loaded','proposals_ready','failed','canceled','scrubbed')),
  add column version integer not null default 0 check (version >= 0),
  add column lease_message_id_hash text,
  add column lease_token_hash text,
  add column lease_fence bigint not null default 0 check (lease_fence >= 0),
  add column lease_expires_at timestamptz,
  add constraint a2a_task_snapshots_job_fields_check check (
    (job_mode is null and job_input is null and checkpoint_step is null
      and lease_message_id_hash is null and lease_token_hash is null and lease_expires_at is null)
    or (job_mode is not null and checkpoint_step is not null
      and (checkpoint_step = 'scrubbed' or job_input is not null)
      and ((lease_message_id_hash is null and lease_token_hash is null and lease_expires_at is null)
        or (lease_message_id_hash is not null and lease_token_hash is not null and lease_expires_at is not null
          and lease_message_id_hash ~ '^[0-9a-f]{64}$' and lease_token_hash ~ '^[0-9a-f]{64}$'))
  )),
  add constraint a2a_task_snapshots_checkpoint_metadata_check check (
    (job_mode is null and not (snapshot->'metadata' ? 'urn:northline:a2a:checkpoint-control:v1'))
    or (job_mode = 'sync' and not (snapshot->'metadata' ? 'urn:northline:a2a:checkpoint-control:v1'))
    or coalesce((job_mode = 'checkpointed'
      and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpointVersion' is not distinct from version::text
      and ((checkpoint_step = 'queued' and status_state = 2 and version = 0
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' is null)
        or (checkpoint_step = 'profile_loaded' and status_state = 6 and version = 1
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' = 'profile_validation')
        or (checkpoint_step = 'proposals_ready' and status_state = 3 and version = 2
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' = 'proposals')
        or (checkpoint_step = 'failed' and status_state = 4 and version in (0,1)
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' is null)
        or (checkpoint_step = 'canceled' and status_state = 5 and version in (0,1)
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' is null)
        or (checkpoint_step = 'scrubbed'
          and snapshot->'metadata'->'urn:northline:a2a:checkpoint-control:v1'->>'checkpoint' is null))), false)
  ),
  add constraint a2a_task_snapshots_state_matches_check check (snapshot->'status'->>'state' = status_state::text),
  add constraint a2a_task_snapshots_safe_shape_check check (public.ambassadors_a2a_safe_task_shape(snapshot, status_state));

create index a2a_task_snapshots_jobs_idx
  on public.a2a_task_snapshots(org_id, customer_agent_id, status_timestamp desc, task_id desc)
  where job_mode is not null;

create table public.a2a_task_messages (
  org_id text not null,
  customer_agent_id uuid not null,
  task_id text not null,
  message_id_hash text not null check (message_id_hash ~ '^[0-9a-f]{64}$'),
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  request_mode text not null check (request_mode in ('sync','checkpointed')),
  request_task_id text,
  request_context_id text,
  expected_version bigint check (expected_version is null or expected_version between 0 and 9007199254740991),
  message_complete boolean not null default false,
  last_task_version integer not null default 0 check (last_task_version >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id, customer_agent_id, message_id_hash),
  foreign key (org_id, customer_agent_id, task_id)
    references public.a2a_task_snapshots(org_id, customer_agent_id, task_id) on delete cascade,
  check (request_mode = 'sync' or ((request_task_id is null) = (request_context_id is null))),
  check (request_task_id is null or length(request_task_id) between 1 and 200),
  check (request_context_id is null or length(request_context_id) between 1 and 200)
);

create index a2a_task_messages_task_idx
  on public.a2a_task_messages(org_id, customer_agent_id, task_id, created_at);

alter table public.a2a_task_messages enable row level security;
revoke all on public.a2a_task_messages from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.a2a_task_messages from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.a2a_task_messages from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.a2a_task_messages to service_role;
  end if;
end $$;
create policy a2a_task_messages_service_role
  on public.a2a_task_messages for all to service_role using (true) with check (true);

comment on table public.a2a_task_messages is
  'Minimal per-message A2A deduplication journal. Message IDs and intents are stored only as SHA-256 digests.';
comment on table public.a2a_task_snapshots is
  'Minimized canonical A2A task snapshots for legacy terminal tasks and resumable transport-owned A2A jobs.';

create or replace function public.ambassadors_a2a_validate_job_input(
  p_org text, p_customer text, p_principal text, p_input jsonb
) returns void
language plpgsql security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_customer public.customers%rowtype;
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
     or coalesce(trim(p_customer), '') = '' then
    raise exception using message = 'UNAUTHORIZED', detail = 'The delegated A2A customer scope is unavailable.';
  end if;
  if not public.ambassadors_a2a_safe_input(p_input) then
    raise exception using message = 'INVALID_INPUT', detail = 'A minimized recommendation request is required.';
  end if;
  select c.* into v_customer from public.customers c
   where c.org_id = p_org and c.id = p_customer and c.consented
   for share;
  if not found then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer profile is unavailable for A2A recommendations.';
  end if;
  if (p_input->>'budgetCents')::integer > v_customer.budget_cents
     or exists (
       select 1 from jsonb_array_elements_text(p_input->'preferredStyles') s(value)
        where not (s.value = any(v_customer.preferred_styles))
     ) then
    raise exception using message = 'UNAUTHORIZED', detail = 'The recommendation request exceeds the current customer profile.';
  end if;
end;
$$;

create or replace function public.ambassadors_a2a_profile_matches(
  p_org text, p_customer text, p_input jsonb
) returns boolean
language plpgsql stable security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_customer public.customers%rowtype;
begin
  if not public.ambassadors_a2a_safe_input(p_input) then return false; end if;
  select c.* into v_customer from public.customers c
   where c.org_id = p_org and c.id = p_customer and c.consented;
  if not found or (p_input->>'budgetCents')::integer > v_customer.budget_cents then return false; end if;
  return not exists (
    select 1 from jsonb_array_elements_text(p_input->'preferredStyles') s(value)
     where not (s.value = any(v_customer.preferred_styles))
  );
end;
$$;

create or replace function public.ambassadors_a2a_job_fingerprint(
  p_mode text, p_input jsonb, p_task_id text, p_context_id text, p_expected_version bigint
) returns text
language sql immutable security invoker
set search_path = ''
as $$
  select encode(pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_object(
    'mode', case when p_mode = 'sync' then 'synchronous' else 'checkpointed' end,
    'skill', 'recommend_and_prepare_cart', 'input', p_input - 'intent', 'taskId', p_task_id,
    'contextId', p_context_id, 'expectedVersion', p_expected_version
  )::text, 'UTF8')), 'hex')
$$;

create or replace function public.ambassadors_a2a_proposals_valid(
  p_org text, p_customer text, p_input jsonb, p_response jsonb
) returns boolean
language plpgsql stable security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_budget integer;
  v_proposals jsonb;
begin
  if jsonb_typeof(p_response) is distinct from 'object'
     or (p_response - array['proposals','requiresCustomerApproval','simulated']) <> '{}'::jsonb
     or p_response->'requiresCustomerApproval' is distinct from 'true'::jsonb
     or p_response->'simulated' is distinct from 'true'::jsonb
     or jsonb_typeof(p_response->'proposals') is distinct from 'array' then
    return false;
  end if;
  v_proposals := p_response->'proposals';
  if jsonb_array_length(v_proposals) > 3 then return false; end if;
  select c.budget_cents into v_budget from public.customers c
   where c.org_id = p_org and c.id = p_customer and c.consented;
  if not found then return false; end if;
  if (p_input->>'budgetCents')::integer > v_budget then return false; end if;
  if exists (
    select 1 from jsonb_array_elements(v_proposals) e(item)
     where jsonb_typeof(e.item) is distinct from 'object'
        or (e.item - array['productId','priceCents','rationale']) <> '{}'::jsonb
        or jsonb_typeof(e.item->'productId') is distinct from 'string'
        or coalesce(length(e.item->>'productId'), 0) not between 1 and 100
        or jsonb_typeof(e.item->'priceCents') is distinct from 'number'
        or coalesce(e.item->>'priceCents','') !~ '^[1-9][0-9]{0,7}$'
        or jsonb_typeof(e.item->'rationale') is distinct from 'string'
        or length(coalesce(e.item->>'rationale','')) not between 1 and 300
        or not exists (
          select 1 from public.products p
           where p.org_id = p_org and p.id = e.item->>'productId'
             and p.price_cents = case when coalesce(e.item->>'priceCents','') ~ '^[1-9][0-9]{0,7}$'
               then (e.item->>'priceCents')::integer else -1 end
             and p.price_cents <= (p_input->>'budgetCents')::integer
             and p.price_cents <= v_budget
             and exists (select 1 from public.inventory i
               where i.org_id = p_org and i.product_id = p.id and i.qty > 0)
        )
  ) then return false; end if;
  if (select count(distinct e.item->>'productId') from jsonb_array_elements(v_proposals) e(item))
       <> jsonb_array_length(v_proposals) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.ambassadors_a2a_job_snapshot(
  p_task_id text, p_context_id text, p_state integer, p_timestamp timestamptz,
  p_response jsonb default null, p_checkpoint text default null, p_checkpoint_version integer default null,
  p_checkpointed boolean default false
) returns jsonb
language sql immutable security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_task_id,
    'contextId', p_context_id,
    'status', jsonb_build_object('state', p_state, 'timestamp', p_timestamp),
    'artifacts', case when p_response is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
      'artifactId', 'recommendation-proposals',
      'name', 'Personalized product proposals',
      'description', 'Simulated recommendations that require separate customer approval.',
      'parts', jsonb_build_array(jsonb_build_object(
        'content', jsonb_build_object('$case', 'data', 'value', p_response),
        'mediaType', 'application/json', 'filename', ''
      )),
      'metadata', jsonb_build_object('simulated', true, 'requiresCustomerApproval', true),
      'extensions', '[]'::jsonb
    )) end,
    'history', '[]'::jsonb,
    'metadata', jsonb_build_object('simulated', true, 'transportTaskDurability', 'durable_task_snapshot')
      || case when not p_checkpointed then '{}'::jsonb else jsonb_build_object(
        'urn:northline:a2a:checkpoint-control:v1',
        jsonb_strip_nulls(jsonb_build_object('checkpoint', p_checkpoint, 'checkpointVersion', p_checkpoint_version))
      ) end
  )
$$;

create or replace function public.ambassadors_a2a_job_envelope(
  p_task jsonb, p_version integer, p_step text, p_mode text, p_claim_state text,
  p_message_complete boolean, p_lease_token text, p_lease_fence bigint, p_lease_expires_at timestamptz,
  p_message_id_hash text default null
) returns jsonb
language sql immutable security invoker
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'task', p_task, 'version', p_version, 'checkpointStep', p_step, 'mode', p_mode,
    'claimState', p_claim_state, 'messageComplete', p_message_complete,
    'leaseToken', p_lease_token, 'leaseFence', p_lease_fence, 'leaseExpiresAt', p_lease_expires_at,
    'messageIdHash', p_message_id_hash
  ))
$$;

create or replace function public.ambassadors_a2a_checkpoint_claim(
  p_org text,
  p_customer text,
  p_principal text,
  p_message_id_hash text,
  p_mode text,
  p_input jsonb,
  p_request_task_id text,
  p_request_context_id text,
  p_expected_version bigint,
  p_lease_seconds integer
) returns jsonb
language plpgsql security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_task public.a2a_task_snapshots%rowtype;
  v_message public.a2a_task_messages%rowtype;
  v_fingerprint text;
  v_job_input jsonb;
  v_task_id text;
  v_context_id text;
  v_token text;
  v_token_hash text;
  v_expires_at timestamptz;
  v_claim_state text;
  v_message_complete boolean;
begin
  if p_mode is null or p_mode not in ('sync','checkpointed')
     or p_message_id_hash is null or p_message_id_hash !~ '^[0-9a-f]{64}$'
     or p_lease_seconds is null or p_lease_seconds not between 10 and 60
     or p_expected_version is not null and p_expected_version not between 0 and 9007199254740991
     or p_mode = 'checkpointed' and (p_request_task_id is null) <> (p_request_context_id is null)
     or p_request_task_id is not null and length(p_request_task_id) not between 1 and 200
     or p_request_context_id is not null and length(p_request_context_id) not between 1 and 200 then
    raise exception using message = 'INVALID_INPUT', detail = 'A bounded A2A claim is required.';
  end if;
  if not public.ambassadors_a2a_safe_request(p_input) then
    raise exception using message = 'INVALID_INPUT', detail = 'A minimized recommendation request is required.';
  end if;
  v_job_input := p_input - 'intent';
  if p_request_task_id is null and p_expected_version is not null then
    raise exception using message = 'INVALID_INPUT', detail = 'An expected task version requires a task association.';
  end if;
  if p_mode = 'checkpointed' and p_request_task_id is not null and p_expected_version is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A checkpoint continuation requires its current task version.';
  end if;

  perform public.ambassadors_a2a_validate_job_input(p_org, p_customer, p_principal, v_job_input);
  perform pg_advisory_xact_lock(hashtextextended(p_org || ':a2a-message:' || p_customer || ':' || p_message_id_hash, 0));
  v_fingerprint := public.ambassadors_a2a_job_fingerprint(
    p_mode, p_input, p_request_task_id, p_request_context_id, p_expected_version
  );

  insert into public.customer_agents(org_id, customer_id)
  values (p_org, p_customer) on conflict (org_id, customer_id) do nothing;
  select a.id into v_agent_id from public.customer_agents a
   where a.org_id = p_org and a.customer_id = p_customer;
  if v_agent_id is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'The A2A customer identity is unavailable.';
  end if;

  select m.* into v_message from public.a2a_task_messages m
   where m.org_id = p_org and m.customer_agent_id = v_agent_id and m.message_id_hash = p_message_id_hash
   for update;
  if found then
    if v_message.request_fingerprint is distinct from v_fingerprint then
      raise exception using message = 'CONFLICT', detail = 'The A2A message ID was reused for a different request.';
    end if;
    select t.* into v_task from public.a2a_task_snapshots t
     where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = v_message.task_id
     for update;
    if not found then
      raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.';
    end if;
    if v_task.job_mode is null or v_task.job_mode is distinct from p_mode then
      raise exception using message = 'CONFLICT', detail = 'The A2A task cannot resume with this execution mode.';
    end if;
    if v_task.checkpoint_step = 'scrubbed' or v_task.job_input is null then
      raise exception using message = 'CONFLICT', detail = 'The A2A task was scrubbed after customer consent changed.';
    end if;
    if v_task.job_input is distinct from v_job_input then
      raise exception using message = 'CONFLICT', detail = 'The A2A task intent changed after it was claimed.';
    end if;
    v_task_id := v_task.task_id;
    v_context_id := v_task.context_id;
    if v_message.message_complete or v_task.status_state in (3,4,5,7,8) then
      update public.a2a_task_messages set message_complete = true, last_task_version = v_task.version,
        updated_at = clock_timestamp()
       where org_id = p_org and customer_agent_id = v_agent_id and message_id_hash = p_message_id_hash
       returning * into v_message;
      return public.ambassadors_a2a_job_envelope(
        v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
        'replay', true, null, v_task.lease_fence, null, p_message_id_hash
      );
    end if;
    if v_task.lease_expires_at > clock_timestamp() then
      return public.ambassadors_a2a_job_envelope(
        v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
        'busy', false, null, v_task.lease_fence, v_task.lease_expires_at, p_message_id_hash
      );
    end if;
    v_claim_state := 'claimed';
  else
    if p_request_task_id is not null then
      perform pg_advisory_xact_lock(hashtextextended(p_org || ':a2a-task:' || p_customer || ':' || p_request_task_id, 0));
      select t.* into v_task from public.a2a_task_snapshots t
       where t.org_id = p_org and t.customer_agent_id = v_agent_id
         and t.task_id = p_request_task_id
       for update;
      if found then
        if p_request_context_id is not null and v_task.context_id is distinct from p_request_context_id then
          raise exception using message = 'CONFLICT', detail = 'The A2A task context does not match the saved task.';
        end if;
        if v_task.job_mode is null then
          raise exception using message = 'CONFLICT', detail = 'The A2A task is not a resumable checkpoint job.';
        end if;
        if v_task.job_mode is distinct from p_mode or v_task.job_input is distinct from v_job_input then
          raise exception using message = 'CONFLICT', detail = 'The A2A task intent or mode changed.';
        end if;
        if v_task.checkpoint_step = 'scrubbed' or v_task.job_input is null then
          raise exception using message = 'CONFLICT', detail = 'The A2A task was scrubbed after customer consent changed.';
        end if;
        if v_task.lease_expires_at > clock_timestamp()
           and v_task.lease_message_id_hash is distinct from p_message_id_hash then
          raise exception using message = 'CONFLICT', detail = 'Another A2A message currently holds the task lease.';
        end if;
        if v_task.status_state in (3,4,5,7,8) then
          return public.ambassadors_a2a_job_envelope(
            v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
            'terminal', true, null, v_task.lease_fence, null, p_message_id_hash
          );
        end if;
        if p_expected_version is not null and p_expected_version <> v_task.version then
          raise exception using message = 'CONFLICT', detail = 'The A2A task version changed; reload before resuming.';
        end if;
        if p_mode = 'sync' then
          raise exception using message = 'CONFLICT', detail = 'Synchronous A2A work can resume only with its original message ID.';
        end if;
        v_task_id := v_task.task_id;
        v_context_id := v_task.context_id;
      else
        raise exception using message = 'NOT_FOUND', detail = 'The associated A2A task was not found.';
      end if;
    else
      v_task_id := gen_random_uuid()::text;
      v_context_id := coalesce(p_request_context_id, gen_random_uuid()::text);
    end if;

    if not found or v_task.task_id is null then
      v_task_id := coalesce(v_task_id, gen_random_uuid()::text);
      v_context_id := coalesce(v_context_id, gen_random_uuid()::text);
      insert into public.a2a_task_snapshots(
        org_id, customer_agent_id, customer_id, task_id, context_id, status_state,
        status_timestamp, snapshot, job_mode, job_input, checkpoint_step, version
      ) values (
        p_org, v_agent_id, p_customer, v_task_id, v_context_id, 2,
        clock_timestamp(), public.ambassadors_a2a_job_snapshot(
          v_task_id, v_context_id, 2, clock_timestamp(), null, null, 0, p_mode = 'checkpointed'
        ), p_mode, v_job_input, 'queued', 0
      ) returning * into v_task;
    end if;

    insert into public.a2a_task_messages(
      org_id, customer_agent_id, task_id, message_id_hash, request_fingerprint,
      request_mode, request_task_id, request_context_id, expected_version, message_complete, last_task_version
    ) values (
      p_org, v_agent_id, v_task_id, p_message_id_hash, v_fingerprint,
      p_mode, p_request_task_id, p_request_context_id, p_expected_version, false, v_task.version
    ) returning * into v_message;
    if v_task.lease_expires_at > clock_timestamp() then
      return public.ambassadors_a2a_job_envelope(
        v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
        'busy', false, null, v_task.lease_fence, v_task.lease_expires_at, p_message_id_hash
      );
    end if;
    v_claim_state := 'claimed';
  end if;

  v_token := gen_random_uuid()::text;
  v_token_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex');
  v_expires_at := clock_timestamp() + make_interval(secs => p_lease_seconds);
  update public.a2a_task_snapshots t set
    lease_message_id_hash = p_message_id_hash,
    lease_token_hash = v_token_hash,
    lease_fence = t.lease_fence + 1,
    lease_expires_at = v_expires_at,
    updated_at = clock_timestamp()
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = v_task_id
  returning * into v_task;
  update public.a2a_task_messages set last_task_version = v_task.version, updated_at = clock_timestamp()
   where org_id = p_org and customer_agent_id = v_agent_id and message_id_hash = p_message_id_hash
   returning * into v_message;
  return public.ambassadors_a2a_job_envelope(
    v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
    v_claim_state, v_message.message_complete, v_token, v_task.lease_fence, v_task.lease_expires_at,
    p_message_id_hash
  );
end;
$$;

create or replace function public.ambassadors_a2a_checkpoint_advance(
  p_org text,
  p_customer text,
  p_principal text,
  p_message_id_hash text,
  p_task_id text,
  p_expected_version bigint,
  p_lease_token text,
  p_lease_fence bigint,
  p_step text,
  p_response jsonb default null
) returns jsonb
language plpgsql security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_task public.a2a_task_snapshots%rowtype;
  v_token_hash text;
  v_now timestamptz;
  v_new_state integer;
  v_new_step text;
  v_release_lease boolean;
  v_message_complete boolean;
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
     or coalesce(trim(p_customer), '') = ''
     or p_message_id_hash is null or p_message_id_hash !~ '^[0-9a-f]{64}$'
     or coalesce(length(p_task_id), 0) not between 1 and 200
     or p_expected_version is null or p_expected_version not between 0 and 9007199254740991
     or p_lease_token is null or length(p_lease_token) not between 32 and 64
     or p_lease_fence is null or p_lease_fence < 1
     or p_step is null or p_step not in ('profile_loaded','proposals_ready','failed') then
    raise exception using message = 'INVALID_INPUT', detail = 'A versioned A2A checkpoint is required.';
  end if;

  select a.id into v_agent_id from public.customer_agents a
   where a.org_id = p_org and a.customer_id = p_customer;
  if v_agent_id is null then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.';
  end if;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = p_task_id;
  if not found or v_task.job_mode is null then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A checkpoint task was not found.';
  end if;
  if v_task.job_input is null or v_task.checkpoint_step = 'scrubbed' then
    raise exception using message = 'CONFLICT', detail = 'The A2A task was scrubbed after customer consent changed.';
  end if;
  perform public.ambassadors_a2a_validate_job_input(p_org, p_customer, p_principal, v_task.job_input);
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = p_task_id
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A checkpoint task was not found.';
  end if;
  if v_task.version <> p_expected_version then
    raise exception using message = 'CONFLICT', detail = 'The A2A task version changed; reload before continuing.';
  end if;
  v_token_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(p_lease_token, 'UTF8')), 'hex');
  if v_task.lease_message_id_hash is distinct from p_message_id_hash
     or v_task.lease_token_hash is distinct from v_token_hash
     or v_task.lease_fence <> p_lease_fence
     or v_task.lease_expires_at is null or v_task.lease_expires_at <= clock_timestamp() then
    raise exception using message = 'CONFLICT', detail = 'The A2A execution lease expired or was replaced.';
  end if;
  if v_task.status_state in (3,4,5,7,8) then
    raise exception using message = 'CONFLICT', detail = 'The A2A task is already terminal.';
  end if;

  if p_step = 'profile_loaded' then
    if v_task.checkpoint_step <> 'queued' or p_response is not null then
      raise exception using message = 'CONFLICT', detail = 'The profile checkpoint is no longer available.';
    end if;
    v_new_state := case when v_task.job_mode = 'checkpointed' then 6 else 2 end;
    v_new_step := 'profile_loaded';
    v_release_lease := v_task.job_mode = 'checkpointed';
    v_message_complete := v_release_lease;
  elsif p_step = 'proposals_ready' then
    if v_task.checkpoint_step <> 'profile_loaded'
       or not public.ambassadors_a2a_proposals_valid(p_org, p_customer, v_task.job_input, p_response) then
      raise exception using message = 'INVALID_INPUT', detail = 'The final recommendation proposals are invalid or stale.';
    end if;
    v_new_state := 3;
    v_new_step := 'proposals_ready';
    v_release_lease := true;
    v_message_complete := true;
  else
    if v_task.checkpoint_step not in ('queued','profile_loaded') or p_response is not null then
      raise exception using message = 'CONFLICT', detail = 'The A2A task cannot fail from its current checkpoint.';
    end if;
    v_new_state := 4;
    v_new_step := 'failed';
    v_release_lease := true;
    v_message_complete := true;
  end if;

  if p_step = 'proposals_ready' then
    perform public.ambassadors_record_a2a(
      p_org, p_customer, p_principal, p_task_id,
      v_task.job_input || jsonb_build_object('intent', 'recommend_and_prepare_cart'), p_response
    );
  elsif p_step = 'failed' then
    perform public.ambassadors_emit_event(
      p_org, null, 'a2a_failed', 'personal_agent', 'error', 'recommend_and_prepare_cart', null, null,
      'The A2A recommendation task failed before producing proposals.',
      jsonb_build_object('taskId', p_task_id, 'customerId', p_customer, 'reason', 'execution_failed')
    );
  end if;

  v_now := clock_timestamp();
  update public.a2a_task_snapshots t set
    status_state = v_new_state,
    status_timestamp = v_now,
    snapshot = public.ambassadors_a2a_job_snapshot(
      t.task_id, t.context_id, v_new_state, v_now,
      case when p_step = 'proposals_ready' then p_response else null end,
      case when p_step = 'profile_loaded' and t.job_mode = 'checkpointed' then 'profile_validation'
        when p_step = 'proposals_ready' and t.job_mode = 'checkpointed' then 'proposals'
        else null end,
      case when t.job_mode = 'checkpointed' then t.version + case when p_step in ('profile_loaded','proposals_ready') then 1 else 0 end
        else null end,
      t.job_mode = 'checkpointed'
    ),
    checkpoint_step = v_new_step,
    version = t.version + case when p_step in ('profile_loaded','proposals_ready') then 1 else 0 end,
    lease_message_id_hash = case when v_release_lease then null else t.lease_message_id_hash end,
    lease_token_hash = case when v_release_lease then null else t.lease_token_hash end,
    lease_expires_at = case when v_release_lease then null else t.lease_expires_at end,
    lease_fence = t.lease_fence + case when v_release_lease then 1 else 0 end,
    updated_at = v_now
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = p_task_id
  returning * into v_task;

  if v_message_complete then
    update public.a2a_task_messages set message_complete = true, last_task_version = v_task.version,
      updated_at = v_now
     where org_id = p_org and customer_agent_id = v_agent_id and task_id = p_task_id;
  else
    update public.a2a_task_messages set last_task_version = v_task.version, updated_at = v_now
     where org_id = p_org and customer_agent_id = v_agent_id and message_id_hash = p_message_id_hash;
  end if;

  return public.ambassadors_a2a_job_envelope(
    v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
    'claimed', v_message_complete,
    case when v_release_lease then null else p_lease_token end,
    v_task.lease_fence, v_task.lease_expires_at, p_message_id_hash
  );
end;
$$;

create or replace function public.ambassadors_a2a_checkpoint_cancel(
  p_org text, p_customer text, p_principal text, p_task_id text
) returns jsonb
language plpgsql security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent_id uuid;
  v_customer public.customers%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
     or coalesce(trim(p_customer), '') = '' or coalesce(length(p_task_id), 0) not between 1 and 200 then
    raise exception using message = 'UNAUTHORIZED', detail = 'A scoped A2A task is required.';
  end if;
  select c.* into v_customer from public.customers c
   where c.org_id = p_org and c.id = p_customer
   for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.';
  end if;
  select a.id into v_agent_id from public.customer_agents a
   where a.org_id = p_org and a.customer_id = p_customer;
  if v_agent_id is null then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.';
  end if;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = p_task_id
   for update;
  if not found or v_task.job_mode is null then
    raise exception using message = 'NOT_FOUND', detail = 'The A2A checkpoint task was not found.';
  end if;
  if not v_customer.consented then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer profile is unavailable for A2A cancellation.';
  end if;
  if v_task.status_state = 5 then
    return v_task.snapshot;
  end if;
  if v_task.status_state in (3,4,7,8) then
    raise exception using message = 'CONFLICT', detail = 'The terminal A2A task cannot be canceled.';
  end if;

  v_now := clock_timestamp();
  update public.a2a_task_snapshots t set
    status_state = 5,
    status_timestamp = v_now,
    snapshot = public.ambassadors_a2a_job_snapshot(
      t.task_id, t.context_id, 5, v_now, null, null,
      case when t.job_mode = 'checkpointed' then t.version else null end,
      t.job_mode = 'checkpointed'
    ),
    checkpoint_step = 'canceled',
    lease_message_id_hash = null,
    lease_token_hash = null,
    lease_fence = t.lease_fence + 1,
    lease_expires_at = null,
    updated_at = v_now
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = p_task_id
  returning * into v_task;
  update public.a2a_task_messages set message_complete = true, last_task_version = v_task.version,
    updated_at = v_now
   where org_id = p_org and customer_agent_id = v_agent_id and task_id = p_task_id;
  return v_task.snapshot;
end;
$$;

create or replace function public.ambassadors_scrub_a2a_customer_tasks()
returns trigger
language plpgsql security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if old.consented and not new.consented then
    update public.a2a_task_messages m set
      message_complete = true,
      updated_at = v_now
     where m.org_id = old.org_id and exists (
       select 1 from public.customer_agents a
        where a.id = m.customer_agent_id and a.org_id = old.org_id and a.customer_id = old.id
     );

    update public.a2a_task_snapshots t set
      status_state = case when t.job_mode is not null and t.status_state not in (3,4,5,7) then 5 else t.status_state end,
      status_timestamp = v_now,
      snapshot = jsonb_set(
        jsonb_set(t.snapshot, '{status,state}', to_jsonb(case when t.job_mode is not null and t.status_state not in (3,4,5,7) then 5 else t.status_state end), true),
        '{status,timestamp}', to_jsonb(v_now), true
      ) || jsonb_build_object(
        'artifacts', '[]'::jsonb,
        'metadata', case when t.job_mode = 'checkpointed'
          then jsonb_build_object(
            'simulated', true,
            'transportTaskDurability', 'durable_task_snapshot',
            'urn:northline:a2a:checkpoint-control:v1', jsonb_build_object('checkpointVersion', t.version)
          )
          else t.snapshot->'metadata' end
      ),
      job_input = case when t.job_mode is null then t.job_input else null end,
      checkpoint_step = case when t.job_mode is null then t.checkpoint_step else 'scrubbed' end,
      lease_message_id_hash = null,
      lease_token_hash = null,
      lease_fence = t.lease_fence + case when t.job_mode is null then 0 else 1 end,
      lease_expires_at = null,
      updated_at = v_now
     where t.org_id = old.org_id and t.customer_id = old.id;

    update public.agent_messages m set
      request_redacted = jsonb_strip_nulls(jsonb_build_object(
        'intent', m.request_redacted->'intent', 'taskId', m.request_redacted->'taskId'
      )),
      response_redacted = m.response_redacted - 'proposals'
     where m.org_id = old.org_id and m.customer_id = old.id
       and m.request_kind = 'a2a_recommend_and_prepare_cart';
  end if;
  return new;
end;
$$;

drop trigger if exists ambassadors_scrub_a2a_customer_consent on public.customers;
create trigger ambassadors_scrub_a2a_customer_consent
  after update of consented on public.customers
  for each row execute function public.ambassadors_scrub_a2a_customer_tasks();

create or replace function public.ambassadors_a2a_task_save(
  p_org text, p_customer text, p_task jsonb
) returns void language plpgsql security invoker set search_path = public, extensions, pg_temp as $$
declare
  v_agent_id uuid;
  v_task_id text;
  v_context_id text;
  v_state_text text;
  v_state integer;
  v_status_timestamp timestamptz;
begin
  if p_org is distinct from 'northline'
    or p_customer not in ('maya', 'jordan', 'priya')
    or not exists (select 1 from public.customers c where c.org_id = p_org and c.id = p_customer and c.consented) then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer task scope is unavailable.';
  end if;
  if jsonb_typeof(p_task) is distinct from 'object'
     or not public.ambassadors_a2a_safe_task_shape(
       p_task,
       case when p_task->'status'->>'state' in ('3','4','5','7')
         then (p_task->'status'->>'state')::integer else 0 end
     ) then
    raise exception using message = 'INVALID_INPUT', detail = 'A minimized terminal task snapshot is required.';
  end if;

  v_task_id := p_task->>'id';
  v_context_id := p_task->>'contextId';
  v_state_text := p_task->'status'->>'state';
  if v_state_text not in ('3','4','5','7') then
    raise exception using message = 'INVALID_INPUT', detail = 'Only terminal task snapshots can be saved.';
  end if;
  v_state := v_state_text::integer;
  begin
    v_status_timestamp := (p_task->'status'->>'timestamp')::timestamptz;
  exception when others then
    raise exception using message = 'INVALID_INPUT', detail = 'The task status timestamp is invalid.';
  end;

  insert into public.customer_agents(org_id, customer_id)
  values (p_org, p_customer) on conflict (org_id, customer_id) do nothing;
  select ca.id into v_agent_id from public.customer_agents ca
   where ca.org_id = p_org and ca.customer_id = p_customer;
  if v_agent_id is null then
    raise exception using message = 'INTERNAL_ERROR', detail = 'The customer task owner could not be resolved.';
  end if;

  insert into public.a2a_task_snapshots(
    org_id, customer_agent_id, customer_id, task_id, context_id, status_state, status_timestamp, snapshot
  ) values (
    p_org, v_agent_id, p_customer, v_task_id, v_context_id, v_state, v_status_timestamp, p_task
  )
  on conflict (org_id, customer_agent_id, task_id) do update set
    status_state = excluded.status_state,
    status_timestamp = excluded.status_timestamp,
    snapshot = excluded.snapshot,
    updated_at = clock_timestamp()
  where public.a2a_task_snapshots.job_mode is null
    and public.a2a_task_snapshots.context_id = excluded.context_id;
  if not found then
    raise exception using message = 'CONFLICT', detail = 'The A2A task is owned by a durable checkpoint job.';
  end if;
end;
$$;

create or replace function public.ambassadors_a2a_task_load(
  p_org text, p_customer text, p_task_id text
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select t.snapshot
  from public.a2a_task_snapshots t
  join public.customer_agents ca
    on ca.id = t.customer_agent_id and ca.org_id = t.org_id and ca.customer_id = t.customer_id
  join public.customers c on c.org_id = t.org_id and c.id = t.customer_id and c.consented
  where p_org = 'northline' and p_customer in ('maya', 'jordan', 'priya')
    and t.org_id = p_org and t.customer_id = p_customer and t.task_id = p_task_id
    and (t.job_mode is null or public.ambassadors_a2a_profile_matches(t.org_id, t.customer_id, t.job_input))
  limit 1;
$$;

create or replace function public.ambassadors_a2a_task_list(
  p_org text,
  p_customer text,
  p_context_id text,
  p_status integer,
  p_status_timestamp_after timestamptz,
  p_page_size integer,
  p_page_after_timestamp timestamptz,
  p_page_after_task_id text,
  p_include_artifacts boolean
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_page_size integer := greatest(1, least(coalesce(p_page_size, 50), 100));
  v_result jsonb;
begin
  if p_org is distinct from 'northline' or p_customer not in ('maya', 'jordan', 'priya')
    or not exists (select 1 from public.customers c
      where c.org_id = p_org and c.id = p_customer and c.consented) then
    return jsonb_build_object('tasks', '[]'::jsonb, 'totalSize', 0);
  end if;
  if (p_page_after_timestamp is null) <> (p_page_after_task_id is null) then
    raise exception using message = 'INVALID_INPUT', detail = 'The task-list cursor is invalid.';
  end if;

  with scoped as materialized (
    select t.task_id, t.status_timestamp, t.snapshot
    from public.a2a_task_snapshots t
    join public.customer_agents ca
      on ca.id = t.customer_agent_id and ca.org_id = t.org_id and ca.customer_id = t.customer_id
    where t.org_id = p_org and t.customer_id = p_customer
      and (p_context_id is null or t.context_id = p_context_id)
      and (p_status is null or p_status = 0 or t.status_state = p_status)
      and (p_status_timestamp_after is null or t.status_timestamp > p_status_timestamp_after)
      and (t.job_mode is null or public.ambassadors_a2a_profile_matches(t.org_id, t.customer_id, t.job_input))
  ), page as (
    select s.task_id, s.status_timestamp, s.snapshot
    from scoped s
    where p_page_after_timestamp is null
      or (s.status_timestamp, s.task_id) < (p_page_after_timestamp, p_page_after_task_id)
    order by s.status_timestamp desc, s.task_id desc
    limit v_page_size + 1
  )
  select jsonb_build_object(
    'tasks', coalesce(jsonb_agg(
      case when coalesce(p_include_artifacts, false) then p.snapshot
        else jsonb_set(p.snapshot, '{artifacts}', '[]'::jsonb, true) end
      order by p.status_timestamp desc, p.task_id desc
    ), '[]'::jsonb),
    'totalSize', (select count(*) from scoped)
  ) into v_result
  from page p;
  return v_result;
end;
$$;

revoke all on function public.ambassadors_a2a_safe_input(jsonb) from public;
revoke all on function public.ambassadors_a2a_safe_request(jsonb) from public;
revoke all on function public.ambassadors_a2a_safe_task_shape(jsonb, integer) from public;
revoke all on function public.ambassadors_a2a_validate_job_input(text, text, text, jsonb) from public;
revoke all on function public.ambassadors_a2a_profile_matches(text, text, jsonb) from public;
revoke all on function public.ambassadors_a2a_job_fingerprint(text, jsonb, text, text, bigint) from public;
revoke all on function public.ambassadors_a2a_proposals_valid(text, text, jsonb, jsonb) from public;
revoke all on function public.ambassadors_a2a_job_snapshot(text, text, integer, timestamptz, jsonb, text, integer, boolean) from public;
revoke all on function public.ambassadors_a2a_job_envelope(jsonb, integer, text, text, text, boolean, text, bigint, timestamptz, text) from public;
revoke all on function public.ambassadors_a2a_checkpoint_claim(text, text, text, text, text, jsonb, text, text, bigint, integer) from public;
revoke all on function public.ambassadors_a2a_checkpoint_advance(text, text, text, text, text, bigint, text, bigint, text, jsonb) from public;
revoke all on function public.ambassadors_a2a_checkpoint_cancel(text, text, text, text) from public;
revoke all on function public.ambassadors_scrub_a2a_customer_tasks() from public;
revoke all on function public.ambassadors_a2a_task_save(text, text, jsonb) from public;
revoke all on function public.ambassadors_a2a_task_load(text, text, text) from public;
revoke all on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) from public;

revoke all on function public.ambassadors_a2a_safe_input(jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_safe_request(jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_safe_task_shape(jsonb, integer) from anon, authenticated;
revoke all on function public.ambassadors_a2a_validate_job_input(text, text, text, jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_profile_matches(text, text, jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_job_fingerprint(text, jsonb, text, text, bigint) from anon, authenticated;
revoke all on function public.ambassadors_a2a_proposals_valid(text, text, jsonb, jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_job_snapshot(text, text, integer, timestamptz, jsonb, text, integer, boolean) from anon, authenticated;
revoke all on function public.ambassadors_a2a_job_envelope(jsonb, integer, text, text, text, boolean, text, bigint, timestamptz, text) from anon, authenticated;
revoke all on function public.ambassadors_a2a_checkpoint_claim(text, text, text, text, text, jsonb, text, text, bigint, integer) from anon, authenticated;
revoke all on function public.ambassadors_a2a_checkpoint_advance(text, text, text, text, text, bigint, text, bigint, text, jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_checkpoint_cancel(text, text, text, text) from anon, authenticated;
revoke all on function public.ambassadors_scrub_a2a_customer_tasks() from anon, authenticated;
revoke all on function public.ambassadors_a2a_task_save(text, text, jsonb) from anon, authenticated;
revoke all on function public.ambassadors_a2a_task_load(text, text, text) from anon, authenticated;
revoke all on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) from anon, authenticated;

grant execute on function public.ambassadors_a2a_safe_input(jsonb) to service_role;
grant execute on function public.ambassadors_a2a_safe_request(jsonb) to service_role;
grant execute on function public.ambassadors_a2a_safe_task_shape(jsonb, integer) to service_role;
grant execute on function public.ambassadors_a2a_validate_job_input(text, text, text, jsonb) to service_role;
grant execute on function public.ambassadors_a2a_profile_matches(text, text, jsonb) to service_role;
grant execute on function public.ambassadors_a2a_job_fingerprint(text, jsonb, text, text, bigint) to service_role;
grant execute on function public.ambassadors_a2a_proposals_valid(text, text, jsonb, jsonb) to service_role;
grant execute on function public.ambassadors_a2a_job_snapshot(text, text, integer, timestamptz, jsonb, text, integer, boolean) to service_role;
grant execute on function public.ambassadors_a2a_job_envelope(jsonb, integer, text, text, text, boolean, text, bigint, timestamptz, text) to service_role;
grant execute on function public.ambassadors_a2a_checkpoint_claim(text, text, text, text, text, jsonb, text, text, bigint, integer) to service_role;
grant execute on function public.ambassadors_a2a_checkpoint_advance(text, text, text, text, text, bigint, text, bigint, text, jsonb) to service_role;
grant execute on function public.ambassadors_a2a_checkpoint_cancel(text, text, text, text) to service_role;
grant execute on function public.ambassadors_scrub_a2a_customer_tasks() to service_role;
grant execute on function public.ambassadors_a2a_task_save(text, text, jsonb) to service_role;
grant execute on function public.ambassadors_a2a_task_load(text, text, text) to service_role;
grant execute on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) to service_role;
