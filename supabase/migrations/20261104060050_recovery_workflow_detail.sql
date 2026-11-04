-- Additive, staff-only source-backed shipment-recovery workflow reads.
-- Existing recovery/workflow mutations and global list/detail routes remain unchanged.
set local search_path = pg_catalog, public;

create index if not exists idx_recovery_workflow_events_job_created
  on ambassadors_local_workflow_jobs.events(job_id, created_at, id);
create index if not exists idx_recovery_workflow_jobs_delay_case_created
  on ambassadors_local_workflow_jobs.jobs(org_id, source_case_id, created_at desc, id desc)
  where workflow_id = 'shipment_delay_update';
create index if not exists idx_recovery_workflow_jobs_offer_created
  on ambassadors_local_workflow_jobs.jobs(org_id, source_offer_id, created_at desc, id desc)
  where workflow_id = 'shipment_recovery_offer';
create index if not exists idx_recovery_workflow_offers_case
  on ambassadors_local_recovery.offers(org_id, case_id, id);

create or replace function public.ambassadors_local_recovery_workflow_page(
  p_org text,
  p_actor text,
  p_case uuid,
  p_state text default 'all',
  p_limit integer default 20,
  p_after_timestamp timestamptz default null,
  p_after_id uuid default null
) returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_case ambassadors_local_recovery.cases%rowtype;
  v_order_status text;
  v_offer_version integer;
  v_eligible boolean;
  v_as_of timestamptz := statement_timestamp();
  v_items jsonb;
  v_total integer;
  v_attention_count integer;
  v_has_more boolean;
  v_next_timestamp timestamptz;
  v_next_id uuid;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo', 'manager_demo') then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_case is null or p_state not in ('all', 'attention') or p_limit is null or p_limit not between 1 and 50
    or (p_after_timestamp is null) <> (p_after_id is null) then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_case
    from ambassadors_local_recovery.cases k
   where k.org_id = p_org and k.id = p_case;
  if not found then raise exception 'NOT_FOUND'; end if;

  -- Do not let the legacy case projection follow a corrupt cross-case/customer
  -- current-offer pointer.  The pointer is deliberately not a foreign key in
  -- the historical recovery schema, so bind it before calling case_json().
  if v_case.current_offer_id is not null and not exists (
    select 1
      from ambassadors_local_recovery.offers o
     where o.org_id = p_org
       and o.id = v_case.current_offer_id
       and o.case_id = p_case
       and o.customer_id = v_case.customer_id
  ) then
    raise exception 'NOT_FOUND';
  end if;

  select o.status into v_order_status
    from public.orders o
    join public.action_receipts a
      on a.id = v_case.source_receipt_id
     and a.org_id = p_org
     and a.order_id = o.id
     and a.run_id = v_case.source_run_id
    join public.agent_runs run
      on run.id = v_case.source_run_id
     and run.org_id = p_org
     and run.customer_id = v_case.customer_id
   where o.org_id = p_org
     and o.id = v_case.order_id
     and o.customer_id = v_case.customer_id
     and o.run_id = v_case.source_run_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_case.current_offer_id is not null then
    select o.version into v_offer_version
      from ambassadors_local_recovery.offers o
     where o.org_id = p_org
       and o.id = v_case.current_offer_id
       and o.case_id = p_case
       and o.customer_id = v_case.customer_id;
    if found then
      v_eligible := ambassadors_local_recovery.offer_eligible(v_case.current_offer_id, v_offer_version);
    end if;
  end if;

  with scoped as materialized (
    select j.*
      from ambassadors_local_workflow_jobs.jobs j
     where j.org_id = p_org
       and j.customer_id = v_case.customer_id
       and j.order_id = v_case.order_id
       and j.source_receipt_id = v_case.source_receipt_id
       and j.source_run_id = v_case.source_run_id
       and (
         (j.workflow_id = 'shipment_delay_update' and j.source_case_id = p_case and j.source_report_version is not distinct from 1)
         or (j.workflow_id = 'shipment_recovery_offer' and exists (
           select 1
             from ambassadors_local_recovery.offers o
            where o.org_id = p_org
              and o.id = j.source_offer_id
              and o.case_id = p_case
              and o.customer_id = v_case.customer_id
         ))
       )
       and (p_state = 'all' or j.state in ('failed', 'needs_attention'))
  )
  select count(*)::integer into v_total from scoped;

  with page_rows as (
    select j.*
      from ambassadors_local_workflow_jobs.jobs j
     where j.org_id = p_org
       and j.customer_id = v_case.customer_id
       and j.order_id = v_case.order_id
       and j.source_receipt_id = v_case.source_receipt_id
       and j.source_run_id = v_case.source_run_id
       and (
         (j.workflow_id = 'shipment_delay_update' and j.source_case_id = p_case and j.source_report_version is not distinct from 1)
         or (j.workflow_id = 'shipment_recovery_offer' and exists (
           select 1
             from ambassadors_local_recovery.offers o
            where o.org_id = p_org
              and o.id = j.source_offer_id
              and o.case_id = p_case
              and o.customer_id = v_case.customer_id
         ))
       )
       and (p_state = 'all' or j.state in ('failed', 'needs_attention'))
       and (p_after_timestamp is null
         or (j.created_at, j.id) < (p_after_timestamp, p_after_id))
     order by j.created_at desc, j.id desc
     limit p_limit + 1
  ), picked as (
    select * from page_rows order by created_at desc, id desc limit p_limit
  ), projected as (
    select p.*,
           jsonb_build_object(
             'job', ambassadors_local_workflow_jobs.dto(p),
             'delivery', case
               when p.workflow_id = 'shipment_recovery_offer' then (
                 select jsonb_build_object(
                   'id', d.id, 'jobId', d.job_id, 'kind', 'recovery_delivery',
                   'status', d.status, 'messageId', d.message_id,
                   'providerStatus', d.provider_status, 'errorCode', d.error_code,
                   'createdAt', d.created_at, 'updatedAt', d.updated_at
                 )
                   from ambassadors_local_workflow_jobs.recovery_deliveries d
                  where d.org_id = p_org
                    and d.job_id = p.id
                    and d.customer_id = v_case.customer_id
                    and d.offer_id = p.source_offer_id
                    and d.offer_version = p.source_offer_version
                    and exists (
                      select 1
                        from ambassadors_local_recovery.offers o
                       where o.org_id = p_org
                         and o.id = d.offer_id
                         and o.case_id = p_case
                         and o.customer_id = v_case.customer_id
                    )
               )
               when p.workflow_id = 'shipment_delay_update' then (
                 select jsonb_build_object(
                   'id', d.id, 'jobId', d.job_id, 'kind', 'delay_delivery',
                   'status', d.status, 'messageId', d.message_id,
                   'providerStatus', d.provider_status, 'errorCode', d.error_code,
                   'createdAt', d.created_at, 'updatedAt', d.updated_at
                 )
                   from ambassadors_local_workflow_jobs.delay_deliveries d
                  where d.org_id = p_org
                    and d.job_id = p.id
                    and d.customer_id = v_case.customer_id
                    and d.case_id = p_case
                    and d.report_version = p.source_report_version
               )
             end
           ) as item
      from picked p
  )
  select coalesce(jsonb_agg(item order by created_at desc, id desc), '[]'::jsonb),
         (select count(*) > p_limit from page_rows),
         case when (select count(*) > p_limit from page_rows)
           then (select created_at from picked order by created_at asc, id asc limit 1) end,
         case when (select count(*) > p_limit from page_rows)
           then (select id from picked order by created_at asc, id asc limit 1) end
    into v_items, v_has_more, v_next_timestamp, v_next_id
    from projected;

  with scoped as materialized (
    select j.*
      from ambassadors_local_workflow_jobs.jobs j
     where j.org_id = p_org
       and j.customer_id = v_case.customer_id
       and j.order_id = v_case.order_id
       and j.source_receipt_id = v_case.source_receipt_id
       and j.source_run_id = v_case.source_run_id
       and (
         (j.workflow_id = 'shipment_delay_update' and j.source_case_id = p_case and j.source_report_version is not distinct from 1)
         or (j.workflow_id = 'shipment_recovery_offer' and exists (
           select 1
             from ambassadors_local_recovery.offers o
            where o.org_id = p_org
              and o.id = j.source_offer_id
              and o.case_id = p_case
              and o.customer_id = v_case.customer_id
         ))
       )
       and j.state in ('failed', 'needs_attention')
  )
  select count(*)::integer into v_attention_count from scoped;

  return jsonb_build_object(
    'asOf', v_as_of,
    'recoveryCase', ambassadors_local_recovery.case_json(v_case),
    'currentOrderStatus', v_order_status,
    'eligibility', jsonb_build_object(
      'offerId', v_case.current_offer_id,
      'offerVersion', v_offer_version,
      'eligible', v_eligible,
      'checkedAt', v_as_of
    ),
    'jobs', jsonb_build_object(
      'items', v_items,
      'total', v_total,
      'nextCursor', case when v_has_more then jsonb_build_object('createdAt', v_next_timestamp, 'id', v_next_id) else null end,
      'limit', p_limit
    ),
    'attentionCount', v_attention_count
  );
end;
$$;

create or replace function public.ambassadors_local_recovery_workflow_job_events_page(
  p_org text,
  p_actor text,
  p_case uuid,
  p_job uuid,
  p_limit integer default 20,
  p_after_timestamp timestamptz default null,
  p_after_id uuid default null
) returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_case ambassadors_local_recovery.cases%rowtype;
  v_job ambassadors_local_workflow_jobs.jobs%rowtype;
  v_as_of timestamptz := statement_timestamp();
  v_items jsonb;
  v_total integer;
  v_has_more boolean;
  v_next_timestamp timestamptz;
  v_next_id uuid;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo', 'manager_demo') then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_case is null or p_job is null or p_limit is null or p_limit not between 1 and 50
    or (p_after_timestamp is null) <> (p_after_id is null) then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_case
    from ambassadors_local_recovery.cases k
   where k.org_id = p_org and k.id = p_case;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_case.current_offer_id is not null and not exists (
    select 1
      from ambassadors_local_recovery.offers o
     where o.org_id = p_org
       and o.id = v_case.current_offer_id
       and o.case_id = p_case
       and o.customer_id = v_case.customer_id
  ) then
    raise exception 'NOT_FOUND';
  end if;

  if not exists (
    select 1
      from public.orders o
      join public.action_receipts a
        on a.id = v_case.source_receipt_id
       and a.org_id = p_org
       and a.order_id = o.id
       and a.run_id = v_case.source_run_id
      join public.agent_runs run
        on run.id = v_case.source_run_id
       and run.org_id = p_org
       and run.customer_id = v_case.customer_id
     where o.org_id = p_org
       and o.id = v_case.order_id
       and o.customer_id = v_case.customer_id
       and o.run_id = v_case.source_run_id
  ) then
    raise exception 'NOT_FOUND';
  end if;

  select j.* into v_job
    from ambassadors_local_workflow_jobs.jobs j
   where j.org_id = p_org
     and j.id = p_job
     and j.customer_id = v_case.customer_id
     and j.order_id = v_case.order_id
     and j.source_receipt_id = v_case.source_receipt_id
     and j.source_run_id = v_case.source_run_id
     and (
       (j.workflow_id = 'shipment_delay_update' and j.source_case_id = p_case and j.source_report_version is not distinct from 1)
       or (j.workflow_id = 'shipment_recovery_offer' and exists (
         select 1
           from ambassadors_local_recovery.offers o
          where o.org_id = p_org
            and o.id = j.source_offer_id
            and o.case_id = p_case
            and o.customer_id = v_case.customer_id
       ))
     );
  if not found then raise exception 'NOT_FOUND'; end if;

  select count(*)::integer into v_total
    from ambassadors_local_workflow_jobs.events e
   where e.job_id = v_job.id;

  with page_rows as (
    select e.*,
           row_number() over (order by e.created_at asc, e.id asc) as row_number
      from ambassadors_local_workflow_jobs.events e
     where e.job_id = v_job.id
       and (p_after_timestamp is null
         or (e.created_at, e.id) > (p_after_timestamp, p_after_id))
     order by e.created_at asc, e.id asc
     limit p_limit + 1
  ), picked as (
    select * from page_rows where row_number <= p_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'type', type, 'step', step, 'timestamp', created_at, 'summary', summary
         ) order by created_at asc, id asc), '[]'::jsonb),
         (select count(*) > p_limit from page_rows),
         case when (select count(*) > p_limit from page_rows)
           then (select created_at from picked order by created_at desc, id desc limit 1) end,
         case when (select count(*) > p_limit from page_rows)
           then (select id from picked order by created_at desc, id desc limit 1) end
    into v_items, v_has_more, v_next_timestamp, v_next_id
    from picked;

  return jsonb_build_object(
    'asOf', v_as_of,
    'caseId', p_case,
    'job', ambassadors_local_workflow_jobs.dto(v_job),
    'events', jsonb_build_object(
      'items', v_items,
      'total', v_total,
      'nextCursor', case when v_has_more then jsonb_build_object('createdAt', v_next_timestamp, 'id', v_next_id) else null end,
      'limit', p_limit
    )
  );
end;
$$;

revoke all on function public.ambassadors_local_recovery_workflow_page(text, text, uuid, text, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.ambassadors_local_recovery_workflow_page(text, text, uuid, text, integer, timestamptz, uuid)
  to service_role;
revoke all on function public.ambassadors_local_recovery_workflow_job_events_page(text, text, uuid, uuid, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.ambassadors_local_recovery_workflow_job_events_page(text, text, uuid, uuid, integer, timestamptz, uuid)
  to service_role;

notify pgrst, 'reload schema';
