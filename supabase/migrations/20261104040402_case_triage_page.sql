-- Bounded, staff-only case triage page. Case-work audit text is intentionally
-- not projected by this read; only the current work state is joined.
set local search_path = public, ambassadors_case_work, pg_catalog;

create index if not exists idx_case_triage_human_cases_org_id
  on public.human_cases(org_id, id);

create index if not exists idx_case_triage_work_org_case
  on ambassadors_case_work.work(org_id, case_id)
  include (revision, severity, due_at, assignee_id);

create or replace function public.ambassadors_case_triage_page(
  p_org text,
  p_actor text,
  p_q text default null,
  p_status text default null,
  p_customer_id text default null,
  p_owner_id text default null,
  p_severity text default null,
  p_due text default null,
  p_limit integer default 20,
  p_after uuid default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, ambassadors_case_work, public
as $$
declare
  v_total integer;
  v_as_of timestamptz := statement_timestamp();
  v_items jsonb;
  v_has_more boolean;
  v_next uuid;
  v_q text := nullif(btrim(p_q), '');
begin
  if p_org is distinct from 'northline' or ambassadors_case_work.actor_role(p_actor) is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'Staff access is required.';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage page size is invalid.';
  end if;
  if v_q is not null and (length(v_q) > 80 or v_q ~ '[[:cntrl:]]' or strpos(v_q, '*') > 0) then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage search is invalid.';
  end if;
  if p_status is not null and p_status not in ('pending', 'in_progress', 'resolved', 'open') then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage status is invalid.';
  end if;
  if p_owner_id is not null and p_owner_id not in ('unassigned', 'operator_demo', 'manager_demo') then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage owner is invalid.';
  end if;
  if p_severity is not null and p_severity not in ('low', 'normal', 'high', 'urgent') then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage severity is invalid.';
  end if;
  if p_due is not null and p_due not in ('overdue', 'scheduled', 'none') then
    raise exception using message = 'INVALID_INPUT', detail = 'The case triage due filter is invalid.';
  end if;

  with filtered as (
    select c.id
      from public.human_cases c
      left join ambassadors_case_work.work w
        on w.org_id = p_org and w.case_id = c.id
     where c.org_id = p_org
       and (p_status is null
         or (p_status = 'open' and c.state <> 'resolved')
         or (p_status <> 'open' and c.state = p_status))
       and (p_customer_id is null or c.customer_id::text = p_customer_id)
       and (p_owner_id is null
         or (p_owner_id = 'unassigned' and w.assignee_id is null)
         or (p_owner_id <> 'unassigned' and w.assignee_id = p_owner_id))
       and (p_severity is null or coalesce(w.severity, 'normal') = p_severity)
       and (p_due is null
         or (p_due = 'none' and w.due_at is null)
         or (p_due = 'overdue' and w.due_at is not null and w.due_at <= v_as_of)
         or (p_due = 'scheduled' and w.due_at is not null and w.due_at > v_as_of))
       and (v_q is null
         or c.id::text = v_q
         or c.summary ilike '%' || replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\'
         or c.failure_code ilike '%' || replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\')
  )
  select count(*)::integer into v_total from filtered;

  with page_rows as (
    select c.id as case_id,
      row_number() over (order by c.id asc) as row_number,
      jsonb_build_object(
        'case', jsonb_strip_nulls(jsonb_build_object(
          'id', c.id,
          'runId', c.run_id,
          'customerId', c.customer_id,
          'failureCode', c.failure_code,
          'state', c.state,
          'productId', c.product_id,
          'summary', c.summary,
          'locationSuggestion', c.location_suggestion,
          'operatorMinutes', c.operator_minutes,
          'resolution', c.resolution,
          'evidence', c.evidence
        )),
        'revision', coalesce(w.revision, 0),
        'severity', coalesce(w.severity, 'normal'),
        'dueAt', w.due_at,
        'assignee', case when w.assignee_id is null then null else jsonb_build_object(
          'actorId', w.assignee_id,
          'role', ambassadors_case_work.actor_role(w.assignee_id)
        ) end
      ) as item
      from public.human_cases c
      left join ambassadors_case_work.work w
        on w.org_id = p_org and w.case_id = c.id
     where c.org_id = p_org
       and (p_after is null or c.id > p_after)
       and (p_status is null
         or (p_status = 'open' and c.state <> 'resolved')
         or (p_status <> 'open' and c.state = p_status))
       and (p_customer_id is null or c.customer_id::text = p_customer_id)
       and (p_owner_id is null
         or (p_owner_id = 'unassigned' and w.assignee_id is null)
         or (p_owner_id <> 'unassigned' and w.assignee_id = p_owner_id))
       and (p_severity is null or coalesce(w.severity, 'normal') = p_severity)
       and (p_due is null
         or (p_due = 'none' and w.due_at is null)
         or (p_due = 'overdue' and w.due_at is not null and w.due_at <= v_as_of)
         or (p_due = 'scheduled' and w.due_at is not null and w.due_at > v_as_of))
       and (v_q is null
         or c.id::text = v_q
         or c.summary ilike '%' || replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\'
         or c.failure_code ilike '%' || replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\')
     order by c.id asc
     limit p_limit + 1
  ), picked as (
    select * from page_rows where row_number <= p_limit
  )
  select coalesce(jsonb_agg(item order by case_id asc), '[]'::jsonb),
    (select count(*) > p_limit from page_rows),
    case when (select count(*) > p_limit from page_rows) then (array_agg(case_id order by case_id asc))[p_limit] else null end
    into v_items, v_has_more, v_next
    from picked;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'nextCursor', case when v_has_more then v_next::text else null end,
    'limit', p_limit
  );
end;
$$;

revoke all on function public.ambassadors_case_triage_page(text,text,text,text,text,text,text,text,integer,uuid)
  from public, anon, authenticated;
grant execute on function public.ambassadors_case_triage_page(text,text,text,text,text,text,text,text,integer,uuid)
  to service_role;

notify pgrst, 'reload schema';
