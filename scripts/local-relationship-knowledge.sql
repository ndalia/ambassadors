-- Reviewed context only. These notes never authorize commerce, messaging or policy changes.
begin;
do $$ begin
 if current_database() not in ('ambassadors_demo_20261028','ambassadors_skincare_demo','ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test')
  or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
  or (current_database() like 'ambassadors_relationship_%_test' and inet_server_port() is distinct from 54329) then raise exception 'Relationship knowledge requires an isolated loopback database';end if;
end $$;
create schema if not exists ambassadors_local_relationship_knowledge;
revoke all on schema ambassadors_local_relationship_knowledge from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_knowledge to service_role;
create table if not exists ambassadors_local_relationship_knowledge.fences(org_id text primary key references public.organizations(id) on delete cascade,revision bigint not null default 0);
insert into ambassadors_local_relationship_knowledge.fences(org_id) select id from public.organizations where id='northline' on conflict do nothing;
create or replace function ambassadors_local_relationship_knowledge.initialize_fence() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if new.id='northline' then insert into ambassadors_local_relationship_knowledge.fences(org_id) values(new.id) on conflict do nothing;end if;return new;
end $$;
drop trigger if exists relationship_knowledge_fence_seed on public.organizations;
create trigger relationship_knowledge_fence_seed after insert on public.organizations for each row execute function ambassadors_local_relationship_knowledge.initialize_fence();

create table if not exists ambassadors_local_relationship_knowledge.heads(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 scope text not null check(scope in ('business','customer')),customer_id text references public.customers(id) on delete cascade,
 version integer not null default 0,latest_revision uuid,pending_revision uuid,reviewed_revision uuid,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 check((scope='customer')=(customer_id is not null))
);
create table if not exists ambassadors_local_relationship_knowledge.revisions(
 id uuid primary key default gen_random_uuid(),head_id uuid not null references ambassadors_local_relationship_knowledge.heads(id) on delete cascade,
 revision integer not null check(revision>0),title text not null check(length(title) between 1 and 120),body text not null check(length(body) between 10 and 1200),
 tags text[] not null default '{}',expires_at timestamptz not null,supersedes_revision_id uuid references ambassadors_local_relationship_knowledge.revisions(id),
 author_id text not null check(author_id='operator_demo'),sources jsonb not null,created_at timestamptz not null default clock_timestamp(),unique(head_id,revision)
);
create table if not exists ambassadors_local_relationship_knowledge.reviews(
 revision_id uuid primary key references ambassadors_local_relationship_knowledge.revisions(id) on delete cascade,
 decision text not null check(decision in ('approve','reject')),actor_id text not null check(actor_id='manager_demo'),notes text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_knowledge.retractions(
 revision_id uuid primary key references ambassadors_local_relationship_knowledge.revisions(id) on delete cascade,
 actor_id text not null check(actor_id='manager_demo'),reason text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_knowledge.commands(
 org_id text not null,actor_id text not null,key text not null,fingerprint text not null,head_id uuid not null references ambassadors_local_relationship_knowledge.heads(id) on delete cascade,
 receipt jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
do $$ declare t text;begin
 foreach t in array array['fences','heads','revisions','reviews','retractions','commands'] loop
  execute format('alter table ambassadors_local_relationship_knowledge.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_knowledge.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_knowledge.%I to service_role',t);
  if t in ('fences','heads') then execute format('grant update on ambassadors_local_relationship_knowledge.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_knowledge' and tablename=t and policyname='service_only') then execute format('create policy service_only on ambassadors_local_relationship_knowledge.%I for all to service_role using(true) with check(true)',t);end if;
  if t not in ('fences','heads') then
   execute format('drop trigger if exists knowledge_immutable on ambassadors_local_relationship_knowledge.%I',t);
   execute format('create trigger knowledge_immutable before update or delete on ambassadors_local_relationship_knowledge.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  end if;
 end loop;
end $$;
create or replace function ambassadors_local_relationship_knowledge.planning_fence(p_org text) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
 perform 1 from ambassadors_local_relationship_knowledge.fences where org_id=p_org for share;
 if not found then raise exception 'NOT_FOUND';end if;
end $$;
create or replace function ambassadors_local_relationship_knowledge.scope_json(h ambassadors_local_relationship_knowledge.heads) returns jsonb language sql immutable security invoker set search_path=pg_catalog as $$
 select case when h.scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',h.customer_id) end;
$$;

-- No agent_memories or outgoing unaccepted response text is part of this source catalog.
create or replace function ambassadors_local_relationship_knowledge.canonical_sources(p_org text,p_customer text) returns setof jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 with facts as (
  select 'product'::text kind,p.id, to_jsonb(p)-'created_at' content,p.name label,'business'::text scope,null::text customer_id,p.created_at recorded_at,'canonical_record'::text trust
   from public.products p where p.org_id=p_org
  union all
  select 'approved_playbook',p.id::text,to_jsonb(p)-'created_at',p.code,'business',null,p.approved_at,'approved_procedure'
   from public.playbooks p where p.org_id=p_org and p.status='approved' and p.enabled and p.approved_by is not null
  union all
  select 'customer_profile',c.id,jsonb_build_object('profile',to_jsonb(c)-'created_at','notes',x.notes,'revision',coalesce(x.revision,0),'messagePreference',coalesce(x.message_preference,'proactive')),c.name||' profile','customer',c.id,coalesce(x.updated_at,c.created_at),'canonical_record'
   from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.id=p_customer and c.consented
  union all
  select 'recommendation_feedback',v.product_id,jsonb_build_object('value',v.value,'updatedAt',v.updated_at,'productName',p.name),'Feedback: '||p.name,'customer',v.customer_id,v.updated_at,'customer_stated'
   from ambassadors_local_feedback.votes v join public.products p on p.id=v.product_id and p.org_id=v.org_id join public.customers c on c.id=v.customer_id and c.org_id=v.org_id
   where v.org_id=p_org and v.customer_id=p_customer and c.consented
  union all
  select 'incoming_reply',r.id::text,jsonb_build_object('text',r.text,'version',r.version,'status',r.status,'receivedAt',r.received_at),'Incoming customer message','customer',r.customer_id,r.received_at,'customer_message'
   from ambassadors_local_replies.replies r join public.customers c on c.id=r.customer_id and c.org_id=r.org_id where r.org_id=p_org and r.customer_id=p_customer and c.consented
  union all
  select 'order',o.id::text,to_jsonb(o),'Saved order: '||p.name,'customer',o.customer_id,o.created_at,'canonical_record'
   from public.orders o join public.products p on p.id=o.product_id and p.org_id=o.org_id join public.customers c on c.id=o.customer_id and c.org_id=o.org_id where o.org_id=p_org and o.customer_id=p_customer and c.consented
  union all
  select 'fulfillment_case',h.id::text,to_jsonb(h),'Fulfillment review','customer',h.customer_id,h.created_at,'canonical_record'
   from public.human_cases h join public.customers c on c.id=h.customer_id and c.org_id=h.org_id where h.org_id=p_org and h.customer_id=p_customer and c.consented
  union all
  select 'recovery_case',k.id::text,to_jsonb(k),'Delivery recovery','customer',k.customer_id,k.created_at,'canonical_record'
   from ambassadors_local_recovery.cases k join public.customers c on c.id=k.customer_id and c.org_id=k.org_id where k.org_id=p_org and k.customer_id=p_customer and c.consented
 ) select jsonb_build_object('kind',kind,'id',id,'revision',encode(public.digest(content::text,'sha256'),'hex'),'label',label,
   'scope',case when scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',customer_id) end,'recordedAt',recorded_at,'trust',trust) from facts;
$$;
create or replace function ambassadors_local_relationship_knowledge.source_validity(r ambassadors_local_relationship_knowledge.revisions,h ambassadors_local_relationship_knowledge.heads,p_at timestamptz) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 with invalid as (select jsonb_build_object('kind',s->>'kind','id',s->>'id','reason',case when matched is null then 'unavailable' else 'changed' end) item
  from jsonb_array_elements(r.sources) s left join lateral(select c matched from ambassadors_local_relationship_knowledge.canonical_sources(h.org_id,h.customer_id) c where c->>'kind'=s->>'kind' and c->>'id'=s->>'id' limit 1) found on true
  where matched is null or matched->>'revision' is distinct from s->>'revision')
 select jsonb_build_object('status',case when exists(select 1 from invalid where item->>'reason'='unavailable') then 'unavailable' when exists(select 1 from invalid) then 'changed' else 'current' end,
  'checkedAt',p_at,'invalidRefs',coalesce((select jsonb_agg(item order by item->>'kind',item->>'id') from invalid),'[]'));
$$;
create or replace function ambassadors_local_relationship_knowledge.revision_json(p_id uuid,p_at timestamptz,p_full boolean default true) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_relationship_knowledge.revisions;h ambassadors_local_relationship_knowledge.heads;review ambassadors_local_relationship_knowledge.reviews;retracted ambassadors_local_relationship_knowledge.retractions;validity jsonb;state text;reason text;body jsonb;begin
 select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_id;if not found then return null;end if;
 select * into h from ambassadors_local_relationship_knowledge.heads where id=r.head_id;
 select * into review from ambassadors_local_relationship_knowledge.reviews where revision_id=r.id;
 select * into retracted from ambassadors_local_relationship_knowledge.retractions where revision_id=r.id;
 validity:=ambassadors_local_relationship_knowledge.source_validity(r,h,p_at);
 state:=case when retracted.revision_id is not null then 'retracted' when review.decision='reject' then 'rejected' when review.decision='approve' and h.reviewed_revision<>r.id then 'superseded' when review.decision='approve' and r.expires_at<=p_at then 'expired' when review.decision='approve' then 'active' when h.pending_revision=r.id then 'proposed' else 'superseded' end;
 reason:=case when state='proposed' then 'PENDING_REVIEW' when state='rejected' then 'REJECTED' when state='superseded' then 'SUPERSEDED' when state='expired' then 'EXPIRED' when state='retracted' then 'RETRACTED'
  when h.customer_id is not null and not coalesce((select consented from public.customers where id=h.customer_id and org_id=h.org_id),false) then 'CONSENT_WITHDRAWN'
  when validity->>'status'='unavailable' then 'SOURCE_UNAVAILABLE' when validity->>'status'='changed' then 'SOURCE_CHANGED' else null end;
 body:=jsonb_build_object('id',r.id,'noteId',r.head_id,'revision',r.revision,'title',r.title,'state',state,'createdAt',r.created_at,'expiresAt',r.expires_at,'sourceValidity',validity,'eligibility',jsonb_build_object('eligible',reason is null,'reason',reason));
 if not p_full then return body;end if;
 return body||jsonb_build_object('scope',ambassadors_local_relationship_knowledge.scope_json(h),'body',r.body,'tags',to_jsonb(r.tags),'supersedesRevisionId',r.supersedes_revision_id,
  'author',jsonb_build_object('kind','operator_authored','actorId',r.author_id,'recordedAt',r.created_at),'sources',r.sources,
  'review',case when review.revision_id is null then null else jsonb_build_object('decision',review.decision,'actorId',review.actor_id,'decidedAt',review.created_at,'notes',review.notes) end,
  'retraction',case when retracted.revision_id is null then null else jsonb_build_object('actorId',retracted.actor_id,'retractedAt',retracted.created_at,'reason',retracted.reason) end,
  'trust',case when review.decision='approve' then 'manager_reviewed_context' else 'operator_proposed_context' end,'authority','context_only');
end $$;
create or replace function ambassadors_local_relationship_knowledge.head_json(h ambassadors_local_relationship_knowledge.heads,p_at timestamptz) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',h.id,'scope',ambassadors_local_relationship_knowledge.scope_json(h),'version',h.version,'updatedAt',h.updated_at,
  'latestRevision',ambassadors_local_relationship_knowledge.revision_json(h.latest_revision,p_at,false),'pendingRevision',ambassadors_local_relationship_knowledge.revision_json(h.pending_revision,p_at,false),
  'currentReviewedRevision',ambassadors_local_relationship_knowledge.revision_json(h.reviewed_revision,p_at,false));
$$;
create or replace function public.ambassadors_relationship_knowledge_sources(p_org text,p_actor text,p_scope text,p_customer text default null,p_cursor text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare offset_n integer:=0;rows jsonb;total integer;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_scope is null or p_scope not in ('business','customer') or (p_scope='business' and p_customer is not null) or (p_scope='customer' and p_customer is null) then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 if p_cursor is not null then if p_cursor!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;offset_n:=p_cursor::integer;end if;
 select count(*) into total from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer);
 select coalesce(jsonb_agg(s order by s->>'kind',s->>'id'),'[]') into rows from(select s from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer) s order by s->>'kind',s->>'id' offset offset_n limit 20) page;
 return jsonb_build_object('scope',case when p_scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',p_customer) end,
  'sources',rows,'limit',20,'hasMore',total>offset_n+20,'nextCursor',case when total>offset_n+20 then (offset_n+20)::text else null end);
end $$;
create or replace function public.ambassadors_relationship_knowledge_detail(p_org text,p_actor text,p_note uuid,p_before integer default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare h ambassadors_local_relationship_knowledge.heads;at_time timestamptz:=clock_timestamp();history jsonb;total integer;last_n integer;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_note is null or (p_before is not null and p_before<1) then raise exception 'INVALID_INPUT';end if;
 select * into h from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
 select count(*) into total from ambassadors_local_relationship_knowledge.revisions r where r.head_id=h.id and r.id is distinct from h.pending_revision and r.id is distinct from h.reviewed_revision and (p_before is null or r.revision<p_before);
 select coalesce(jsonb_agg(item order by n desc),'[]'),min(n) into history,last_n from (select r.revision n,ambassadors_local_relationship_knowledge.revision_json(r.id,at_time) item
  from ambassadors_local_relationship_knowledge.revisions r where r.head_id=h.id and r.id is distinct from h.pending_revision and r.id is distinct from h.reviewed_revision and (p_before is null or r.revision<p_before) order by r.revision desc limit 20) page;
 return jsonb_build_object('asOf',at_time,'head',ambassadors_local_relationship_knowledge.head_json(h,at_time),'pendingRevision',ambassadors_local_relationship_knowledge.revision_json(h.pending_revision,at_time),
  'currentReviewedRevision',ambassadors_local_relationship_knowledge.revision_json(h.reviewed_revision,at_time),'history',history,'historyLimit',20,'hasMoreHistory',total>20,'nextBeforeRevision',case when total>20 then last_n else null end);
end $$;
create or replace function public.ambassadors_relationship_knowledge_list(p_org text,p_actor text,p_scope text default null,p_customer text default null,p_filter text default 'all',p_cursor text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare at_time timestamptz:=clock_timestamp();offset_n integer:=0;result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if (p_scope is not null and p_scope not in ('business','customer')) or p_filter is null or p_filter not in ('all','needs_review','active') or (p_scope='business' and p_customer is not null) then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 if p_cursor is not null then if p_cursor!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;offset_n:=p_cursor::integer;end if;
 with scoped as materialized(select h.*,ambassadors_local_relationship_knowledge.head_json(h,at_time) body from ambassadors_local_relationship_knowledge.heads h where h.org_id=p_org
  and (p_scope is null or h.scope=p_scope) and (p_customer is null or h.customer_id=p_customer or (p_scope is null and h.scope='business'))),
 filtered as materialized(select * from scoped where p_filter='all' or (p_filter='needs_review' and pending_revision is not null) or (p_filter='active' and (body->'currentReviewedRevision'->'eligibility'->>'eligible')::boolean)),
 counts as(select count(*) total,count(*)filter(where pending_revision is not null) pending,count(*)filter(where (body->'currentReviewedRevision'->'eligibility'->>'eligible')::boolean) active,
  count(*)filter(where body->'currentReviewedRevision'->>'state'='expired') expired,count(*)filter(where body->'currentReviewedRevision'->>'state'='retracted') retracted,
  count(*)filter(where body->'currentReviewedRevision'->'sourceValidity'->>'status' in ('changed','unavailable')) invalid from filtered),
 page as(select * from filtered order by (pending_revision is not null) desc,updated_at desc,id offset offset_n limit 20)
 select jsonb_build_object('asOf',at_time,'filter',p_filter,'customerId',p_customer,'scope',coalesce(p_scope,'all'),
  'counts',jsonb_build_object('heads',total,'needsReview',pending,'active',active,'expired',expired,'retracted',retracted,'sourceInvalid',invalid),
  'heads',coalesce((select jsonb_agg(body order by (pending_revision is not null) desc,updated_at desc,id) from page),'[]'),'limit',20,'hasMore',total>offset_n+20,'nextCursor',case when total>offset_n+20 then (offset_n+20)::text else null end) into result from counts;
 return result;
end $$;

create or replace function public.ambassadors_relationship_knowledge_command(p_org text,p_actor text,p_action text,p_note uuid,p_revision uuid,p_input jsonb,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare h ambassadors_local_relationship_knowledge.heads;r ambassadors_local_relationship_knowledge.revisions;saved ambassadors_local_relationship_knowledge.commands;
 fp text;at_time timestamptz;scope_kind text;customer_key text;source_input jsonb;canonical jsonb;sources jsonb:='[]';tags_value text[];expires timestamptz;result jsonb;next_n integer;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('propose','correct','review','retract') or p_key is null or length(p_key) not between 8 and 160 or jsonb_typeof(p_input) is distinct from 'object'
  or (p_action='propose' and (p_note is not null or p_revision is not null)) or (p_action<>'propose' and p_note is null) or (p_action='correct' and p_revision is not null)
  or (p_action in ('review','retract') and p_revision is null) then raise exception 'INVALID_INPUT';end if;
 if (p_action in ('propose','correct') and p_actor<>'operator_demo') or (p_action in ('review','retract') and p_actor<>'manager_demo') then raise exception 'UNAUTHORIZED';end if;
 fp:=encode(public.digest(jsonb_build_array(p_action,p_note,p_revision,p_input)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('relationship-knowledge:'||p_org||':'||p_actor||':'||p_key,0));
 select * into saved from ambassadors_local_relationship_knowledge.commands where org_id=p_org and actor_id=p_actor and key=p_key;
 if found then if saved.fingerprint<>fp then raise exception 'CONFLICT';end if;return saved.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_action in ('review','retract') then
  perform 1 from ambassadors_local_relationship_knowledge.fences where org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if p_action='propose' then
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('scope','title','body','tags','expiresAt','sourceRefs')) or jsonb_typeof(p_input->'scope') is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
  scope_kind:=p_input->'scope'->>'kind';customer_key:=p_input->'scope'->>'customerId';
  if scope_kind is null or scope_kind not in ('business','customer') or (scope_kind='business' and customer_key is not null) or (scope_kind='customer' and customer_key is null)
   or exists(select 1 from jsonb_object_keys(p_input->'scope') k where k not in ('kind','customerId')) then raise exception 'INVALID_INPUT';end if;
 else
  select scope,customer_id into scope_kind,customer_key from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if customer_key is not null then
  perform 1 from public.customers where id=customer_key and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if p_action<>'propose' then
  select * into h from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org for update;
  if (p_input->>'expectedHeadVersion') is null or (p_input->>'expectedHeadVersion')!~'^[0-9]{1,9}$' or h.version<>(p_input->>'expectedHeadVersion')::integer then raise exception 'CONFLICT';end if;
 end if;
 at_time:=clock_timestamp();
 if p_action in ('propose','correct') then
  if p_action='correct' and (exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','baseRevisionId','title','body','tags','expiresAt','sourceRefs')) or h.pending_revision is not null or p_input->>'baseRevisionId' is distinct from h.latest_revision::text) then raise exception 'CONFLICT';end if;
  if customer_key is not null and not (select consented from public.customers where id=customer_key and org_id=p_org) then raise exception 'CONSENT_REQUIRED';end if;
  if jsonb_typeof(p_input->'title') is distinct from 'string' or length(trim(p_input->>'title')) not between 1 and 120 or jsonb_typeof(p_input->'body') is distinct from 'string' or length(trim(p_input->>'body')) not between 10 and 1200
   or jsonb_typeof(p_input->'tags') is distinct from 'array' or jsonb_array_length(p_input->'tags')>6 or exists(select 1 from jsonb_array_elements(p_input->'tags') t where jsonb_typeof(t)<>'string' or length(trim(t#>>'{}')) not between 1 and 40)
   or jsonb_typeof(p_input->'sourceRefs') is distinct from 'array' or jsonb_array_length(p_input->'sourceRefs') not between 1 and 5 then raise exception 'INVALID_INPUT';end if;
  begin expires:=(p_input->>'expiresAt')::timestamptz;exception when others then raise exception 'INVALID_INPUT';end;
  if expires is null or not isfinite(expires) or expires<=at_time or expires>at_time+interval '7776000 seconds' then raise exception 'INVALID_INPUT';end if;
  for source_input in select * from jsonb_array_elements(p_input->'sourceRefs') loop
   if jsonb_typeof(source_input)<>'object' or exists(select 1 from jsonb_object_keys(source_input) k where k not in ('kind','id','expectedRevision')) then raise exception 'INVALID_INPUT';end if;
   select c into canonical from ambassadors_local_relationship_knowledge.canonical_sources(p_org,customer_key) c where c->>'kind'=source_input->>'kind' and c->>'id'=source_input->>'id';
   if canonical is null or canonical->>'revision' is distinct from source_input->>'expectedRevision' or exists(select 1 from jsonb_array_elements(sources) s where s->>'kind'=canonical->>'kind' and s->>'id'=canonical->>'id') then raise exception 'CONFLICT';end if;
   sources:=sources||jsonb_build_array(canonical);
  end loop;
  select coalesce(array_agg(lower(trim(t)) order by ord),'{}') into tags_value from jsonb_array_elements_text(p_input->'tags') with ordinality tag(t,ord);
  if p_action='propose' then insert into ambassadors_local_relationship_knowledge.heads(org_id,scope,customer_id) values(p_org,scope_kind,customer_key) returning * into h;end if;
  select coalesce(max(revision),0)+1 into next_n from ambassadors_local_relationship_knowledge.revisions where head_id=h.id;
  insert into ambassadors_local_relationship_knowledge.revisions(head_id,revision,title,body,tags,expires_at,supersedes_revision_id,author_id,sources,created_at)
   values(h.id,next_n,trim(p_input->>'title'),trim(p_input->>'body'),tags_value,expires,h.latest_revision,p_actor,sources,at_time) returning * into r;
  update ambassadors_local_relationship_knowledge.heads set latest_revision=r.id,pending_revision=r.id,version=version+1,updated_at=at_time where id=h.id returning * into h;
 elsif p_action='review' then
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','decision','notes')) or p_input->>'decision' not in ('approve','reject') or p_input->>'decision' is null
   or jsonb_typeof(p_input->'notes') is distinct from 'string' or length(trim(p_input->>'notes')) not between 10 and 2000 then raise exception 'INVALID_INPUT';end if;
  if h.pending_revision is distinct from p_revision then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_revision and head_id=h.id;
  if r.id is null then raise exception 'NOT_FOUND';end if;
  if p_input->>'decision'='approve' then
   if r.expires_at<=at_time or (customer_key is not null and not (select consented from public.customers where id=customer_key and org_id=p_org))
    or ambassadors_local_relationship_knowledge.source_validity(r,h,at_time)->>'status'<>'current' then raise exception 'CONFLICT';end if;
  end if;
  insert into ambassadors_local_relationship_knowledge.reviews(revision_id,decision,actor_id,notes,created_at) values(r.id,p_input->>'decision',p_actor,trim(p_input->>'notes'),at_time);
  update ambassadors_local_relationship_knowledge.heads set pending_revision=null,reviewed_revision=case when p_input->>'decision'='approve' then r.id else reviewed_revision end,version=version+1,updated_at=at_time where id=h.id returning * into h;
 else
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','currentReviewedRevisionId','reason')) or p_input->>'currentReviewedRevisionId' is distinct from p_revision::text or h.reviewed_revision is distinct from p_revision
   or jsonb_typeof(p_input->'reason') is distinct from 'string' or length(trim(p_input->>'reason')) not between 10 and 2000 then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_revision and head_id=h.id;
  if exists(select 1 from ambassadors_local_relationship_knowledge.retractions where revision_id=r.id) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_relationship_knowledge.retractions(revision_id,actor_id,reason,created_at) values(r.id,p_actor,trim(p_input->>'reason'),at_time);
  update ambassadors_local_relationship_knowledge.heads set version=version+1,updated_at=at_time where id=h.id returning * into h;
 end if;
 if p_action in ('review','retract') then update ambassadors_local_relationship_knowledge.fences set revision=revision+1 where org_id=p_org;end if;
 result:=jsonb_build_object('id',gen_random_uuid(),'noteId',h.id,'revisionId',r.id,'scope',ambassadors_local_relationship_knowledge.scope_json(h),'headVersion',h.version,'actorId',p_actor,'idempotencyKey',p_key,
  'createdAt',at_time,'action',p_action,'decision',case when p_action='review' then p_input->>'decision' else null end);
 insert into ambassadors_local_relationship_knowledge.commands(org_id,actor_id,key,fingerprint,head_id,receipt) values(p_org,p_actor,p_key,fp,h.id,result);
 return result;
end $$;
create or replace function ambassadors_local_relationship_knowledge.project_item(item jsonb) returns jsonb language sql immutable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('ref',item->>'ref','kind',item->>'kind','facts',jsonb_build_object('title',item->>'title','text',item->>'text','trust',item->>'trust','authority','context_only','recordedAt',item->'source'->>'recordedAt','excerpt',item->'excerpt'));
$$;
create or replace function ambassadors_local_relationship_knowledge.retrieval(p_org text,p_customer text,b jsonb,p_topic text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare at_time timestamptz:=(b->>'asOf')::timestamptz;topic text;terms text[];rows jsonb;entry jsonb;selected jsonb:='[]';projection jsonb:='[]';candidate_projection jsonb;bytes_n integer:=2;total integer:=0;idx integer:=0;capped boolean:=false;fp text;
begin
 topic:=coalesce(p_topic,(select c->>'kind' from ambassadors_local_relationship_objectives.candidates(b,p_org,p_customer)c order by case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end limit 1),'relationship_care');
 select coalesce(array_agg(term order by term),'{}') into terms from(select distinct lower(t) term from regexp_split_to_table(
  concat_ws(' ',replace(topic,'_',' '),case when topic='fulfillment_review' then 'order store reserve fulfillment' when topic='delivery_recovery_review' then 'delivery delay shipping shipment missing' else 'routine product care preference feedback' end,
   (select string_agg(p.name||' '||p.category,' ') from public.products p where p.org_id=p_org and (p.id in(select i->>'productId' from jsonb_array_elements(b->'issues')i) or p.id in(select i->>'productId' from jsonb_array_elements(b->'purchases')i))),
   (select string_agg(v,' ') from jsonb_array_elements_text(coalesce(b->'customer'->'profile'->'beauty'->'routineInterests','[]'))v)), '[^[:alnum:]]+')t where length(t) between 2 and 40 order by term limit 32) words;
 if not coalesce((b->'customer'->'profile'->>'consented')::boolean,false) then terms:='{}';end if;
 with catalog as materialized(select s from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer)s),
 note_rows as (
  select jsonb_build_object('kind','knowledge_note','scope',ambassadors_local_relationship_knowledge.scope_json(h),
   'source',jsonb_build_object('kind','knowledge_revision','id',r.id,'revision',r.revision::text,'recordedAt',r.created_at),
   'title',r.title,'text',left(r.body,600),'excerpt',length(r.body)>600,'trust','manager_reviewed_context','authority','context_only',
   'note',jsonb_build_object('noteId',h.id,'revisionId',r.id,'revision',r.revision,'expiresAt',r.expires_at,'author',detail->'author','review',detail->'review','sources',r.sources)) item,
   r.title||' '||r.body||' '||array_to_string(r.tags,' ') searchable,r.created_at sort_at,r.id::text tie_id
  from ambassadors_local_relationship_knowledge.heads h join ambassadors_local_relationship_knowledge.revisions r on r.id=h.reviewed_revision
  cross join lateral(select ambassadors_local_relationship_knowledge.revision_json(r.id,at_time) detail) d
  where h.org_id=p_org and (h.scope='business' or h.customer_id=p_customer) and (detail->'eligibility'->>'eligible')::boolean
 ),feedback_rows as (
  select jsonb_build_object('kind','feedback','scope',jsonb_build_object('kind','customer','customerId',p_customer),
   'source',jsonb_build_object('kind','recommendation_feedback','id',v.product_id,'revision',s->>'revision','recordedAt',v.updated_at),
   'title','Product feedback: '||p.name,'text',v.value,'excerpt',false,'trust','customer_stated','authority','context_only','note',null) item,
   p.name||' '||p.category||' '||array_to_string(p.tags,' ') searchable,v.updated_at sort_at,v.product_id tie_id
  from ambassadors_local_feedback.votes v join public.products p on p.id=v.product_id and p.org_id=v.org_id join catalog on s->>'kind'='recommendation_feedback' and s->>'id'=v.product_id
  where v.org_id=p_org and v.customer_id=p_customer
 ),reply_rows as (
  select jsonb_build_object('kind','incoming_reply','scope',jsonb_build_object('kind','customer','customerId',p_customer),
   'source',jsonb_build_object('kind','incoming_reply','id',r.id,'revision',s->>'revision','recordedAt',r.received_at),
   'title','Incoming customer message','text',left(r.text,600),'excerpt',length(r.text)>600,'trust','customer_message','authority','context_only','note',null) item,
   r.text searchable,r.received_at sort_at,r.id::text tie_id
  from ambassadors_local_replies.replies r join catalog on s->>'kind'='incoming_reply' and s->>'id'=r.id::text where r.org_id=p_org and r.customer_id=p_customer
 ),all_rows as(select * from note_rows union all select * from feedback_rows union all select * from reply_rows),
 ranked as(select *, (select count(*) from unnest(terms)t where to_tsvector('simple',searchable) @@ plainto_tsquery('simple',t)) score from all_rows),
 numbered as(select *,row_number()over(partition by item->>'kind' order by score desc,sort_at desc,tie_id) n from ranked where score>0)
 select coalesce(jsonb_agg(item order by score desc,sort_at desc,tie_id)filter(where n<=case when item->>'kind'='knowledge_note' then 3 else 2 end),'[]'),count(*) into rows,total from numbered;
 for entry in select * from jsonb_array_elements(rows) loop
  idx:=jsonb_array_length(selected)+1;entry:=entry||jsonb_build_object('ref','memory_'||idx);
  candidate_projection:=projection||jsonb_build_array(ambassadors_local_relationship_knowledge.project_item(entry));
  if octet_length(candidate_projection::text)>4096 then capped:=true;continue;end if;
  selected:=selected||jsonb_build_array(entry);projection:=candidate_projection;
  if (entry->>'excerpt')::boolean then capped:=true;end if;
 end loop;
 bytes_n:=octet_length(projection::text);
 fp:=encode(public.digest(jsonb_build_array('care-retrieval-v1',to_jsonb(terms),projection,(select coalesce(jsonb_agg(i->'source' order by i->>'ref'),'[]') from jsonb_array_elements(selected)i))::text,'sha256'),'hex');
 return jsonb_build_object('asOf',at_time,'policyVersion','care-retrieval-v1','fingerprint',fp,'customerId',p_customer,'queryTerms',to_jsonb(terms),'items',selected,
  'limits',jsonb_build_object('maxItems',7,'maxProjectedBytes',4096,'selectedItems',jsonb_array_length(selected),'projectedBytes',bytes_n,'capped',capped or jsonb_array_length(selected)<total));
end $$;
create or replace function ambassadors_local_relationship_knowledge.augment_bundle(o ambassadors_local_relationship_objectives.objectives,b jsonb,bundle jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare retrieved jsonb;item jsonb;provider_items jsonb:='[]';provenance jsonb:='[]';refs jsonb:='[]';candidates jsonb;begin
 retrieved:=ambassadors_local_relationship_knowledge.retrieval(o.org_id,o.customer_id,b,bundle->'candidates'->0->>'kind');
 for item in select * from jsonb_array_elements(retrieved->'items') loop
  provider_items:=provider_items||jsonb_build_array(ambassadors_local_relationship_knowledge.project_item(item));refs:=refs||jsonb_build_array(item->>'ref');
  provenance:=provenance||jsonb_build_array(jsonb_build_object('ref',item->>'ref','kind',item->>'kind','sourceId',item->'source'->>'id','revision',item->'source'->>'revision','observedAt',retrieved->>'asOf'));
 end loop;
 select coalesce(jsonb_agg(c||jsonb_build_object('evidenceRefs',(c->'evidenceRefs')||refs) order by c->>'ref'),'[]') into candidates from jsonb_array_elements(bundle->'candidates')c;
 return bundle||jsonb_build_object('retrieval',retrieved,'candidates',candidates,'evidence',(bundle->'evidence')||provenance,
  'input',(bundle->'input')||jsonb_build_object('evidence',(bundle->'input'->'evidence')||provider_items,'candidates',coalesce((select jsonb_agg(jsonb_build_object('ref',c->>'ref','kind',c->>'kind','evidenceRefs',c->'evidenceRefs') order by c->>'ref') from jsonb_array_elements(candidates)c),'[]')));
end $$;
revoke all on all functions in schema ambassadors_local_relationship_knowledge from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_knowledge to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_relationship_knowledge_%' loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
