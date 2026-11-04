-- Additive case-work pilot. Ownership and triage remain separate from the frozen HumanCase DTO.
create schema if not exists ambassadors_case_work;
revoke all on schema ambassadors_case_work from public, anon, authenticated;
grant usage on schema ambassadors_case_work to service_role;

create table if not exists ambassadors_case_work.work (
  org_id text not null references public.organizations(id) on delete cascade,
  case_id uuid primary key references public.human_cases(id) on delete cascade,
  severity text not null default 'normal' check (severity in ('low','normal','high','urgent')),
  due_at timestamptz,
  assignee_id text,
  revision integer not null default 0 check (revision >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create table if not exists ambassadors_case_work.audit (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  case_id uuid not null references public.human_cases(id) on delete cascade,
  revision integer not null check (revision > 0),
  action text not null check (action in ('claim','handoff','note','triage')),
  actor_id text not null,
  target_actor_id text,
  severity text check (severity is null or severity in ('low','normal','high','urgent')),
  due_at timestamptz,
  note text check (note is null or length(note) between 1 and 2000),
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, case_id, revision)
);

create index if not exists case_work_audit_case_created
  on ambassadors_case_work.audit(org_id, case_id, created_at desc, id desc);
create index if not exists case_work_queue_order
  on ambassadors_case_work.work(org_id, severity, due_at, case_id);

alter table ambassadors_case_work.work enable row level security;
alter table ambassadors_case_work.audit enable row level security;
drop policy if exists service_only on ambassadors_case_work.work;
create policy service_only on ambassadors_case_work.work for all to service_role using (true) with check (true);
drop policy if exists service_only on ambassadors_case_work.audit;
create policy service_only on ambassadors_case_work.audit for all to service_role using (true) with check (true);

create or replace function ambassadors_case_work.reject_mutation()
returns trigger language plpgsql security invoker set search_path = pg_catalog, ambassadors_case_work, public as $$
begin
  raise exception using message = 'CONFLICT', detail = 'Case-work audit is immutable.';
end;
$$;

drop trigger if exists case_work_audit_immutable on ambassadors_case_work.audit;
create trigger case_work_audit_immutable
before update or delete on ambassadors_case_work.audit
for each row execute function ambassadors_case_work.reject_mutation();

create or replace function ambassadors_case_work.actor_role(p_actor text)
returns text language sql immutable security invoker set search_path = pg_catalog as $$
  select case p_actor when 'operator_demo' then 'operator' when 'manager_demo' then 'manager' else null end;
$$;

create or replace function ambassadors_case_work.directory()
returns jsonb language sql immutable security invoker set search_path = pg_catalog as $$
  select jsonb_build_array(
    jsonb_build_object('actorId','operator_demo','role','operator'),
    jsonb_build_object('actorId','manager_demo','role','manager')
  );
$$;

create or replace function ambassadors_case_work.ensure_work(p_org text, p_case uuid)
returns void language plpgsql security invoker set search_path = pg_catalog, ambassadors_case_work, public as $$
begin
  insert into ambassadors_case_work.work(org_id, case_id)
  select c.org_id, c.id from public.human_cases c
   where c.org_id = p_org and c.id = p_case
  on conflict (case_id) do nothing;
end;
$$;

create or replace function ambassadors_case_work.workspace(
  p_org text,
  p_case uuid,
  p_limit integer default 20,
  p_cursor uuid default null
) returns jsonb language plpgsql stable security invoker set search_path = pg_catalog, ambassadors_case_work, public as $$
declare
  v_case public.human_cases%rowtype;
  v_work ambassadors_case_work.work%rowtype;
  v_cursor_created timestamptz;
  v_audit jsonb;
  v_total integer;
  v_has_more boolean;
  v_next uuid;
begin
  if p_org is distinct from 'northline' or p_case is null or p_limit not between 1 and 50 then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid case-work page is required.';
  end if;
  select * into v_case from public.human_cases where org_id = p_org and id = p_case;
  if not found then raise exception using message = 'NOT_FOUND', detail = 'The case was not found.'; end if;
  select * into v_work from ambassadors_case_work.work where org_id = p_org and case_id = p_case;
  if not found then
    v_work.org_id := p_org;
    v_work.case_id := p_case;
    v_work.severity := 'normal';
    v_work.revision := 0;
  end if;
  select count(*)::integer into v_total from ambassadors_case_work.audit where org_id = p_org and case_id = p_case;
  if p_cursor is not null then
    select created_at into v_cursor_created from ambassadors_case_work.audit where org_id = p_org and case_id = p_case and id = p_cursor;
    if v_cursor_created is null then raise exception using message = 'INVALID_INPUT', detail = 'The case-work cursor is not valid for this case.'; end if;
  end if;
  with ordered as (
    select a.*, row_number() over (order by a.created_at desc, a.id desc) as rn
      from ambassadors_case_work.audit a
     where a.org_id = p_org and a.case_id = p_case
       and (v_cursor_created is null or a.created_at < v_cursor_created or (a.created_at = v_cursor_created and a.id < p_cursor))
     order by a.created_at desc, a.id desc
     limit p_limit + 1
  ), picked as (
    select * from ordered where rn <= p_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'caseId', case_id, 'revision', revision, 'action', action,
    'actorId', actor_id, 'targetActorId', target_actor_id,
    'severity', severity, 'dueAt', due_at, 'note', note, 'createdAt', created_at
  ) order by created_at desc, id desc), '[]'::jsonb),
  (select count(*) > p_limit from ordered),
  (select id from picked order by created_at asc, id asc limit 1)
  into v_audit, v_has_more, v_next from picked;
  return jsonb_build_object(
    'asOf', statement_timestamp(),
    'caseId', v_case.id,
    'state', v_case.state,
    'revision', v_work.revision,
    'severity', v_work.severity,
    'dueAt', v_work.due_at,
    'assignee', case when v_work.assignee_id is null then null else jsonb_build_object('actorId', v_work.assignee_id, 'role', ambassadors_case_work.actor_role(v_work.assignee_id)) end,
    'staff', ambassadors_case_work.directory(),
    'audit', v_audit,
    'auditCount', v_total,
    'nextCursor', case when v_has_more then v_next::text else null end
  );
end;
$$;

create or replace function ambassadors_case_work.mutate(
  p_org text,
  p_actor text,
  p_case uuid,
  p_action text,
  p_expected_revision integer,
  p_key text,
  p_target_actor text default null,
  p_note text default null,
  p_severity text default null,
  p_due_at timestamptz default null
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, ambassadors_case_work, public as $$
declare
  v_request jsonb;
  v_replay jsonb;
  v_case public.human_cases%rowtype;
  v_work ambassadors_case_work.work%rowtype;
  v_role text;
  v_target_role text;
  v_receipt_id uuid := gen_random_uuid();
  v_response jsonb;
  v_new_revision integer;
  v_action_note text := nullif(btrim(p_note), '');
begin
  v_role := ambassadors_case_work.actor_role(p_actor);
  if p_org is distinct from 'northline' or v_role is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'Staff access is required.';
  end if;
  if p_action not in ('claim','handoff','note','triage') or p_case is null or p_expected_revision is null or p_expected_revision < 0
     or p_key is null or length(p_key) not between 8 and 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid case-work mutation is required.';
  end if;
  if p_action = 'note' and (v_action_note is null or length(v_action_note) > 2000) then
    raise exception using message = 'INVALID_INPUT', detail = 'Internal notes must be 1–2000 characters.';
  end if;
  if p_action = 'triage' and (p_severity is null or p_severity not in ('low','normal','high','urgent')) then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid severity is required.';
  end if;
  if p_action = 'handoff' and p_target_actor is not null then
    v_target_role := ambassadors_case_work.actor_role(p_target_actor);
    if v_target_role is null then
      raise exception using message = 'INVALID_INPUT', detail = 'The handoff target is not an active pilot staff actor.';
    end if;
  end if;
  v_request := jsonb_build_object(
    'actorId',p_actor,'caseId',p_case,'action',p_action,'expectedVersion',p_expected_revision,
    'targetActorId',p_target_actor,'note',v_action_note,'severity',p_severity,'dueAt',p_due_at
  );
  perform pg_advisory_xact_lock(hashtextextended('case-work:' || p_org || ':' || p_action || ':' || p_key, 0));
  v_replay := public.ambassadors_mutation_replay(p_org, 'case_work_' || p_action, p_key, v_request);
  if v_replay is not null then return v_replay; end if;
  select * into v_case from public.human_cases where org_id = p_org and id = p_case for share;
  if not found then raise exception using message = 'NOT_FOUND', detail = 'The case was not found.'; end if;
  if v_case.state = 'resolved' then raise exception using message = 'CONFLICT', detail = 'Closed cases cannot be changed.'; end if;
  perform ambassadors_case_work.ensure_work(p_org, p_case);
  select * into v_work from ambassadors_case_work.work where org_id = p_org and case_id = p_case for update;
  if v_work.revision <> p_expected_revision then raise exception using message = 'CONFLICT', detail = 'The case-work version is stale.'; end if;
  if p_action = 'claim' and v_work.assignee_id is not null and v_work.assignee_id <> p_actor and v_role <> 'manager' then
    raise exception using message = 'CONFLICT', detail = 'The case is assigned to another operator.';
  end if;
  if p_action = 'handoff' and v_role <> 'manager' and v_work.assignee_id is distinct from p_actor then
    raise exception using message = 'UNAUTHORIZED', detail = 'Only the current owner or a manager may hand off this case.';
  end if;
  if p_action = 'handoff' and p_target_actor is null and v_role <> 'manager' then
    raise exception using message = 'UNAUTHORIZED', detail = 'Only a manager may unassign a case.';
  end if;
  v_new_revision := v_work.revision + 1;
  update ambassadors_case_work.work set
    assignee_id = case when p_action = 'claim' then p_actor when p_action = 'handoff' then p_target_actor else assignee_id end,
    severity = case when p_action = 'triage' then p_severity else severity end,
    due_at = case when p_action = 'triage' then p_due_at else due_at end,
    revision = v_new_revision, updated_at = clock_timestamp()
   where org_id = p_org and case_id = p_case;
  insert into ambassadors_case_work.audit(
    id,org_id,case_id,revision,action,actor_id,target_actor_id,severity,due_at,note
  ) values (
    v_receipt_id,p_org,p_case,v_new_revision,p_action,p_actor,
    case when p_action = 'handoff' then p_target_actor when p_action = 'claim' then p_actor else null end,
    case when p_action = 'triage' then p_severity else v_work.severity end,
    case when p_action = 'triage' then p_due_at else v_work.due_at end,
    v_action_note
  );
  v_response := jsonb_build_object(
    'receipt', jsonb_build_object(
      'id',v_receipt_id,'action',p_action,'caseId',p_case,'actorId',p_actor,
      'version',v_new_revision,'idempotencyKey',p_key,'createdAt',clock_timestamp()
    ),
    'workspace', ambassadors_case_work.workspace(p_org,p_case,20,null)
  );
  perform public.ambassadors_save_mutation(p_org,'case_work_' || p_action,p_key,v_request,v_response);
  return v_response;
end;
$$;

create or replace function public.ambassadors_case_work_get(
  p_org text, p_actor text, p_case uuid, p_limit integer default 20, p_cursor uuid default null
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, ambassadors_case_work as $$
begin
  if ambassadors_case_work.actor_role(p_actor) is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'Staff access is required.';
  end if;
  return ambassadors_case_work.workspace(p_org,p_case,p_limit,p_cursor);
end;
$$;

create or replace function public.ambassadors_case_work_claim(
  p_org text, p_actor text, p_case uuid, p_expected_revision integer, p_key text
) returns jsonb language sql security invoker set search_path = pg_catalog, ambassadors_case_work as $$
  select ambassadors_case_work.mutate(p_org,p_actor,p_case,'claim',p_expected_revision,p_key);
$$;

create or replace function public.ambassadors_case_work_handoff(
  p_org text, p_actor text, p_case uuid, p_target_actor text, p_expected_revision integer, p_key text
) returns jsonb language sql security invoker set search_path = pg_catalog, ambassadors_case_work as $$
  select ambassadors_case_work.mutate(p_org,p_actor,p_case,'handoff',p_expected_revision,p_key,p_target_actor);
$$;

create or replace function public.ambassadors_case_work_note(
  p_org text, p_actor text, p_case uuid, p_note text, p_expected_revision integer, p_key text
) returns jsonb language sql security invoker set search_path = pg_catalog, ambassadors_case_work as $$
  select ambassadors_case_work.mutate(p_org,p_actor,p_case,'note',p_expected_revision,p_key,null,p_note);
$$;

create or replace function public.ambassadors_case_work_triage(
  p_org text, p_actor text, p_case uuid, p_severity text, p_due_at timestamptz, p_expected_revision integer, p_key text
) returns jsonb language sql security invoker set search_path = pg_catalog, ambassadors_case_work as $$
  select ambassadors_case_work.mutate(p_org,p_actor,p_case,'triage',p_expected_revision,p_key,null,null,p_severity,p_due_at);
$$;

revoke all on all tables in schema ambassadors_case_work from public, anon, authenticated;
revoke all on all functions in schema ambassadors_case_work from public, anon, authenticated;
grant select, insert, update on all tables in schema ambassadors_case_work to service_role;
grant execute on all functions in schema ambassadors_case_work to service_role;
revoke all on function public.ambassadors_case_work_get(text,text,uuid,integer,uuid),
  public.ambassadors_case_work_claim(text,text,uuid,integer,text),
  public.ambassadors_case_work_handoff(text,text,uuid,text,integer,text),
  public.ambassadors_case_work_note(text,text,uuid,text,integer,text),
  public.ambassadors_case_work_triage(text,text,uuid,text,timestamptz,integer,text)
  from public, anon, authenticated;
grant execute on function public.ambassadors_case_work_get(text,text,uuid,integer,uuid),
  public.ambassadors_case_work_claim(text,text,uuid,integer,text),
  public.ambassadors_case_work_handoff(text,text,uuid,text,integer,text),
  public.ambassadors_case_work_note(text,text,uuid,text,integer,text),
  public.ambassadors_case_work_triage(text,text,uuid,text,timestamptz,integer,text)
  to service_role;

insert into ambassadors_case_work.work(org_id,case_id)
select org_id,id from public.human_cases on conflict (case_id) do nothing;

notify pgrst, 'reload schema';
