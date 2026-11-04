-- Additive synthetic campaign batches. This migration never calls a provider or mutates commerce.
create schema if not exists ambassadors_local_campaign_batches;
revoke all on schema ambassadors_local_campaign_batches from public,anon,authenticated;
grant usage on schema ambassadors_local_campaign_batches to service_role;

create table if not exists ambassadors_local_campaign_batches.batches(
 id uuid primary key default gen_random_uuid(),
 org_id text not null references public.organizations(id),
 actor_id text not null check(actor_id in ('operator_demo','manager_demo')),
 name text not null,
 source_version text not null,
 content text not null,
 content_digest text not null check(content_digest ~ '^[a-f0-9]{64}$'),
 state text not null default 'draft' check(state in ('draft','queued','running','completed','cancelled','needs_attention')),
 version integer not null default 1 check(version>0),
 recipient_count integer not null default 0 check(recipient_count between 0 and 10000),
 launched_by text,
 approved_content_digest text,
 approved_recipient_count integer,
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 launched_at timestamptz,
 cancelled_at timestamptz,
 unique(org_id,id)
);
create table if not exists ambassadors_local_campaign_batches.recipients(
 id uuid primary key default gen_random_uuid(),
 batch_id uuid not null references ambassadors_local_campaign_batches.batches(id) on delete cascade,
 customer_id text not null,
 sequence integer not null check(sequence>0 and sequence<=10000),
 state text not null default 'queued' check(state in ('queued','running','accepted','failed','needs_attention','cancelled')),
 attempt integer not null default 0 check(attempt>=0),
 next_attempt_at timestamptz not null default clock_timestamp(),
 owner uuid,
 fence bigint not null default 0,
 lease_until timestamptz,
 last_error_code text,
 provider_receipt_id uuid,
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(batch_id,customer_id),
 unique(batch_id,sequence)
);
create table if not exists ambassadors_local_campaign_batches.mutations(
 id uuid primary key default gen_random_uuid(),
 idempotency_key text not null,
 org_id text not null,
 actor_id text not null,
 action text not null,
 batch_id uuid not null references ambassadors_local_campaign_batches.batches(id) on delete cascade,
 fingerprint text not null,
 response jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 unique(org_id,actor_id,action,idempotency_key)
);
create table if not exists ambassadors_local_campaign_batches.config(
 id boolean primary key default true check(id),
 max_concurrency integer not null default 2 check(max_concurrency between 1 and 20),
 retry_limit integer not null default 2 check(retry_limit between 0 and 5),
 max_per_second integer not null default 1000 check(max_per_second between 1 and 10000),
 next_dispatch_at timestamptz not null default clock_timestamp()
);
insert into ambassadors_local_campaign_batches.config(id) values(true) on conflict(id) do nothing;

alter table ambassadors_local_campaign_batches.batches enable row level security;
alter table ambassadors_local_campaign_batches.recipients enable row level security;
alter table ambassadors_local_campaign_batches.mutations enable row level security;
alter table ambassadors_local_campaign_batches.config enable row level security;
revoke all on all tables in schema ambassadors_local_campaign_batches from public,anon,authenticated,service_role;
grant select,insert,update on ambassadors_local_campaign_batches.batches to service_role;
grant select,insert,update on ambassadors_local_campaign_batches.recipients to service_role;
grant select,insert on ambassadors_local_campaign_batches.mutations to service_role;
grant select,update on ambassadors_local_campaign_batches.config to service_role;
do $$ declare t text; begin
  foreach t in array array['batches','recipients','mutations','config'] loop
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_campaign_batches' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_campaign_batches.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create index if not exists campaign_batches_created on ambassadors_local_campaign_batches.batches(org_id,id);
create index if not exists campaign_batches_recipients_page on ambassadors_local_campaign_batches.recipients(batch_id,sequence,id);
create index if not exists campaign_batches_recipients_batch_state_sequence on ambassadors_local_campaign_batches.recipients(batch_id,state,sequence,id);
create index if not exists campaign_batches_recipients_due on ambassadors_local_campaign_batches.recipients(state,next_attempt_at,created_at,id);
create index if not exists campaign_batches_customer_order on ambassadors_local_campaign_batches.recipients(customer_id,created_at,id);

create or replace function ambassadors_local_campaign_batches.digest(p_source_version text,p_content text)
returns text language sql immutable security invoker set search_path=pg_catalog,public as $$
  select encode(public.digest(convert_to(p_source_version||chr(31)||p_content,'UTF8'),'sha256'),'hex');
$$;

create or replace function ambassadors_local_campaign_batches.receipt(b ambassadors_local_campaign_batches.batches)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',b.id,'name',b.name,'sourceVersion',b.source_version,'contentDigest',b.content_digest,
    'recipientCount',b.recipient_count,'chunkSize',100,'state',b.state,'version',b.version,'createdAt',b.created_at);
$$;

create or replace function ambassadors_local_campaign_batches.detail(b ambassadors_local_campaign_batches.batches)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select ambassadors_local_campaign_batches.receipt(b)||jsonb_build_object('content',b.content,
    'completedCount',counts.completed_count,'failedCount',counts.failed_count,'attentionCount',counts.attention_count,
    'cancelledCount',counts.cancelled_count,'queuedCount',counts.queued_count,'runningCount',counts.running_count,
    'launchedAt',b.launched_at,'cancelledAt',b.cancelled_at)
  from (select count(*) filter (where r.state='accepted') as completed_count,
               count(*) filter (where r.state='failed') as failed_count,
               count(*) filter (where r.state='needs_attention') as attention_count,
               count(*) filter (where r.state='cancelled') as cancelled_count,
               count(*) filter (where r.state='queued') as queued_count,
               count(*) filter (where r.state='running') as running_count
          from ambassadors_local_campaign_batches.recipients r where r.batch_id=b.id) counts;
$$;

create or replace function ambassadors_local_campaign_batches.refresh_batch(p_id uuid)
returns void language plpgsql security invoker set search_path=pg_catalog as $$
declare current_state text; next_state text;
begin
  select state into current_state from ambassadors_local_campaign_batches.batches where id=p_id for update;
  if not found or current_state='draft' then return; end if;
  if exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=p_id and state in ('needs_attention','failed')) then next_state:='needs_attention';
  elsif exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=p_id and state in ('queued','running')) then next_state:='running';
  elsif exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=p_id and state='cancelled') then next_state:='cancelled';
  else next_state:='completed'; end if;
  if current_state is distinct from next_state then update ambassadors_local_campaign_batches.batches set state=next_state,version=version+1,updated_at=clock_timestamp() where id=p_id; end if;
end $$;

create or replace function ambassadors_local_campaign_batches.recipient_dto(r ambassadors_local_campaign_batches.recipients)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'batchId',r.batch_id,'customerId',r.customer_id,'sequence',r.sequence,'state',r.state,
    'attempt',r.attempt,'nextAttemptAt',r.next_attempt_at,'leaseExpiresAt',r.lease_until,'lastErrorCode',r.last_error_code,
    'providerReceiptId',r.provider_receipt_id,'updatedAt',r.updated_at);
$$;

create or replace function ambassadors_local_campaign_batches.save_mutation(p_key text,p_org text,p_actor text,p_action text,p_batch uuid,p_fingerprint text,p_response jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin
  insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response)
    values(p_key,p_org,p_actor,p_action,p_batch,p_fingerprint,p_response);
  return p_response;
exception when unique_violation then
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action=p_action and fingerprint=p_fingerprint) then
    return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action=p_action);
  end if;
  raise exception 'CONFLICT';
end $$;

create or replace function public.ambassadors_campaign_batch_create(p_org text,p_actor text,p_name text,p_source_version text,p_content text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; fp text; response jsonb;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_name is null or length(trim(p_name)) not between 1 and 120 or p_name ~ '[[:cntrl:]]'
    or p_source_version is null or length(trim(p_source_version)) not between 1 and 120 or p_source_version ~ '[[:cntrl:]]'
    or p_content is null or length(p_content) not between 1 and 16000 or p_content ~ '[[:cntrl:]]'
    or p_key is null or length(trim(p_key)) not between 8 and 160 or p_key<>trim(p_key) then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'create'||chr(31)||trim(p_name)||chr(31)||trim(p_source_version)||chr(31)||p_content,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-create:'||p_org||':'||p_actor||':'||p_key,0));
  -- The mutation table is the authoritative idempotency store for create actions.
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='create') then
    if (select fingerprint from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='create')<>fp then raise exception 'CONFLICT'; end if;
    return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='create');
  end if;
  insert into ambassadors_local_campaign_batches.batches(org_id,actor_id,name,source_version,content,content_digest)
    values(p_org,p_actor,trim(p_name),trim(p_source_version),p_content,ambassadors_local_campaign_batches.digest(trim(p_source_version),p_content)) returning * into b;
  response:=ambassadors_local_campaign_batches.receipt(b);
  insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'create',b.id,fp,response);
  perform public.ambassadors_emit_event(p_org,null,'campaign_batch_created',case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','campaign_batch',null,null,'Synthetic campaign draft created.',jsonb_build_object('batchId',b.id));
  return response;
end $$;

create or replace function public.ambassadors_campaign_batch_append(p_org text,p_actor text,p_id uuid,p_expected_version integer,p_customers text[],p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; c text; ids text[]; response jsonb; fp text;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(trim(p_key)) not between 8 and 160
    or p_key<>trim(p_key) or p_customers is null or cardinality(p_customers) not between 1 and 100
    or exists(select 1 from unnest(p_customers) x where x is null or length(x) not between 1 and 120 or x<>trim(x) or x ~ '[[:cntrl:]]')
    or (select count(distinct x) from unnest(p_customers) x)<>cardinality(p_customers) then raise exception 'INVALID_INPUT'; end if;
  ids:=(select array_agg(x order by x collate "C") from unnest(p_customers) x);
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'append'||chr(31)||p_id::text||chr(31)||p_expected_version::text||chr(31)||array_to_string(ids,chr(31)),'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-append:'||p_org||':'||p_actor||':'||p_key,0));
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='append') then
    if (select fingerprint from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='append')<>fp then raise exception 'CONFLICT'; end if;
    return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='append');
  end if;
  select * into b from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if b.state<>'draft' or b.version<>p_expected_version then raise exception 'CONFLICT'; end if;
  if b.recipient_count+cardinality(ids)>10000 then raise exception 'INVALID_INPUT'; end if;
  if (select count(*) from public.customers where org_id=p_org and id=any(ids))<>cardinality(ids) then raise exception 'NOT_FOUND'; end if;
  if exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=b.id and customer_id=any(ids)) then raise exception 'CONFLICT'; end if;
  foreach c in array ids loop
    insert into ambassadors_local_campaign_batches.recipients(batch_id,customer_id,sequence) values(b.id,c,b.recipient_count+1);
    b.recipient_count:=b.recipient_count+1;
  end loop;
  update ambassadors_local_campaign_batches.batches set recipient_count=b.recipient_count,version=version+1,updated_at=clock_timestamp() where id=b.id returning * into b;
  response:=ambassadors_local_campaign_batches.detail(b);
  insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'append',b.id,fp,response);
  return response;
end $$;

create or replace function public.ambassadors_campaign_batch_get(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  select * into b from ambassadors_local_campaign_batches.batches where org_id=p_org and id=p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_campaign_batches.detail(b);
end $$;

create or replace function public.ambassadors_campaign_batch_list(p_org text,p_actor text,p_limit integer default 20,p_after uuid default null,p_state text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_limit not between 1 and 20 or (p_state is not null and p_state not in ('draft','queued','running','completed','cancelled','needs_attention')) then raise exception 'INVALID_INPUT'; end if;
  with matching as materialized(select * from ambassadors_local_campaign_batches.batches where org_id=p_org and (p_state is null or state=p_state)),
  limited as(select * from matching where p_after is null or id>p_after order by id limit p_limit+1)
  select jsonb_build_object('asOf',statement_timestamp(),'items',coalesce((select jsonb_agg(ambassadors_local_campaign_batches.receipt(b) order by b.id) from limited b limit p_limit+1),'[]'::jsonb),
    'total',(select count(*) from matching),'hasMore',(select count(*)>p_limit from limited)) into result;
  return result;
end $$;

create or replace function public.ambassadors_campaign_batch_recipients(p_org text,p_actor text,p_id uuid,p_limit integer default 50,p_after_sequence integer default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_limit not between 1 and 50 or p_after_sequence is not null and p_after_sequence<0 then raise exception 'INVALID_INPUT'; end if;
  if not exists(select 1 from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org) then raise exception 'NOT_FOUND'; end if;
  with matching as materialized(select * from ambassadors_local_campaign_batches.recipients where batch_id=p_id),
  limited as(select * from matching where p_after_sequence is null or sequence>p_after_sequence order by sequence limit p_limit+1)
  select jsonb_build_object('asOf',statement_timestamp(),'items',coalesce((select jsonb_agg(ambassadors_local_campaign_batches.recipient_dto(r) order by r.sequence) from limited r limit p_limit+1), '[]'::jsonb),
    'total',(select count(*) from matching),'hasMore',(select count(*)>p_limit from limited)) into result;
  return result;
end $$;

create or replace function public.ambassadors_campaign_batch_launch(p_org text,p_actor text,p_id uuid,p_expected_version integer,p_content_digest text,p_recipient_count integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; response jsonb; fp text;
begin
  if p_org is distinct from 'northline' or p_actor<>'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 or p_content_digest is null or p_content_digest !~ '^[a-f0-9]{64}$' or p_recipient_count is null or p_recipient_count<1 or p_key is null or length(trim(p_key)) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'launch'||chr(31)||p_id::text||chr(31)||p_expected_version::text||chr(31)||p_content_digest||chr(31)||p_recipient_count::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-launch:'||p_org||':'||p_actor||':'||p_key,0));
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='launch') then
    if (select fingerprint from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='launch')<>fp then raise exception 'CONFLICT'; end if;
    return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='launch');
  end if;
  select * into b from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if b.state<>'draft' or b.version<>p_expected_version or b.content_digest<>p_content_digest or b.recipient_count<>p_recipient_count then raise exception 'CONFLICT'; end if;
  update ambassadors_local_campaign_batches.batches set state='queued',version=version+1,launched_by=p_actor,approved_content_digest=b.content_digest,approved_recipient_count=b.recipient_count,launched_at=clock_timestamp(),updated_at=clock_timestamp() where id=b.id returning * into b;
  response:=jsonb_build_object('batchId',b.id,'state',b.state,'version',b.version,'affectedRecipients',b.recipient_count,'idempotencyKey',p_key);
  insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'launch',b.id,fp,response);
  return response;
end $$;

create or replace function public.ambassadors_campaign_batch_cancel(p_org text,p_actor text,p_id uuid,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; affected integer; response jsonb; fp text;
begin
  if p_org is distinct from 'northline' or p_actor<>'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(trim(p_key)) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'cancel'||chr(31)||p_id::text||chr(31)||p_expected_version::text,'sha256'),'hex'); perform pg_advisory_xact_lock(hashtextextended('campaign-batch-cancel:'||p_org||':'||p_actor||':'||p_key,0));
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='cancel') then
    if (select m.fingerprint from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='cancel')<>fp then raise exception 'CONFLICT'; end if; return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='cancel');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-fake-transport:northline',0));
  select * into b from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org for update; if not found then raise exception 'NOT_FOUND'; end if;
  if b.version<>p_expected_version or b.state not in ('queued','running','needs_attention') then raise exception 'CONFLICT'; end if;
  update ambassadors_local_campaign_batches.recipients set state='cancelled',owner=null,lease_until=null,updated_at=clock_timestamp() where batch_id=b.id and state='queued'; get diagnostics affected=row_count;
  update ambassadors_local_campaign_batches.batches set cancelled_at=clock_timestamp(),updated_at=clock_timestamp() where id=b.id returning * into b;
  perform ambassadors_local_campaign_batches.refresh_batch(b.id);
  select * into b from ambassadors_local_campaign_batches.batches where id=b.id;
  response:=jsonb_build_object('batchId',b.id,'state',b.state,'version',b.version,'affectedRecipients',affected,'idempotencyKey',p_key); insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'cancel',b.id,fp,response); return response;
end $$;

create or replace function public.ambassadors_campaign_batch_replay(p_org text,p_actor text,p_id uuid,p_expected_version integer,p_recipients uuid[],p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; affected integer; response jsonb; fp text;
begin
  if p_org is distinct from 'northline' or p_actor<>'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 or p_recipients is null or cardinality(p_recipients) not between 1 and 100 or p_key is null or length(trim(p_key)) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'replay'||chr(31)||p_id::text||chr(31)||p_expected_version::text||chr(31)||array_to_string(p_recipients::text[],chr(31)),'sha256'),'hex'); perform pg_advisory_xact_lock(hashtextextended('campaign-batch-replay:'||p_org||':'||p_actor||':'||p_key,0));
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='replay') then
    if (select m.fingerprint from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='replay')<>fp then raise exception 'CONFLICT'; end if; return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='replay');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-fake-transport:northline',0));
  select * into b from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org for update; if not found then raise exception 'NOT_FOUND'; end if;
  if b.version<>p_expected_version or b.state in ('draft','cancelled','completed') then raise exception 'CONFLICT'; end if;
  if (select count(*) from ambassadors_local_campaign_batches.recipients where batch_id=b.id and id=any(p_recipients))<>cardinality(p_recipients) then raise exception 'NOT_FOUND'; end if;
  if exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=b.id and id=any(p_recipients) and (state<>'failed' or last_error_code<>'FAKE_PROVIDER_REJECTED')) then raise exception 'CONFLICT'; end if;
  if exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=b.id and id=any(p_recipients) and attempt >= (select retry_limit from ambassadors_local_campaign_batches.config where id)) then raise exception 'CONFLICT'; end if;
  update ambassadors_local_campaign_batches.recipients set state='queued',attempt=attempt,owner=null,lease_until=null,next_attempt_at=clock_timestamp()+make_interval(secs=>(10 + (get_byte(public.digest(convert_to(id::text||':'||attempt::text,'UTF8'),'sha256'),'0') % 11))),updated_at=clock_timestamp() where batch_id=b.id and id=any(p_recipients); get diagnostics affected=row_count;
  update ambassadors_local_campaign_batches.batches set updated_at=clock_timestamp() where id=b.id;
  perform ambassadors_local_campaign_batches.refresh_batch(b.id);
  select * into b from ambassadors_local_campaign_batches.batches where id=b.id;
  response:=jsonb_build_object('batchId',b.id,'state',b.state,'version',b.version,'affectedRecipients',affected,'idempotencyKey',p_key); insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'replay',b.id,fp,response); return response;
end $$;

create or replace function public.ambassadors_campaign_batch_claim(p_owner uuid,p_batch_id uuid default null,p_lease_seconds integer default 120)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_campaign_batches.recipients%rowtype; b ambassadors_local_campaign_batches.batches%rowtype; expired_batch uuid; candidate_batch uuid; max_running integer; retry_limit integer; dispatch_rate integer; next_dispatch_at timestamptz;
begin
  if p_owner is null or p_lease_seconds not between 30 and 600 then raise exception 'INVALID_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-fake-transport:northline',0));
  update ambassadors_local_campaign_batches.recipients set state='needs_attention',last_error_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,updated_at=clock_timestamp()
    where state='running' and lease_until<clock_timestamp();
  for expired_batch in select distinct batch_id from ambassadors_local_campaign_batches.recipients where state='needs_attention' and last_error_code='PROVIDER_OUTCOME_UNKNOWN' and lease_until is null loop
    perform ambassadors_local_campaign_batches.refresh_batch(expired_batch);
  end loop;
  select c.max_concurrency,c.retry_limit,c.max_per_second,c.next_dispatch_at into max_running,retry_limit,dispatch_rate,next_dispatch_at from ambassadors_local_campaign_batches.config c where c.id;
  if (select count(*) from ambassadors_local_campaign_batches.recipients where state='running')>=max_running then return null; end if;
  select cb.id into candidate_batch
    from ambassadors_local_campaign_batches.batches cb
    where cb.org_id='northline' and cb.state in ('queued','running') and (p_batch_id is null or cb.id=p_batch_id)
      and exists(select 1 from ambassadors_local_campaign_batches.recipients cr
        where cr.batch_id=cb.id and cr.state='queued' and cr.next_attempt_at<=clock_timestamp() and cr.attempt < retry_limit
          and not exists(select 1 from ambassadors_local_campaign_batches.recipients prior join ambassadors_local_campaign_batches.batches pb on pb.id=prior.batch_id where prior.customer_id=cr.customer_id and pb.state<>'draft' and prior.state in ('queued','running','failed','needs_attention') and (pb.created_at,prior.sequence,pb.id,prior.id)<(cb.created_at,cr.sequence,cb.id,cr.id)))
    order by cb.updated_at,cb.created_at,cb.id limit 1 for update skip locked;
  if not found then return null; end if;
  if next_dispatch_at>clock_timestamp() then return null; end if;
  select cr.* into r from ambassadors_local_campaign_batches.recipients cr
    where cr.batch_id=candidate_batch and cr.state='queued' and cr.next_attempt_at<=clock_timestamp() and cr.attempt < retry_limit
      and not exists(select 1 from ambassadors_local_campaign_batches.batches cb join ambassadors_local_campaign_batches.recipients prior on prior.customer_id=cr.customer_id join ambassadors_local_campaign_batches.batches pb on pb.id=prior.batch_id where cb.id=candidate_batch and pb.state<>'draft' and prior.state in ('queued','running','failed','needs_attention') and (pb.created_at,prior.sequence,pb.id,prior.id)<(cb.created_at,cr.sequence,cb.id,cr.id))
    order by cr.sequence,cr.id limit 1 for update skip locked;
  if not found then return null; end if;
  update ambassadors_local_campaign_batches.config c set next_dispatch_at=greatest(c.next_dispatch_at,clock_timestamp())+make_interval(secs=>1.0/dispatch_rate) where c.id;
  update ambassadors_local_campaign_batches.recipients set state='running',owner=p_owner,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),updated_at=clock_timestamp() where id=r.id returning * into r;
  update ambassadors_local_campaign_batches.batches set state='running',updated_at=clock_timestamp() where id=r.batch_id;
  return jsonb_build_object('recipient',ambassadors_local_campaign_batches.recipient_dto(r),'owner',p_owner,'fence',r.fence,'batchId',r.batch_id,'customerId',r.customer_id,'attempt',r.attempt);
end $$;

create or replace function public.ambassadors_campaign_batch_settle(p_id uuid,p_owner uuid,p_fence bigint,p_outcome text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_campaign_batches.recipients%rowtype; b ambassadors_local_campaign_batches.batches%rowtype; next_state text; code text; receipt uuid:=null; response jsonb;
begin
  if p_id is null or p_owner is null or p_fence is null or p_outcome not in ('accepted','failed','unknown') then raise exception 'INVALID_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-fake-transport:northline',0));
  select * into r from ambassadors_local_campaign_batches.recipients where id=p_id for update;
  if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT'; end if;
  if p_outcome='accepted' then next_state:='accepted'; code:=null; receipt:=gen_random_uuid(); elsif p_outcome='failed' then next_state:='failed'; code:='FAKE_PROVIDER_REJECTED'; else next_state:='needs_attention'; code:='PROVIDER_OUTCOME_UNKNOWN'; end if;
  update ambassadors_local_campaign_batches.recipients set state=next_state,provider_receipt_id=receipt,last_error_code=code,owner=null,lease_until=null,updated_at=clock_timestamp() where id=r.id returning * into r;
  -- Accepted work keeps a running batch running until its last queued/running
  -- recipient settles. Avoid rescanning the whole batch for every receipt.
  if p_outcome<>'accepted' or not exists(select 1 from ambassadors_local_campaign_batches.recipients where batch_id=r.batch_id and state in ('queued','running')) then
    perform ambassadors_local_campaign_batches.refresh_batch(r.batch_id);
  end if;
  select * into b from ambassadors_local_campaign_batches.batches where id=r.batch_id;
  response:=ambassadors_local_campaign_batches.detail(b)||jsonb_build_object('recipient',ambassadors_local_campaign_batches.recipient_dto(r)); return response;
end $$;

create or replace function public.ambassadors_campaign_batch_tick(p_org text,p_actor text,p_id uuid,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare b ambassadors_local_campaign_batches.batches%rowtype; claim jsonb; settled jsonb; response jsonb; fp text; owner uuid:=gen_random_uuid();
begin
  if p_org is distinct from 'northline' or p_actor<>'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(trim(p_key)) not between 8 and 160 or p_key<>trim(p_key) then raise exception 'INVALID_INPUT'; end if;
  fp:=encode(public.digest(p_org||chr(31)||p_actor||chr(31)||'tick'||chr(31)||p_id::text||chr(31)||p_expected_version::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-tick:'||p_org||':'||p_actor||':'||p_key,0));
  if exists(select 1 from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='tick') then
    if (select fingerprint from ambassadors_local_campaign_batches.mutations where idempotency_key=p_key and org_id=p_org and actor_id=p_actor and action='tick')<>fp then raise exception 'CONFLICT'; end if;
    return (select m.response from ambassadors_local_campaign_batches.mutations m where m.idempotency_key=p_key and m.org_id=p_org and m.actor_id=p_actor and m.action='tick');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign-batch-fake-transport:northline',0));
  select * into b from ambassadors_local_campaign_batches.batches where id=p_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if b.version<>p_expected_version or b.state not in ('queued','running') then raise exception 'CONFLICT'; end if;
  claim:=public.ambassadors_campaign_batch_claim(owner,p_id,120);
  if claim is null then
    response:=jsonb_build_object('processed',false,'batchId',b.id,'state',b.state,'version',b.version,'recipientId',null,'idempotencyKey',p_key);
  else
    settled:=public.ambassadors_campaign_batch_settle((claim->'recipient'->>'id')::uuid,owner,(claim->>'fence')::bigint,'accepted');
    response:=jsonb_build_object('processed',true,'batchId',b.id,'state',settled->>'state','version',(settled->>'version')::integer,'recipientId',claim->'recipient'->>'id','idempotencyKey',p_key);
  end if;
  insert into ambassadors_local_campaign_batches.mutations(idempotency_key,org_id,actor_id,action,batch_id,fingerprint,response) values(p_key,p_org,p_actor,'tick',b.id,fp,response);
  return response;
end $$;

do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_campaign_batch_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end $$;
revoke all on all functions in schema ambassadors_local_campaign_batches from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_campaign_batches to service_role;
notify pgrst,'reload schema';
