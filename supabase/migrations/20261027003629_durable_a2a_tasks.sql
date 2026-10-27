-- Completed A2A task snapshots are scoped to a persisted Northline customer agent.
-- In-flight task state remains process-local so a server restart never advertises
-- an abandoned `working` task as resumable.
create table public.a2a_task_snapshots (
  org_id text not null,
  customer_agent_id uuid not null,
  customer_id text not null,
  task_id text not null check (length(task_id) between 1 and 200),
  context_id text not null check (length(context_id) between 1 and 200),
  status_state integer not null check (status_state in (3, 4, 5, 7)),
  status_timestamp timestamptz not null,
  snapshot jsonb not null check (
    jsonb_typeof(snapshot) is not distinct from 'object'
    and jsonb_typeof(snapshot->'history') is not distinct from 'array'
    and case when jsonb_typeof(snapshot->'history') = 'array'
      then jsonb_array_length(snapshot->'history') = 0 else false end
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, customer_agent_id, task_id),
  foreign key (customer_agent_id, org_id, customer_id)
    references public.customer_agents(id, org_id, customer_id) on delete cascade
);

create index a2a_task_snapshots_list_idx
  on public.a2a_task_snapshots (org_id, customer_agent_id, status_timestamp desc, task_id desc);

alter table public.a2a_task_snapshots enable row level security;
create policy a2a_task_snapshots_service_role
  on public.a2a_task_snapshots for all to service_role using (true) with check (true);
revoke all on public.a2a_task_snapshots from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.a2a_task_snapshots from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.a2a_task_snapshots from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.a2a_task_snapshots to service_role;
  end if;
end $$;

create or replace function public.ambassadors_a2a_task_save(
  p_org text, p_customer text, p_task jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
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
    or not exists (
      select 1 from public.customers c
      where c.org_id = p_org and c.id = p_customer and c.consented
    ) then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer task scope is unavailable.';
  end if;
  if jsonb_typeof(p_task) is distinct from 'object'
    or exists(select 1 from jsonb_object_keys(p_task) as k where k not in ('id','contextId','status','artifacts','history','metadata'))
    or jsonb_typeof(p_task->'history') is distinct from 'array'
    or jsonb_array_length(p_task->'history') <> 0
    or jsonb_typeof(p_task->'artifacts') is distinct from 'array'
    or jsonb_array_length(p_task->'artifacts') > 1
    or exists(select 1 from jsonb_array_elements(p_task->'artifacts') as a where a->>'artifactId' is distinct from 'recommendation-proposals')
    or jsonb_typeof(p_task->'metadata') is distinct from 'object'
    or p_task->'metadata'->>'simulated' is distinct from 'true'
    or p_task->'metadata'->>'transportTaskDurability' is distinct from 'durable_task_snapshot'
    or exists(select 1 from jsonb_object_keys(p_task->'metadata') as k where k not in ('simulated','transportTaskDurability'))
    or jsonb_typeof(p_task->'status') is distinct from 'object'
    or exists(select 1 from jsonb_object_keys(p_task->'status') as k where k not in ('state','timestamp')) then
    raise exception using message = 'INVALID_INPUT', detail = 'A minimized terminal task snapshot is required.';
  end if;

  v_task_id := p_task->>'id';
  v_context_id := p_task->>'contextId';
  v_state_text := p_task->'status'->>'state';
  if coalesce(length(v_task_id), 0) not between 1 and 200
    or coalesce(length(v_context_id), 0) not between 1 and 200
    or coalesce(v_state_text, '') !~ '^[0-9]+$' then
    raise exception using message = 'INVALID_INPUT', detail = 'The task identifier or status is invalid.';
  end if;
  v_state := v_state_text::integer;
  if v_state not in (3, 4, 5, 7) then
    raise exception using message = 'INVALID_INPUT', detail = 'Only terminal task snapshots can be saved.';
  end if;
  v_status_timestamp := (p_task->'status'->>'timestamp')::timestamptz;
  if v_status_timestamp is null then
    raise exception using message = 'INVALID_INPUT', detail = 'The task status timestamp is required.';
  end if;

  insert into public.customer_agents(org_id, customer_id)
  values (p_org, p_customer)
  on conflict (org_id, customer_id) do nothing;
  select ca.id into v_agent_id
  from public.customer_agents ca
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
    context_id = excluded.context_id,
    status_state = excluded.status_state,
    status_timestamp = excluded.status_timestamp,
    snapshot = excluded.snapshot,
    updated_at = now();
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
    or not exists (
      select 1 from public.customers c
      where c.org_id = p_org and c.id = p_customer and c.consented
    ) then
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

revoke all on function public.ambassadors_a2a_task_save(text, text, jsonb) from public;
revoke all on function public.ambassadors_a2a_task_load(text, text, text) from public;
revoke all on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.ambassadors_a2a_task_save(text, text, jsonb) from anon;
    revoke all on function public.ambassadors_a2a_task_load(text, text, text) from anon;
    revoke all on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.ambassadors_a2a_task_save(text, text, jsonb) from authenticated;
    revoke all on function public.ambassadors_a2a_task_load(text, text, text) from authenticated;
    revoke all on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ambassadors_a2a_task_save(text, text, jsonb) to service_role;
    grant execute on function public.ambassadors_a2a_task_load(text, text, text) to service_role;
    grant execute on function public.ambassadors_a2a_task_list(text, text, text, integer, timestamptz, integer, timestamptz, text, boolean) to service_role;
  end if;
end $$;
