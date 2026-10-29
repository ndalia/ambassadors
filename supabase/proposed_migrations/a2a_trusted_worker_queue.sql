-- UNAPPLIED CANDIDATE, NOT EXECUTED. Pair with a2a_trusted_worker_queue_rpcs.sql.
-- Prerequisites: 14 baseline migrations + existing-grant binding proposal.
-- Renewal RPC, enrollment semantics and queue RPCs need separate review/approval.
-- No payload, memory, bearer, raw lease token or parallel authority record.
create schema ambassadors_worker_private;
revoke all on schema ambassadors_worker_private from public,anon,authenticated;
grant usage on schema ambassadors_worker_private to service_role;

create table ambassadors_worker_private.jobs (
  id uuid primary key default gen_random_uuid(),
  org_id text not null check (org_id='northline'),
  customer_agent_id uuid not null,
  task_id text not null,
  message_id_hash text not null check (message_id_hash ~ '^[0-9a-f]{64}$'),
  delegation_id uuid not null,
  enrolled_due_at timestamptz not null check (isfinite(enrolled_due_at)),
  due_at timestamptz not null check (isfinite(due_at)),
  deadline_at timestamptz not null check (isfinite(deadline_at)),
  attempt integer not null default 0,
  max_attempts integer not null default 3 check (max_attempts=3),
  revision bigint not null default 1 check (revision between 1 and 9007199254740991),
  state text not null default 'ready' check (state in ('ready','leased','retry','completed','stopped')),
  claimed_version integer check (claimed_version>=0),
  claimed_fence bigint check (claimed_fence between 1 and 9007199254740991),
  lease_seconds integer not null default 30 check (lease_seconds between 10 and 60),
  last_error text check (last_error in ('TRANSIENT_PRETERMINAL','COMMIT_UNCERTAIN','STEP_FAILED',
    'AUTHORITY_ENDED','PROFILE_CONSENT_ENDED','CANCELED','FENCED','DEADLINE','RETRY_EXHAUSTED')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (org_id,customer_agent_id,message_id_hash),
  foreign key (org_id,customer_agent_id,message_id_hash)
    references public.a2a_task_messages(org_id,customer_agent_id,message_id_hash) on delete cascade,
  foreign key (org_id,customer_agent_id,task_id)
    references public.a2a_task_snapshots(org_id,customer_agent_id,task_id) on delete cascade,
  check (attempt between 0 and max_attempts),
  check (deadline_at>created_at and deadline_at<=created_at+interval '5 minutes' and due_at>=enrolled_due_at and due_at<deadline_at),
  check ((claimed_version is null)=(claimed_fence is null)),
  check (state<>'leased' or (attempt>0 and claimed_version is not null and claimed_fence is not null))
);
comment on column ambassadors_worker_private.jobs.delegation_id is
  'Immutable journal-derived grant tombstone, not an authority or credential. Deliberately no FK to grants.';
comment on table ambassadors_worker_private.jobs is
  'Proposed metadata-only queue. Grant/profile/lease eligibility is NOT established by a queue row. Enrollment and fenced RPCs are still required.';

create index jobs_due_idx on ambassadors_worker_private.jobs
  (org_id,due_at,id) where state in ('ready','retry','leased');
alter table ambassadors_worker_private.jobs enable row level security;
revoke all on ambassadors_worker_private.jobs from public,anon,authenticated;
grant select,insert,update on ambassadors_worker_private.jobs to service_role;
create policy jobs_service_role on ambassadors_worker_private.jobs
  for all to service_role using (true) with check (true);

-- Integrity only. This is not live grant validation or background enrollment permission.
create function ambassadors_worker_private.guard_job_identity()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if row(new.id,new.org_id,new.customer_agent_id,new.task_id,new.message_id_hash,new.delegation_id,
      new.enrolled_due_at,new.deadline_at,new.max_attempts,new.lease_seconds,new.created_at) is distinct from
      row(old.id,old.org_id,old.customer_agent_id,old.task_id,old.message_id_hash,old.delegation_id,
      old.enrolled_due_at,old.deadline_at,old.max_attempts,old.lease_seconds,old.created_at) then
      raise exception using message='UNAUTHORIZED',detail='Enrolled operation and limits are immutable.';
    end if;
  elsif not exists (select 1 from public.a2a_task_messages m
    join public.customer_agents a on a.org_id=m.org_id and a.id=m.customer_agent_id
    join public.a2a_task_snapshots t on t.org_id=m.org_id and t.customer_agent_id=m.customer_agent_id
      and t.task_id=m.task_id and t.customer_id=a.customer_id
    where m.org_id=new.org_id and m.customer_agent_id=new.customer_agent_id
      and m.message_id_hash=new.message_id_hash and m.task_id=new.task_id
      and m.delegation_id=new.delegation_id and m.request_mode='sync' and not m.message_complete
      and t.job_mode='sync' and t.status_state=2 and t.checkpoint_step in ('queued','profile_loaded')
      and t.job_input is not null) then
    raise exception using message='UNAUTHORIZED',detail='An existing bound synchronous operation is required.';
  end if;
  return new;
end;
$$;
create trigger jobs_immutable_identity before insert or update
  on ambassadors_worker_private.jobs for each row
  execute function ambassadors_worker_private.guard_job_identity();
revoke all on function ambassadors_worker_private.guard_job_identity() from public,anon,authenticated;
grant execute on function ambassadors_worker_private.guard_job_identity() to service_role;
-- Queue RPCs are provided in the separate, also-unapplied RPC candidate.
-- Do not expose this private schema or activate enrollment before explicit policy approval.
