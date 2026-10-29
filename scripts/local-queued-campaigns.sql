-- Immutable organizational parents of canonical customer-experience commands.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Queued campaigns require the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_queued_campaigns;
revoke all on schema ambassadors_local_queued_campaigns from public,anon,authenticated;
grant usage on schema ambassadors_local_queued_campaigns to service_role;
create table if not exists ambassadors_local_queued_campaigns.campaigns(
 id uuid primary key,org_id text not null references public.organizations(id),actor_id text not null check(actor_id in ('operator_demo','manager_demo')),
 idempotency_key text not null,name text not null,fingerprint text not null,receipt jsonb not null,created_at timestamptz not null,
 unique(org_id,actor_id,idempotency_key)
);
create table if not exists ambassadors_local_queued_campaigns.members(
 campaign_id uuid not null references ambassadors_local_queued_campaigns.campaigns(id) on delete restrict,
 customer_id text not null references public.customers(id) on delete restrict,
 command_id uuid not null unique references ambassadors_local_customer_experiences.commands(id) on delete restrict,
 primary key(campaign_id,customer_id)
);
do $$ declare t text;begin foreach t in array array['campaigns','members'] loop
 execute format('alter table ambassadors_local_queued_campaigns.%I enable row level security',t);
 execute format('revoke all on ambassadors_local_queued_campaigns.%I from public,anon,authenticated,service_role',t);
 execute format('grant select,insert on ambassadors_local_queued_campaigns.%I to service_role',t);
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_queued_campaigns' and tablename=t and policyname='service_only') then
  execute format('create policy service_only on ambassadors_local_queued_campaigns.%I for all to service_role using(true) with check(true)',t);
 end if;
 execute format('drop trigger if exists queued_campaign_immutable on ambassadors_local_queued_campaigns.%I',t);
 execute format('create trigger queued_campaign_immutable before update or delete on ambassadors_local_queued_campaigns.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
end loop;end $$;
create or replace function ambassadors_local_queued_campaigns.member_key(p_campaign uuid,p_customer text)
returns text language sql immutable security invoker set search_path=pg_catalog as $$
 select 'queued-campaign-'||p_campaign::text||'-'||encode(public.digest(convert_to(p_customer,'UTF8'),'sha256'),'hex');
$$;
create or replace function ambassadors_local_queued_campaigns.snapshot(p ambassadors_local_queued_campaigns.campaigns)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare row record;v_recipients jsonb:='[]';v_members jsonb:='[]';v_expected jsonb;begin
 for row in select m.customer_id,m.command_id,c as command from ambassadors_local_queued_campaigns.members m
  left join ambassadors_local_customer_experiences.commands c on c.id=m.command_id where m.campaign_id=p.id order by m.customer_id collate "C" loop
  if (row.command).id is null or (row.command).id is distinct from row.command_id or (row.command).customer_id is distinct from row.customer_id
   or (row.command).org_id is distinct from p.org_id or (row.command).actor_id is distinct from p.actor_id
   or (row.command).idempotency_key is distinct from ambassadors_local_queued_campaigns.member_key(p.id,row.customer_id) then raise exception 'INTERNAL_ERROR';end if;
  v_recipients:=v_recipients||jsonb_build_array(jsonb_build_object('customerId',row.customer_id,'commandId',row.command_id));
  v_members:=v_members||jsonb_build_array(ambassadors_local_customer_experiences.dto(row.command));
 end loop;
 v_expected:=jsonb_build_object('id',p.id,'name',p.name,'recipients',v_recipients);
 if jsonb_array_length(v_recipients) not between 1 and 10 or jsonb_typeof(p.receipt) is distinct from 'object'
  or p.receipt-'createdAt' is distinct from v_expected or p.receipt->>'createdAt' is null
  or (p.receipt->>'createdAt')::timestamptz is distinct from p.created_at then raise exception 'INTERNAL_ERROR';end if;
 return jsonb_build_object('receipt',p.receipt,'members',v_members);
end $$;
create or replace function public.ambassadors_local_queued_campaign_enqueue(p_org text,p_actor text,p_name text,p_customers text[],p_key text,p_transport_enabled boolean,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare p ambassadors_local_queued_campaigns.campaigns%rowtype;v_id uuid:=gen_random_uuid();v_customers text[];v_customer text;v_child jsonb;v_mapping jsonb:='[]';v_receipt jsonb;v_fingerprint text;v_created timestamptz;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_name is null or length(trim(p_name)) not between 1 and 120 or p_name ~ '[[:cntrl:]]' or p_customers is null or cardinality(p_customers) not between 1 and 10
  or exists(select 1 from unnest(p_customers) c where c is null or length(c) not between 1 and 120 or c<>trim(c) or c ~ '[[:cntrl:]]')
  or (select count(distinct c) from unnest(p_customers) c)<>cardinality(p_customers)
  or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key) then raise exception 'INVALID_INPUT';end if;
 select array_agg(c order by c collate "C") into v_customers from unnest(p_customers) c;
 v_fingerprint:=encode(public.digest(jsonb_build_object('name',trim(p_name),'customerIds',to_jsonb(v_customers))::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('queued-campaign:'||p_org||':'||p_actor||':'||p_key,0));
 select * into p from ambassadors_local_queued_campaigns.campaigns where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if p.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return p.receipt;end if;
 if p_transport_enabled is null or (p_bot_digest is not null and p_bot_digest !~ '^[a-f0-9]{64}$') then raise exception 'INVALID_INPUT';end if;
 if (select count(*) from public.customers where org_id=p_org and id=any(v_customers))<>cardinality(v_customers) then raise exception 'NOT_FOUND';end if;
 -- Canonical enqueue owns advisory -> customer locks. Never prelock command rows.
 foreach v_customer in array v_customers loop
  v_child:=public.ambassadors_local_customer_experience_enqueue(p_org,p_actor,v_customer,ambassadors_local_queued_campaigns.member_key(v_id,v_customer),p_transport_enabled,p_bot_digest);
  if v_child->>'customerId' is distinct from v_customer or v_child->>'id' is null then raise exception 'INTERNAL_ERROR';end if;
  v_mapping:=v_mapping||jsonb_build_array(jsonb_build_object('customerId',v_customer,'commandId',v_child->>'id'));
 end loop;
 v_created:=clock_timestamp();v_receipt:=jsonb_build_object('id',v_id,'name',trim(p_name),'createdAt',v_created,'recipients',v_mapping);
 insert into ambassadors_local_queued_campaigns.campaigns(id,org_id,actor_id,idempotency_key,name,fingerprint,receipt,created_at)
  values(v_id,p_org,p_actor,p_key,trim(p_name),v_fingerprint,v_receipt,v_created);
 insert into ambassadors_local_queued_campaigns.members(campaign_id,customer_id,command_id)
  select v_id,x->>'customerId',(x->>'commandId')::uuid from jsonb_array_elements(v_mapping) x;
 perform public.ambassadors_emit_event(p_org,null,'queued_campaign_created',case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','queued_campaign',null,null,
  'Staff queued a campaign.',jsonb_build_object('campaignId',v_id,'recipientCount',cardinality(v_customers)));
 return v_receipt;
end $$;
create or replace function public.ambassadors_local_queued_campaign_get(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare p ambassadors_local_queued_campaigns.campaigns%rowtype;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_id is null then raise exception 'INVALID_INPUT';end if;
 select * into p from ambassadors_local_queued_campaigns.campaigns where id=p_id and org_id=p_org;
 if not found then raise exception 'NOT_FOUND';end if;
 return ambassadors_local_queued_campaigns.snapshot(p)||jsonb_build_object('asOf',statement_timestamp());
end $$;
create or replace function public.ambassadors_local_queued_campaign_list(p_org text,p_actor text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 with scoped as materialized(select * from ambassadors_local_queued_campaigns.campaigns where org_id=p_org),
 limited as(select * from scoped order by created_at desc,id desc limit 20)
 select jsonb_build_object('asOf',statement_timestamp(),'total',(select count(*) from scoped),'limit',20,
  'campaigns',coalesce((select jsonb_agg(ambassadors_local_queued_campaigns.snapshot(p) order by p.created_at desc,p.id desc) from limited p),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on all functions in schema ambassadors_local_queued_campaigns from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_queued_campaigns to service_role;
revoke all on function public.ambassadors_local_queued_campaign_enqueue(text,text,text,text[],text,boolean,text),public.ambassadors_local_queued_campaign_get(text,text,uuid),public.ambassadors_local_queued_campaign_list(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_queued_campaign_enqueue(text,text,text,text[],text,boolean,text),public.ambassadors_local_queued_campaign_get(text,text,uuid),public.ambassadors_local_queued_campaign_list(text,text) to service_role;
notify pgrst,'reload schema';
commit;
