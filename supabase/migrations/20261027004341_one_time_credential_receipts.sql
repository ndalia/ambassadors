-- Mutation receipts must never retain raw customer credentials. Strip these
-- keys from every legacy response before enforcing the recursive table guard.
create temp table _credential_scrub_bootstrap(id integer) on commit drop;

create function pg_temp.strip_raw_credential_fields(p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  v_result jsonb;
begin
  if jsonb_typeof(p_value) = 'object' then
    select coalesce(
      jsonb_object_agg(e.key, pg_temp.strip_raw_credential_fields(e.value)),
      '{}'::jsonb
    ) into v_result
    from jsonb_each(p_value) as e
    where e.key not in ('token', 'authorizationToken');
    return v_result;
  elsif jsonb_typeof(p_value) = 'array' then
    select coalesce(
      jsonb_agg(pg_temp.strip_raw_credential_fields(e.value) order by e.ordinality),
      '[]'::jsonb
    ) into v_result
    from jsonb_array_elements(p_value) with ordinality as e(value, ordinality);
    return v_result;
  end if;
  return p_value;
end;
$$;

update public.mutation_receipts
   set response_json = pg_temp.strip_raw_credential_fields(response_json)
 where jsonb_path_exists(response_json, '$.**.token')
    or jsonb_path_exists(response_json, '$.**.authorizationToken');

drop function pg_temp.strip_raw_credential_fields(jsonb);
drop table pg_temp._credential_scrub_bootstrap;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'mutation_receipts_no_raw_credential_fields'
       and conrelid = 'public.mutation_receipts'::regclass
  ) then
    alter table public.mutation_receipts
      add constraint mutation_receipts_no_raw_credential_fields
      check (
        not jsonb_path_exists(response_json, '$.**.token')
        and not jsonb_path_exists(response_json, '$.**.authorizationToken')
      );
  end if;
end;
$$;

comment on table public.mutation_receipts is
  'Tenant- and action-scoped idempotency outcomes. Access is service-role only; raw customer credentials are never retained.';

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
        detail = jsonb_build_object('reason', 'CREDENTIAL_ALREADY_ISSUED', 'receipt', v_response)::text;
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
