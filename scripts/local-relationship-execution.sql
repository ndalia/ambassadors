-- One scoped internal recovery draft. No notification, consent or purchase authority.
begin;
do $$ begin
 if current_database() not in ('ambassadors_demo_20261028','ambassadors_skincare_demo','ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test','ambassadors_relationship_execution_test')
  or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
  or (current_database() like 'ambassadors_relationship_%_test' and inet_server_port() is distinct from 54329) then raise exception 'Relationship execution requires an isolated loopback database';end if;
end $$;
create schema if not exists ambassadors_local_relationship_execution;
revoke all on schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_execution to service_role;
create table if not exists ambassadors_local_relationship_execution.grants(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 proposal_id uuid not null references ambassadors_local_relationship_objectives.proposals(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,plan_id uuid,
 case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,case_version integer not null,source_revision text not null,
 preview_revision text not null,product_id text not null references public.products(id),catalog_price_cents integer not null,max_price_cents integer not null,
 authorized_by text not null check(authorized_by='manager_demo'),authorized_at timestamptz not null,expires_at timestamptz not null,
 version integer not null default 1,state text not null default 'authorized' check(state in ('authorized','consumed','revoked','expired','blocked')),
 reason text not null,scope jsonb not null,unique(proposal_id)
);
create table if not exists ambassadors_local_relationship_execution.receipts(
 id uuid primary key default gen_random_uuid(),grant_id uuid not null unique references ambassadors_local_relationship_execution.grants(id) on delete cascade,
 offer_id uuid references ambassadors_local_recovery.offers(id),status text not null check(status in ('draft_prepared','blocked')),reason text not null,created_at timestamptz not null default clock_timestamp()
);
create unique index if not exists relationship_execution_one_linked_offer on ambassadors_local_relationship_execution.receipts(offer_id) where offer_id is not null;
create or replace function ambassadors_local_relationship_execution.freeze_scope() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if (to_jsonb(new)-array['version','state','reason']) is distinct from (to_jsonb(old)-array['version','state','reason']) then raise exception 'CONFLICT';end if;
 if old.state<>'authorized' or new.version<>old.version+1 or new.state='authorized' then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists relationship_execution_scope_immutable on ambassadors_local_relationship_execution.grants;
create trigger relationship_execution_scope_immutable before update on ambassadors_local_relationship_execution.grants for each row execute function ambassadors_local_relationship_execution.freeze_scope();
alter table ambassadors_local_relationship_execution.grants enable row level security;
alter table ambassadors_local_relationship_execution.receipts enable row level security;
revoke all on all tables in schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant select,insert,update on ambassadors_local_relationship_execution.grants to service_role;
grant select,insert on ambassadors_local_relationship_execution.receipts to service_role;
do $$ declare t text;begin foreach t in array array['grants','receipts'] loop
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_execution' and tablename=t and policyname='service_only') then
 execute format('create policy service_only on ambassadors_local_relationship_execution.%I for all to service_role using(true) with check(true)',t);end if;end loop;
end $$;
drop trigger if exists execution_receipt_immutable on ambassadors_local_relationship_execution.receipts;
create trigger execution_receipt_immutable before update or delete on ambassadors_local_relationship_execution.receipts for each row execute function public.ambassadors_reject_event_mutation();

create or replace function ambassadors_local_relationship_execution.preview(p_org text,p_customer text,p_objective uuid,p_product text) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; q ambassadors_local_relationship_objectives.proposals;k ambassadors_local_recovery.cases;
 c public.customers;p public.products;b jsonb;result jsonb;at_time timestamptz:=clock_timestamp();plan uuid;
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer;
 if o.id is null or o.state not in ('waiting','review_required') or o.deadline_at<=at_time or o.evaluations>=2880 then return null;end if;
 select * into q from ambassadors_local_relationship_objectives.proposals where objective_id=o.id and state='pending' and kind='delivery_recovery_review';
 if q.id is null then return null;end if;
 b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
 if not ambassadors_local_relationship_objectives.proposal_current(q,b) or b->'customer'->>'messagePreference'='none' then return null;end if;
 select * into k from ambassadors_local_recovery.cases where id::text=q.source_id and org_id=p_org and customer_id=p_customer;
 select * into c from public.customers where id=p_customer and org_id=p_org;
 select * into p from public.products where id=p_product and org_id=p_org;
 if p.id is null or not c.consented or round(p.price_cents::numeric*0.9)::integer>c.budget_cents
  or p.id=k.order_snapshot->>'productId' or lower(p.color)<>lower(k.order_snapshot->>'color')
  or not ambassadors_local_recovery.release_allowed(c,p,clock_timestamp())
  or not exists(select 1 from public.inventory where org_id=p_org and product_id=p.id and location_id='ONLINE' and qty>=1)
  or exists(select 1 from jsonb_array_elements(b->'purchases') purchase where purchase->>'productId'=p.id)
  or exists(select 1 from ambassadors_local_feedback.votes vote where vote.org_id=p_org and vote.customer_id=p_customer and vote.product_id=p.id and vote.value='not_for_me')
  or exists(select 1 from ambassadors_local_recovery.offers f where f.id=k.current_offer_id and (f.status='redeemed' or (f.status in ('proposed','approved') and f.expires_at>clock_timestamp()))) then return null;end if;
 select id into plan from ambassadors_local_relationship_planning.plans where objective_id=o.id and body->>'proposalId'=q.id::text order by created_at desc limit 1;
 result:=jsonb_build_object('objectiveId',o.id,'proposalId',q.id,'planId',plan,'customerId',p_customer,'customerName',c.name,
  'caseId',k.id,'caseVersion',k.version,'sourceRevision',q.source_revision,'originalProductName',k.order_snapshot->>'productName',
  'product',ambassadors_local_recovery.product_json(p),'catalogPriceCents',p.price_cents,'priceCents',round(p.price_cents::numeric*0.9)::integer,
  'discountPercent',10,'quantity',1,'maxEffects',1,'maxDurationSeconds',86400,'objectiveDeadlineAt',o.deadline_at,
  'reason','Prepare one internal fixed 10% recovery draft. A separate Manager decision and fresh customer purchase consent remain required.');
 return result||jsonb_build_object('revision',encode(public.digest((result-'planId'-'customerName'-'reason')::text||jsonb_build_array(c.consented,c.budget_cents,b->'customer'->>'messagePreference',to_jsonb(c)->'beauty'->'vipEarlyAccess')::text,'sha256'),'hex'),'asOf',clock_timestamp());
end $$;

create or replace function ambassadors_local_relationship_execution.execution_json(g ambassadors_local_relationship_execution.grants) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_relationship_execution.receipts;f ambassadors_local_recovery.offers;o ambassadors_local_relationship_objectives.objectives;purchase jsonb;state text;why text;at_time timestamptz:=clock_timestamp();
begin
 select * into r from ambassadors_local_relationship_execution.receipts where grant_id=g.id;
 select * into f from ambassadors_local_recovery.offers where id=r.offer_id and org_id=g.org_id;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=g.objective_id;
 if f.status='redeemed' then
  select jsonb_build_object('orderId',ord.id,'receiptId',a.id,'totalCents',ord.total_cents,'completedAt',a.created_at) into purchase
   from public.orders ord join public.action_receipts a on a.order_id=ord.id and a.org_id=ord.org_id and a.run_id=ord.run_id
   where ord.id=f.redemption_order_id and a.id=f.redemption_receipt_id and ord.org_id=g.org_id and ord.customer_id=g.customer_id
    and ord.product_id=g.product_id and ord.total_cents=f.price_cents and ord.status='simulated_completed';
 end if;
 state:=case when purchase is not null then 'redeemed' when g.state in ('revoked','blocked','expired') then g.state
  when f.status in ('rejected','revoked') then f.status when coalesce(f.expires_at,g.expires_at)<=at_time then 'expired'
  when f.status='proposed' then 'awaiting_manager' when f.status='approved' then 'awaiting_customer'
  when g.state='authorized' and o.state='paused' then 'paused' when g.state='consumed' then 'blocked' else g.state end;
 why:=case state when 'redeemed' then 'The linked recovery offer produced a receipt-backed simulated purchase. The original shipment issue is not marked resolved.'
  when 'awaiting_manager' then 'The brand agent prepared an internal draft. A separate Manager offer decision is required; no notification was sent by this execution.'
  when 'awaiting_customer' then 'The Manager approved the linked offer. Fresh customer purchase consent is still required.'
  when 'blocked' then case when g.state='consumed' then 'The linked outcome could not be verified against its canonical receipt. Review the saved recovery workflow.' else g.reason end
  when 'paused' then 'The objective is paused. This unused grant retains its original expiry.' when 'expired' then 'The grant or linked offer expired. No automatic renewal is permitted.'
  else g.reason end;
 return jsonb_build_object('id',g.id,'grant',jsonb_build_object('id',g.id,'version',g.version,'capability','prepare_recovery_offer','objectiveId',g.objective_id,'proposalId',g.proposal_id,'planId',g.plan_id,
  'customerId',g.customer_id,'previewRevision',g.preview_revision,'caseId',g.case_id,'caseVersion',g.case_version,'sourceRevision',g.source_revision,'productId',g.product_id,
  'catalogPriceCents',g.catalog_price_cents,'maxPriceCents',g.max_price_cents,'discountPercent',10,'quantity',1,'maxEffects',1,'authorizedBy',g.authorized_by,'authorizedAt',g.authorized_at,'expiresAt',g.expires_at,
  'state',g.state,'reason',g.reason,'canRevoke',g.state='authorized'),
  'receipt',case when r.id is null then null else jsonb_build_object('id',r.id,'grantId',g.id,'objectiveId',g.objective_id,'proposalId',g.proposal_id,'customerId',g.customer_id,'capability','prepare_recovery_offer','actor','brand_agent','caseId',g.case_id,'offerId',r.offer_id,'status',r.status,'reason',r.reason,'createdAt',r.created_at) end,
  'status',state,'reason',why,'observedAt',at_time,'offer',case when f.id is null then null else jsonb_build_object('id',f.id,'version',f.version,'status',f.status,'expiresAt',f.expires_at) end,'recoveryPurchase',purchase);
end $$;

create or replace function public.ambassadors_relationship_execution_get(p_org text,p_actor text,p_customer text,p_product text default null) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare oid uuid;preview jsonb;history jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 select id into oid from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer order by created_at desc,id desc limit 1;
 preview:=ambassadors_local_relationship_execution.preview(p_org,p_customer,oid,p_product);
 if exists(select 1 from ambassadors_local_relationship_execution.grants where proposal_id=(preview->>'proposalId')::uuid) then preview:=null;end if;
 select coalesce(jsonb_agg(item order by authorized_at desc,id desc),'[]'::jsonb) into history from (
  select g.id,g.authorized_at,ambassadors_local_relationship_execution.execution_json(g) item from ambassadors_local_relationship_execution.grants g
   where g.org_id=p_org and g.customer_id=p_customer and g.objective_id=oid order by authorized_at desc,id desc limit 20) rows;
 return jsonb_build_object('enabled',false,'preview',preview,'unavailableReason',case when preview is null then 'A current delivery-care proposal and an eligible alternative are required. Each proposal permits only one grant.' else null end,
  'latest',history->0,'history',history,'historyLimit',20);
end $$;

create or replace function public.ambassadors_relationship_execution_command(p_org text,p_actor text,p_customer text,p_objective uuid,p_expected_version integer,p_action text,p_preview_revision text,p_product text,p_grant uuid,p_expected_grant_version integer,p_key text,p_runtime_enabled boolean) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;prior ambassadors_local_relationship_objectives.commands;g ambassadors_local_relationship_execution.grants;
 q ambassadors_local_relationship_objectives.proposals;k ambassadors_local_recovery.cases;v jsonb;result jsonb;fp text;at_time timestamptz;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('authorize_execution','revoke_execution') or p_objective is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160
  or (p_action='authorize_execution' and (p_preview_revision is null or length(p_preview_revision)<>64 or p_grant is not null or p_expected_grant_version is not null))
  or (p_action='revoke_execution' and (p_grant is null or p_expected_grant_version is null or p_expected_grant_version<1 or p_preview_revision is not null)) then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array(p_customer,p_action,p_objective,p_expected_version,p_preview_revision,p_grant,p_expected_grant_version)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_action='authorize_execution' then
  if p_runtime_enabled is distinct from true then raise exception 'NOT_CONFIGURED';end if;
  select * into q from ambassadors_local_relationship_objectives.proposals where objective_id=p_objective and org_id=p_org and customer_id=p_customer and state='pending' and kind='delivery_recovery_review';
  if q.id is null then raise exception 'CONFLICT';end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||q.source_id,0));
  select * into k from ambassadors_local_recovery.cases where id::text=q.source_id and org_id=p_org and customer_id=p_customer for update;
  perform 1 from ambassadors_local_recovery.offers where id=k.current_offer_id for update;
  perform 1 from public.customers where id=p_customer and org_id=p_org for share;
  perform 1 from public.products where id=p_product and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=p_product and location_id='ONLINE' for share;
 end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
 if o.id is null then raise exception 'NOT_FOUND';end if;
 if o.version<>p_expected_version then raise exception 'CONFLICT';end if;
 at_time:=clock_timestamp();
 if p_action='authorize_execution' then
  v:=ambassadors_local_relationship_execution.preview(p_org,p_customer,o.id,p_product);
  if v is null or v->>'revision'<>p_preview_revision or exists(select 1 from ambassadors_local_relationship_execution.grants where proposal_id=(v->>'proposalId')::uuid) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_relationship_execution.grants(org_id,objective_id,proposal_id,customer_id,plan_id,case_id,case_version,source_revision,preview_revision,product_id,catalog_price_cents,max_price_cents,authorized_by,authorized_at,expires_at,scope,reason)
   values(p_org,o.id,(v->>'proposalId')::uuid,p_customer,(v->>'planId')::uuid,(v->>'caseId')::uuid,(v->>'caseVersion')::integer,v->>'sourceRevision',v->>'revision',p_product,(v->>'catalogPriceCents')::integer,(v->>'priceCents')::integer,p_actor,at_time,least(at_time+interval '86400 seconds',o.deadline_at),v,'Manager authorized one internal recovery draft; offer approval and customer consent remain separate.') returning * into g;
 else
  select * into g from ambassadors_local_relationship_execution.grants where id=p_grant and objective_id=o.id and org_id=p_org and customer_id=p_customer for update;
  if g.id is null then raise exception 'NOT_FOUND';end if;
  if g.version<>p_expected_grant_version or g.state<>'authorized' then raise exception 'CONFLICT';end if;
  update ambassadors_local_relationship_execution.grants set state='revoked',version=version+1,reason='The Manager cancelled this unused grant. No draft was prepared.' where id=g.id returning * into g;
 end if;
 update ambassadors_local_relationship_objectives.objectives set version=version+1 where id=o.id returning * into o;
 result:=jsonb_build_object('id',gen_random_uuid(),'action',p_action,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',at_time,'grantId',g.id,'grantVersion',g.version,'previewRevision',g.preview_revision);
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fp,o.id,result);
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,p_action,o.version,g.reason);
 return result;
end $$;

create or replace function public.ambassadors_relationship_execution_tick(p_org text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare candidate ambassadors_local_relationship_execution.grants;g ambassadors_local_relationship_execution.grants;o ambassadors_local_relationship_objectives.objectives;
 k ambassadors_local_recovery.cases;q ambassadors_local_relationship_objectives.proposals;c public.customers;p public.products;r ambassadors_local_relationship_execution.receipts;
 v jsonb;why text;terminal text;offer uuid;at_time timestamptz;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 -- Discover without locking grants. Paused, unexpired work does not block another customer.
 for candidate in select x.* from ambassadors_local_relationship_execution.grants x join ambassadors_local_relationship_objectives.objectives obj on obj.id=x.objective_id
  where x.org_id=p_org and x.state='authorized' and (obj.state<>'paused' or x.expires_at<=clock_timestamp() or obj.deadline_at<=clock_timestamp()) order by x.authorized_at,x.id limit 20 loop
  if not pg_try_advisory_xact_lock(hashtextextended('recovery-case:'||candidate.case_id::text,0)) then continue;end if;
  select * into k from ambassadors_local_recovery.cases where id=candidate.case_id and org_id=p_org for update;
  perform 1 from ambassadors_local_recovery.offers where id=k.current_offer_id for update;
  select * into c from public.customers where id=candidate.customer_id and org_id=p_org for share;
  select * into p from public.products where id=candidate.product_id and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=candidate.product_id and location_id='ONLINE' for share;
  select * into o from ambassadors_local_relationship_objectives.objectives where id=candidate.objective_id for update;
  select * into g from ambassadors_local_relationship_execution.grants where id=candidate.id for update;
  if g.state<>'authorized' then return jsonb_build_object('processed',false);end if;
  select * into r from ambassadors_local_relationship_execution.receipts where grant_id=g.id;
  if r.id is not null then return jsonb_build_object('processed',false);end if;
  at_time:=clock_timestamp();why:=null;terminal:='blocked';
  if g.expires_at<=at_time or o.deadline_at<=at_time then terminal:='expired';why:='The original grant or objective deadline expired. No draft was prepared.';
  elsif o.state='paused' then return jsonb_build_object('processed',false);
  elsif o.state not in ('waiting','review_required') then why:='The objective no longer permits this action. No draft was prepared.';
  elsif not c.consented or coalesce((select message_preference from ambassadors_local_context.profiles where customer_id=c.id and org_id=p_org),'proactive')='none' then why:='Customer permission no longer permits this action. No draft was prepared.';
  else
   v:=ambassadors_local_relationship_execution.preview(p_org,g.customer_id,o.id,g.product_id);
   if v is null or v->>'revision'<>g.preview_revision then why:='The approved case, product, quote or permission changed. Review the current canonical workflow; this grant cannot renew itself.';end if;
  end if;
  if why is null then
   begin
    offer:=ambassadors_local_recovery.prepare_offer(p_org,'brand_agent',g.case_id,g.product_id,g.case_version,least(g.expires_at,o.deadline_at));
   exception when raise_exception then
    if sqlerrm not in ('CONFLICT','UNAUTHORIZED','CONSENT_REQUIRED','INSUFFICIENT_STOCK','INVALID_INPUT','NOT_FOUND') then raise;end if;
    terminal:=case when least(g.expires_at,o.deadline_at)<=clock_timestamp() then 'expired' else 'blocked' end;
    why:='The canonical recovery policy no longer permits this draft. The unused action was closed without an offer.';
   end;
  end if;
  if offer is not null then
   why:='The brand agent prepared exactly one internal recovery draft. Manager offer approval and fresh customer purchase consent remain required.';
   update ambassadors_local_relationship_execution.grants set state='consumed',version=version+1,reason=why where id=g.id;
   insert into ambassadors_local_relationship_execution.receipts(grant_id,offer_id,status,reason) values(g.id,offer,'draft_prepared',why);
  else
   update ambassadors_local_relationship_execution.grants set state=terminal,version=version+1,reason=why where id=g.id;
   insert into ambassadors_local_relationship_execution.receipts(grant_id,status,reason) values(g.id,'blocked',why);
  end if;
  update ambassadors_local_relationship_objectives.objectives set next_wake_at=case when state in ('waiting','review_required') then at_time else next_wake_at end where id=o.id;
  insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,'brand_agent','execution_'||case when offer is null then terminal else 'draft_prepared' end,o.version,why);
  return jsonb_build_object('processed',true,'objectiveId',o.id,'state',case when offer is null then terminal else 'awaiting_manager' end);
 end loop;
 return jsonb_build_object('processed',false);
end $$;

-- Suppression is restricted to the successful execution's exact still-current offer.
create or replace function ambassadors_local_relationship_execution.awaiting_offer(p_org text,p_customer text,p_case text) returns boolean
language sql volatile security invoker set search_path=pg_catalog as $$
 select exists(select 1 from ambassadors_local_relationship_execution.grants g join ambassadors_local_relationship_execution.receipts r on r.grant_id=g.id and r.status='draft_prepared'
  join ambassadors_local_recovery.cases k on k.id=g.case_id and k.org_id=g.org_id join ambassadors_local_recovery.offers f on f.id=r.offer_id and f.case_id=k.id and f.customer_id=g.customer_id
  where g.org_id=p_org and g.customer_id=p_customer and g.case_id::text=p_case and g.state='consumed' and k.current_offer_id=f.id and f.status in ('proposed','approved') and f.expires_at>clock_timestamp());
$$;
revoke all on all functions in schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_execution to service_role;
revoke all on function public.ambassadors_relationship_execution_get(text,text,text,text),public.ambassadors_relationship_execution_command(text,text,text,uuid,integer,text,text,text,uuid,integer,text,boolean),public.ambassadors_relationship_execution_tick(text) from public,anon,authenticated;
grant execute on function public.ambassadors_relationship_execution_get(text,text,text,text),public.ambassadors_relationship_execution_command(text,text,text,uuid,integer,text,text,text,uuid,integer,text,boolean),public.ambassadors_relationship_execution_tick(text) to service_role;
notify pgrst,'reload schema';
commit;
