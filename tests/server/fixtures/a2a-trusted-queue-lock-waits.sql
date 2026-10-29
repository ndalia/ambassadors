-- PREPARED ONLY / NOT EXECUTED. Interactive two-actor fixture, never auto-run.
-- Future runner supplies booleans below and derived fixture locators from memory.
-- All flags must be set, exactly one holder/waiter operation selected by runner.
-- No fixture value is a usable credential; lease_token is transient RPC input.
-- The holder intentionally leaves its transaction open. The approved runner
-- observes pg_blocking_pids / DB clock, then sends COMMIT or ROLLBACK separately.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'ambassadors_a2a_worker_queue_test' or coalesce(host(inet_server_addr()),'')<>'127.0.0.1' or inet_server_port()<>54329 then
    raise exception 'Exact fresh local queue test target required'; end if;
end $$;
set statement_timeout='25s';
set lock_timeout='20s';
\if :holder
begin;
set local role service_role;
\if :hold_task
select 1 from public.a2a_task_snapshots where task_id=:'task_id' and org_id='northline' for update;
\endif
\if :hold_message
select 1 from public.a2a_task_messages where customer_agent_id=:'agent_id'::uuid and message_id_hash=:'message_hash' for update;
\endif
\if :hold_queue
select 1 from ambassadors_worker_private.jobs where id=:'job_id'::uuid for update;
\endif
\if :hold_enrollment
select public.ambassadors_worker_enroll(:'agent_id'::uuid,:'message_hash',:'due_at'::timestamptz,:'deadline_at'::timestamptz) as internal_result \gset
\endif
\if :hold_revoke
select public.ambassadors_revoke_agent_delegation('northline','maya',:'grant_id'::uuid,:'revoke_key') as internal_result \gset
\endif
\if :hold_consent
update public.customers set consented=false where org_id='northline' and id='maya';
\endif
\if :hold_cancel
select public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',:'grant_id'::uuid,:'task_id') as internal_result \gset
\endif
\if :hold_renew
select public.ambassadors_worker_renew(:'job_id'::uuid,:revision,:version,:fence,:'lease_token') as internal_result \gset
\endif
\if :hold_claim
select public.ambassadors_worker_take_due('maya',:batch_size) as internal_result \gset
\endif
\if :hold_advance
select public.ambassadors_worker_advance(:'job_id'::uuid,:revision,:version,:fence,:'lease_token',:'step',:'response'::jsonb) as internal_result \gset
\endif
set local role neha;
select pg_backend_pid() as holder_pid \gset
\echo HOLDER_BARRIER_READY
-- A can now observe B without releasing any transaction locks:
-- select wait_event_type='Lock' and :holder_pid=any(pg_blocking_pids(pid))
-- from pg_stat_activity where pid=:waiter_pid;
-- select clock_timestamp()>=:'recorded_expiry'::timestamptz;
-- No sleep or forced expiry. Runner sends COMMIT only after required predicates.
\else
set role service_role;
select pg_backend_pid() as waiter_pid \gset
\echo WAITER_READY
\if :wait_enrollment
select public.ambassadors_worker_enroll(:'agent_id'::uuid,:'message_hash',:'due_at'::timestamptz,:'deadline_at'::timestamptz) as internal_result \gset
\endif
\if :wait_revoke
select public.ambassadors_revoke_agent_delegation('northline','maya',:'grant_id'::uuid,:'revoke_key') as internal_result \gset
\endif
\if :wait_cancel
select public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',:'grant_id'::uuid,:'task_id') as internal_result \gset
\endif
\if :wait_claim
select public.ambassadors_worker_take_due('maya',:batch_size) as internal_result \gset
\endif
\if :wait_renew
select public.ambassadors_worker_renew(:'job_id'::uuid,:revision,:version,:fence,:'lease_token') as internal_result \gset
\endif
\if :wait_advance
select public.ambassadors_worker_advance(:'job_id'::uuid,:revision,:version,:fence,:'lease_token',:'step',:'response'::jsonb) as internal_result \gset
\endif
\if :wait_defer
select public.ambassadors_worker_defer(:'job_id'::uuid,:revision,:version,:fence,:'lease_token',:'retry_at'::timestamptz) as internal_result \gset
\endif
\if :wait_stop
select public.ambassadors_worker_stop(:'job_id'::uuid,:revision,:version,:fence,:'lease_token',:'stop_code') as internal_result \gset
\endif
\echo WAITER_STATEMENT_SETTLED
\endif
-- A future runner must assert expected bounded error codes or canonical/queue
-- digest changes. This fixture alone never treats completion as a passing test.
-- Do not echo internal_result or lease_token; discard/sanitize raw stderr.
