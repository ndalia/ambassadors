-- PREPARED ONLY / NOT EXECUTED. Future approved fresh queue DB only.
-- Requires a genuinely live, leased first-attempt fixture supplied by the runner.
-- Locators and lease_token are transient psql variables; never print/save them.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database()<>'ambassadors_a2a_worker_queue_test' or coalesce(host(inet_server_addr()),'')<>'127.0.0.1' or inet_server_port()<>54329 then
    raise exception 'Exact fresh local queue test target required'; end if;
end $$;
set local role service_role;
-- This empty temporary metadata relation initializes the session temp namespace.
-- No token, payload or private memory is stored in it.
create temporary table queue_reason_test_marker(id integer) on commit drop;
create function pg_temp.assert_bad_stop(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text,p_code text)
returns void language plpgsql security invoker set search_path='' as $$
declare before_hash text; after_hash text; before_events bigint; before_orders bigint;
begin
  if public.ambassadors_worker_inspect(p_id,p_revision,p_version,p_fence,p_token)<>'ready'
    or not exists(select 1 from ambassadors_worker_private.jobs where id=p_id and attempt=1 and deadline_at>clock_timestamp()) then
    raise exception 'Live first-attempt fixture required for reason mismatch proof'; end if;
  select md5(q::text||t::text||m::text) into before_hash from ambassadors_worker_private.jobs q
    join public.a2a_task_snapshots t on t.org_id=q.org_id and t.customer_agent_id=q.customer_agent_id and t.task_id=q.task_id
    join public.a2a_task_messages m on m.org_id=q.org_id and m.customer_agent_id=q.customer_agent_id and m.message_id_hash=q.message_id_hash where q.id=p_id;
  select count(*) into before_events from public.agent_events; select count(*) into before_orders from public.orders;
  begin
    perform public.ambassadors_worker_stop(p_id,p_revision,p_version,p_fence,p_token,p_code);
    raise exception 'Expected reason denial did not occur';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  select md5(q::text||t::text||m::text) into after_hash from ambassadors_worker_private.jobs q
    join public.a2a_task_snapshots t on t.org_id=q.org_id and t.customer_agent_id=q.customer_agent_id and t.task_id=q.task_id
    join public.a2a_task_messages m on m.org_id=q.org_id and m.customer_agent_id=q.customer_agent_id and m.message_id_hash=q.message_id_hash where q.id=p_id;
  if before_hash is distinct from after_hash or (select count(*) from public.agent_events)<>before_events or (select count(*) from public.orders)<>before_orders then
    raise exception 'Rejected stop reason mutated state or fabricated effects'; end if;
end $$;
revoke all on function pg_temp.assert_bad_stop(uuid,bigint,integer,bigint,text,text) from public,anon,authenticated;
grant execute on function pg_temp.assert_bad_stop(uuid,bigint,integer,bigint,text,text) to service_role;
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','CANCELED');
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','PROFILE_CONSENT_ENDED');
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','DEADLINE');
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','RETRY_EXHAUSTED');
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','AUTHORITY_ENDED');
select pg_temp.assert_bad_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token','FENCED');
rollback;
