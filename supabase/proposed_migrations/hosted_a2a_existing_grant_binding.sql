-- UNAPPLIED CANDIDATE. Not discovered by migration runners.
-- Prerequisites: all existing app migrations, including durable_a2a_checkpoints.
-- Generate a real migration with the Supabase CLI only after separate approval.
-- Stop old hosted API processes before cutover; legacy RPCs remain for local mode.
-- No scheduler, renewal, grant issuance, bearer storage or public DTO change.

alter table public.a2a_task_messages add column delegation_id uuid;
comment on column public.a2a_task_messages.delegation_id is
  'Immutable server-resolved existing-grant provenance. Null legacy rows are never backfilled. Deliberately no FK: grant deletion must retain the audit tombstone.';

create function public.ambassadors_a2a_immutable_delegation()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.delegation_id is distinct from old.delegation_id then
    raise exception using message = 'UNAUTHORIZED', detail = 'The A2A operation authority is immutable.';
  end if;
  return new;
end;
$$;
create trigger a2a_immutable_delegation before update of delegation_id
  on public.a2a_task_messages for each row
  execute function public.ambassadors_a2a_immutable_delegation();

-- All hosted wrappers take the same short transaction lock before any row lock.
-- Nonlocking grant lookup identifies the issuer only; it never authorizes work.
create function public.ambassadors_assert_a2a_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid
) returns timestamptz language plpgsql security invoker set search_path = '' as $$
declare
  v_issuer uuid;
  v_expires timestamptz;
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
     or p_customer is null or p_customer not in ('maya','jordan','priya') or p_delegation_id is null then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org || ':a2a-authority:' || p_customer, 0));
  select g.issuer_auth_user_id into v_issuer from public.agent_delegations g
   where g.id = p_delegation_id and g.org_id = p_org and g.customer_id = p_customer;
  if not found then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  perform 1 from public.auth_bindings b
   where b.auth_user_id = v_issuer and b.org_id = p_org and b.customer_id = p_customer
     and b.role = 'customer' and b.enabled for share;
  if not found then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  select g.expires_at into v_expires from public.agent_delegations g
   where g.id = p_delegation_id and g.org_id = p_org and g.customer_id = p_customer
     and g.issuer_auth_user_id = v_issuer and g.revoked_at is null for share;
  if not found then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  perform 1 from public.customers c where c.org_id = p_org and c.id = p_customer and c.consented for share;
  if not found or v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return v_expires;
end;
$$;

-- Also used before JS callbacks. Locks end with this RPC; none span JS work.
create function public.ambassadors_a2a_check_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid,
  p_message_id_hash text, p_task_id text
) returns void language plpgsql security invoker set search_path = '' as $$
declare v_expires timestamptz;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
  perform 1 from public.a2a_task_messages m
    join public.customer_agents ca on ca.org_id = m.org_id and ca.id = m.customer_agent_id
   where m.org_id = p_org and ca.customer_id = p_customer and m.task_id = p_task_id
     and m.message_id_hash = p_message_id_hash and m.delegation_id = p_delegation_id;
  if not found or v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
end;
$$;

-- Same canonical fingerprint and wire envelope as the existing claim RPC.
create function public.ambassadors_a2a_claim_with_delegation(
  p_org text,
  p_customer text,
  p_principal text,
  p_delegation_id uuid,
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
  v_grant_expires timestamptz;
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
  v_grant_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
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
    if v_message.delegation_id is distinct from p_delegation_id then
      raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
    end if;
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
      if v_grant_expires <= clock_timestamp() then
        raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
      end if;
      update public.a2a_task_messages set message_complete = true, last_task_version = v_task.version,
        updated_at = clock_timestamp()
       where org_id = p_org and customer_agent_id = v_agent_id and message_id_hash = p_message_id_hash
       returning * into v_message;
      if v_grant_expires <= clock_timestamp() then
        raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
      end if;
      return public.ambassadors_a2a_job_envelope(
        v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
        'replay', true, null, v_task.lease_fence, null, p_message_id_hash
      );
    end if;
    if v_task.lease_expires_at > clock_timestamp() then
      if v_grant_expires <= clock_timestamp() then
        raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
      end if;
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
        if v_task.status_state not in (3,4,5,7,8) and (p_mode <> 'checkpointed' or v_task.status_state <> 6) then
          raise exception using message = 'CONFLICT', detail = 'Only an explicit paused checkpoint can accept a new message.';
        end if;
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
          if v_grant_expires <= clock_timestamp() then
            raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
          end if;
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
      if v_grant_expires <= clock_timestamp() then
        raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
      end if;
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

    if v_grant_expires <= clock_timestamp() then

      raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';

    end if;

    insert into public.a2a_task_messages(
      org_id, customer_agent_id, task_id, message_id_hash, request_fingerprint,
      request_mode, request_task_id, request_context_id, expected_version, message_complete, last_task_version, delegation_id
    ) values (
      p_org, v_agent_id, v_task_id, p_message_id_hash, v_fingerprint,
      p_mode, p_request_task_id, p_request_context_id, p_expected_version, false, v_task.version, p_delegation_id
    ) returning * into v_message;
    if v_task.lease_expires_at > clock_timestamp() then
      if v_grant_expires <= clock_timestamp() then
        raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
      end if;
      return public.ambassadors_a2a_job_envelope(
        v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
        'busy', false, null, v_task.lease_fence, v_task.lease_expires_at, p_message_id_hash
      );
    end if;
    v_claim_state := 'claimed';
  end if;

  v_token := gen_random_uuid()::text;
  v_token_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex');
  v_expires_at := least(v_grant_expires, clock_timestamp() + make_interval(secs => p_lease_seconds));
  if v_grant_expires <= clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  update public.a2a_task_snapshots t set
    lease_message_id_hash = p_message_id_hash,
    lease_token_hash = v_token_hash,
    lease_fence = t.lease_fence + 1,
    lease_expires_at = v_expires_at,
    updated_at = clock_timestamp()
   where t.org_id = p_org and t.customer_agent_id = v_agent_id and t.task_id = v_task_id
  returning * into v_task;
  if v_grant_expires <= clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  update public.a2a_task_messages set last_task_version = v_task.version, updated_at = clock_timestamp()
   where org_id = p_org and customer_agent_id = v_agent_id and message_id_hash = p_message_id_hash
   returning * into v_message;
  if v_grant_expires <= clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return public.ambassadors_a2a_job_envelope(
    v_task.snapshot, v_task.version, v_task.checkpoint_step, v_task.job_mode,
    v_claim_state, v_message.message_complete, v_token, v_task.lease_fence, v_task.lease_expires_at,
    p_message_id_hash
  );
end;
$$;

-- Bind commits to the recorded message grant, then lock the task before calling
-- the canonical transition. Final expiry failure rolls back telemetry and state.
create function public.ambassadors_a2a_advance_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid,
  p_message_id_hash text, p_task_id text, p_expected_version bigint,
  p_lease_token text, p_lease_fence bigint, p_step text, p_response jsonb default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb; v_expires timestamptz;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
  perform public.ambassadors_a2a_check_with_delegation(p_org, p_customer, p_principal, p_delegation_id, p_message_id_hash, p_task_id);
  perform 1 from public.a2a_task_snapshots t
   where t.org_id = p_org and t.customer_id = p_customer and t.task_id = p_task_id for update;
  if not found then raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.'; end if;
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  v_result := public.ambassadors_a2a_checkpoint_advance(p_org, p_customer, p_principal,
    p_message_id_hash, p_task_id, p_expected_version, p_lease_token, p_lease_fence, p_step, p_response);
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return v_result;
end;
$$;

-- Owner cancel intentionally does not check saved budget/styles or originating grant.
create function public.ambassadors_a2a_cancel_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid, p_task_id text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb; v_expires timestamptz;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
  perform 1 from public.a2a_task_snapshots t
   where t.org_id = p_org and t.customer_id = p_customer and t.task_id = p_task_id for update;
  if not found then raise exception using message = 'NOT_FOUND', detail = 'The A2A task was not found.'; end if;
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  v_result := public.ambassadors_a2a_checkpoint_cancel(p_org, p_customer, p_principal, p_task_id);
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return v_result;
end;
$$;

create function public.ambassadors_a2a_load_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid, p_task_id text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb; v_expires timestamptz;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
  v_result := public.ambassadors_a2a_task_load(p_org, p_customer, p_task_id);
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return v_result;
end;
$$;

create function public.ambassadors_a2a_list_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid,
  p_context_id text, p_status integer, p_status_timestamp_after timestamptz,
  p_page_size integer, p_page_after_timestamp timestamptz, p_page_after_task_id text,
  p_include_artifacts boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb; v_expires timestamptz;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org, p_customer, p_principal, p_delegation_id);
  v_result := public.ambassadors_a2a_task_list(p_org, p_customer, p_context_id, p_status,
    p_status_timestamp_after, p_page_size, p_page_after_timestamp, p_page_after_task_id, p_include_artifacts);
  if v_expires <= pg_catalog.clock_timestamp() then
    raise exception using message = 'UNAUTHORIZED', detail = 'A valid customer delegation is required.';
  end if;
  return v_result;
end;
$$;

revoke all on function public.ambassadors_a2a_immutable_delegation(),
  public.ambassadors_assert_a2a_delegation(text,text,text,uuid),
  public.ambassadors_a2a_check_with_delegation(text,text,text,uuid,text,text),
  public.ambassadors_a2a_claim_with_delegation(text,text,text,uuid,text,text,jsonb,text,text,bigint,integer),
  public.ambassadors_a2a_advance_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,text,jsonb),
  public.ambassadors_a2a_cancel_with_delegation(text,text,text,uuid,text),
  public.ambassadors_a2a_load_with_delegation(text,text,text,uuid,text),
  public.ambassadors_a2a_list_with_delegation(text,text,text,uuid,text,integer,timestamptz,integer,timestamptz,text,boolean)
  from public, anon, authenticated;
grant execute on function public.ambassadors_a2a_immutable_delegation(),
  public.ambassadors_assert_a2a_delegation(text,text,text,uuid),
  public.ambassadors_a2a_check_with_delegation(text,text,text,uuid,text,text),
  public.ambassadors_a2a_claim_with_delegation(text,text,text,uuid,text,text,jsonb,text,text,bigint,integer),
  public.ambassadors_a2a_advance_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,text,jsonb),
  public.ambassadors_a2a_cancel_with_delegation(text,text,text,uuid,text),
  public.ambassadors_a2a_load_with_delegation(text,text,text,uuid,text),
  public.ambassadors_a2a_list_with_delegation(text,text,text,uuid,text,integer,timestamptz,integer,timestamptz,text,boolean)
  to service_role;
