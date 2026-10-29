begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Reply context requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_reply_context;
revoke all on schema ambassadors_local_reply_context from public,anon,authenticated;
grant usage on schema ambassadors_local_reply_context to service_role;
create table if not exists ambassadors_local_reply_context.receipts(
 id uuid primary key default gen_random_uuid(),org_id text not null,
 reply_id uuid not null unique references ambassadors_local_replies.replies(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,
 actor_id text not null check(actor_id='operator_demo'),idempotency_key text not null,fingerprint text not null,
 reply_version integer not null check(reply_version>0),previous_context_revision integer not null check(previous_context_revision>=0),
 context_revision integer not null check(context_revision=previous_context_revision+1),
 applied_fields text[] not null check(cardinality(applied_fields)>0 and applied_fields <@ array['preferredStyles','preferredColors','size','budgetCents','notes']::text[]),
 previous_values jsonb not null,patch jsonb not null,applied_at timestamptz not null default clock_timestamp(),unique(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_reply_context.receipts enable row level security;
revoke all on ambassadors_local_reply_context.receipts from public,anon,authenticated;
grant select,insert on ambassadors_local_reply_context.receipts to service_role;
do $$ begin
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_reply_context' and tablename='receipts' and policyname='service_only') then
  create policy service_only on ambassadors_local_reply_context.receipts for all to service_role using(true) with check(true);
 end if;
end $$;
create or replace function ambassadors_local_reply_context.immutable_receipt() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if tg_op='DELETE' and pg_trigger_depth()>1 and (not exists(select 1 from ambassadors_local_replies.replies where id=old.reply_id)
  or not exists(select 1 from public.customers where id=old.customer_id)) then return old;end if;
 raise exception 'CONFLICT';
end $$;
drop trigger if exists reply_context_immutable on ambassadors_local_reply_context.receipts;
create trigger reply_context_immutable before update or delete on ambassadors_local_reply_context.receipts for each row execute function ambassadors_local_reply_context.immutable_receipt();
create or replace function ambassadors_local_reply_context.dto(r ambassadors_local_reply_context.receipts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'replyId',r.reply_id,'replyVersion',r.reply_version,'customerId',r.customer_id,
  'previousContextRevision',r.previous_context_revision,'contextRevision',r.context_revision,'appliedFields',to_jsonb(r.applied_fields),
  'previousValues',r.previous_values,'patch',r.patch,'appliedBy',r.actor_id,'appliedAt',r.applied_at);
$$;
create or replace function ambassadors_local_reply_context.contact_matches(r ambassadors_local_replies.replies,c ambassadors_local_contacts.contacts)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(c.id=r.contact_id and c.org_id=r.org_id and c.customer_id=r.customer_id and c.status='active'
  and c.revision=r.contact_revision and c.purpose=r.contact_purpose and c.bot_digest=r.bot_digest
  and encode(public.digest(c.chat_id,'sha256'),'hex')=r.chat_hash
  and (c.mode='shared_demo' or (c.mode='customer_linked' and c.verified_at is not null and c.sender_id=c.chat_id)),false);
$$;
create or replace function public.ambassadors_local_reply_context_get(p_org text,p_actor text,p_reply uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_reply is null then raise exception 'INVALID_INPUT';end if;
 -- A single statement gives a consistent read without business-row locks or writes.
 select jsonb_build_object('replyId',r.id,'replyVersion',r.version,'customerId',r.customer_id,
  'current',jsonb_build_object('revision',coalesce(p.revision,0),'preferredStyles',to_jsonb(u.preferred_styles),'preferredColors',to_jsonb(u.preferred_colors),
   'size',u.size,'budgetCents',u.budget_cents,'notes',coalesce(p.notes,'')),
  'receipt',case when a.id is null then null else ambassadors_local_reply_context.dto(a) end,'canApply',b.reason is null,'blockedReason',b.reason)
 into v_result from ambassadors_local_replies.replies r join public.customers u on u.id=r.customer_id and u.org_id=r.org_id
 left join ambassadors_local_context.profiles p on p.customer_id=r.customer_id and p.org_id=r.org_id
 left join ambassadors_local_contacts.contacts c on c.id=r.contact_id and c.org_id=r.org_id
 left join ambassadors_local_reply_context.receipts a on a.reply_id=r.id and a.org_id=r.org_id
 cross join lateral(select case when p_actor<>'operator_demo' then 'OPERATOR_REQUIRED' when a.id is not null then 'ALREADY_APPLIED'
  when not u.consented then 'CONSENT_WITHDRAWN' when not ambassadors_local_reply_context.contact_matches(r,c) then 'CONTACT_CHANGED' else null end reason) b
 where r.id=p_reply and r.org_id=p_org;
 if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_reply_context_apply(p_org text,p_actor text,p_reply uuid,p_expected_reply_version integer,p_expected_context_revision integer,p_patch jsonb,p_key text,p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_patch jsonb:='{}';v_key text;v_array jsonb;v_fingerprint text;v_receipt ambassadors_local_reply_context.receipts%rowtype;
 v_reply ambassadors_local_replies.replies%rowtype;v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;
 v_profile ambassadors_local_context.profiles%rowtype;v_current jsonb;v_before jsonb:='{}';v_changed jsonb:='{}';v_fields text[]:='{}';v_revision integer;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_reply is null or p_expected_reply_version is null or p_expected_reply_version<1 or p_expected_context_revision is null or p_expected_context_revision<0
  or p_key is null or length(p_key) not between 8 and 160 or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
 if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('preferredStyles','preferredColors','size','budgetCents','notes')) then raise exception 'INVALID_INPUT';end if;
 foreach v_key in array array['preferredStyles','preferredColors'] loop
  if p_patch ? v_key then
   if jsonb_typeof(p_patch->v_key) is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
   if jsonb_array_length(p_patch->v_key)>12 or exists(select 1 from jsonb_array_elements(p_patch->v_key) e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
   select coalesce(jsonb_agg(lower(trim(value)) order by ord),'[]'::jsonb) into v_array from jsonb_array_elements_text(p_patch->v_key) with ordinality a(value,ord);
   v_patch:=v_patch||jsonb_build_object(v_key,v_array);
  end if;
 end loop;
 if p_patch ? 'size' then
  if jsonb_typeof(p_patch->'size') is distinct from 'string' or length(trim(p_patch->>'size')) not between 1 and 12 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('size',trim(p_patch->>'size'));
 end if;
 if p_patch ? 'budgetCents' then
  if jsonb_typeof(p_patch->'budgetCents') is distinct from 'number' or (p_patch->>'budgetCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
  if (p_patch->>'budgetCents')::integer>1000000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('budgetCents',(p_patch->>'budgetCents')::integer);
 end if;
 if p_patch ? 'notes' then
  if jsonb_typeof(p_patch->'notes') is distinct from 'string' or length(trim(p_patch->>'notes'))>2000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('notes',trim(p_patch->>'notes'));
 end if;
 v_fingerprint:=encode(public.digest(jsonb_build_object('actor',p_actor,'replyId',p_reply,'expectedReplyVersion',p_expected_reply_version,
  'expectedContextRevision',p_expected_context_revision,'patch',v_patch)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('reply-context:'||p_org||':'||p_actor||':'||p_key,0));
 select * into v_receipt from ambassadors_local_reply_context.receipts where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_reply_context.dto(v_receipt);end if;
 if p_enabled is distinct from true then raise exception 'NOT_CONFIGURED';end if;
 -- Existing response enqueue also locks reply -> contact -> customer.
 select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for share;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_contact from ambassadors_local_contacts.contacts where id=v_reply.contact_id and org_id=p_org for share;
 -- Declare write intent before row locking: do not upgrade ROW SHARE while a catalog table fence waits on this row.
 lock table public.customers in row exclusive mode;
 select * into v_customer from public.customers where id=v_reply.customer_id and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if exists(select 1 from ambassadors_local_reply_context.receipts where reply_id=p_reply) then raise exception 'CONFLICT';end if;
 if v_reply.version<>p_expected_reply_version then raise exception 'CONFLICT';end if;
 if not v_customer.consented or not ambassadors_local_reply_context.contact_matches(v_reply,v_contact) then raise exception 'CONSENT_REQUIRED';end if;
 select * into v_profile from ambassadors_local_context.profiles where customer_id=v_customer.id and org_id=p_org for update;
 v_revision:=coalesce(v_profile.revision,0);
 if v_revision<>p_expected_context_revision then raise exception 'CONFLICT';end if;
 v_current:=jsonb_build_object('preferredStyles',to_jsonb(v_customer.preferred_styles),'preferredColors',to_jsonb(v_customer.preferred_colors),
  'size',v_customer.size,'budgetCents',v_customer.budget_cents,'notes',coalesce(v_profile.notes,''));
 foreach v_key in array array['preferredStyles','preferredColors','size','budgetCents','notes'] loop
  if v_patch ? v_key and v_patch->v_key is distinct from v_current->v_key then
   v_fields:=array_append(v_fields,v_key);v_before:=v_before||jsonb_build_object(v_key,v_current->v_key);v_changed:=v_changed||jsonb_build_object(v_key,v_patch->v_key);
  end if;
 end loop;
 if cardinality(v_fields)=0 then raise exception using message='INVALID_INPUT',detail='NO_CONTEXT_CHANGE';end if;
 update public.customers set
  preferred_styles=case when v_changed ? 'preferredStyles' then array(select jsonb_array_elements_text(v_changed->'preferredStyles')) else preferred_styles end,
  preferred_colors=case when v_changed ? 'preferredColors' then array(select jsonb_array_elements_text(v_changed->'preferredColors')) else preferred_colors end,
  size=case when v_changed ? 'size' then v_changed->>'size' else size end,
  budget_cents=case when v_changed ? 'budgetCents' then (v_changed->>'budgetCents')::integer else budget_cents end
 where id=v_customer.id and org_id=p_org;
 update public.customer_agents set brain_revision=brain_revision+1 where customer_id=v_customer.id and org_id=p_org;
 insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
 values(v_customer.id,p_org,case when v_changed ? 'notes' then v_changed->>'notes' else coalesce(v_profile.notes,'') end,1,p_actor,coalesce(v_profile.message_preference,'proactive'))
 on conflict(customer_id) do update set notes=excluded.notes,revision=ambassadors_local_context.profiles.revision+1,source=excluded.source,updated_at=clock_timestamp();
 insert into ambassadors_local_reply_context.receipts(org_id,reply_id,customer_id,actor_id,idempotency_key,fingerprint,reply_version,previous_context_revision,context_revision,applied_fields,previous_values,patch)
 values(p_org,p_reply,v_customer.id,p_actor,p_key,v_fingerprint,v_reply.version,v_revision,v_revision+1,v_fields,v_before,v_changed) returning * into v_receipt;
 perform public.ambassadors_emit_event(p_org,null,'reply_context_applied','operator','ok','customer_reply.context',null,null,
  'An operator applied reviewed customer-reply evidence to context.',jsonb_build_object('replyId',p_reply,'receiptId',v_receipt.id,'customerId',v_customer.id,'appliedFields',to_jsonb(v_fields)));
 return ambassadors_local_reply_context.dto(v_receipt);
end $$;
revoke all on all functions in schema ambassadors_local_reply_context from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_reply_context to service_role;
revoke all on function public.ambassadors_local_reply_context_get(text,text,uuid),public.ambassadors_local_reply_context_apply(text,text,uuid,integer,integer,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.ambassadors_local_reply_context_get(text,text,uuid),public.ambassadors_local_reply_context_apply(text,text,uuid,integer,integer,jsonb,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
