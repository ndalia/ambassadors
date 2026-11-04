-- Bounded service-role SMS worker execution. This migration adds no provider,
-- scheduler, HTTP route, customer authority, or fake delivery behavior.
alter table ambassadors_sms_private.outbox add column if not exists sending_started_at timestamptz;
-- Existing sending rows predate the worker timestamp. A migration-time mark is
-- conservative: they are observed first and never immediately resent.
update ambassadors_sms_private.outbox
   set sending_started_at=clock_timestamp()
 where state='sending' and sending_started_at is null;

create index if not exists sms_outbox_worker_due
  on ambassadors_sms_private.outbox(org_id,not_before,created_at,id)
  where state in ('ready','retry','claimed');
create index if not exists sms_outbox_worker_stale
  on ambassadors_sms_private.outbox(org_id,sending_started_at,created_at,id)
  where state='sending';

create or replace function public.ambassadors_sms_worker_claim(p_org text,p_account text,p_service text,p_key text)
returns jsonb
language plpgsql security invoker set search_path=''
as $$
declare candidate record;r ambassadors_sms_private.outbox%rowtype;v jsonb;req jsonb;v_none jsonb:=jsonb_build_object('kind','none');
begin
 if p_org is distinct from 'northline' or p_account is null or p_account !~ '^AC[0-9a-fA-F]{32}$'
  or p_service is null or p_service !~ '^MG[0-9a-fA-F]{32}$' or length(coalesce(p_key,'')) not between 8 and 160 then
  raise exception using message='INVALID_INPUT',detail='A bounded worker scope and idempotency key are required.';
 end if;
 req:=jsonb_build_object('account',p_account,'service',p_service);
 v:=public.ambassadors_mutation_replay(p_org,'sms_worker_claim',p_key,req);
 if v is not null then
  if v->>'kind'='none' then return null;end if;
  return v;
 end if;

 -- Candidate discovery is deliberately selector-free. The customer lock is
 -- acquired before the outbox lock and the predicates are repeated afterward.
 for candidate in
  select o.id,o.customer_id
    from ambassadors_sms_private.outbox o
   where o.org_id=p_org and o.state in ('ready','retry','claimed')
     and (o.expires_at<=clock_timestamp()
       or (o.state in ('ready','retry') and o.attempt>=3)
       or (o.not_before<=clock_timestamp() and (o.state<>'claimed' or o.claim_until<=clock_timestamp())))
     and exists(select 1 from ambassadors_sms_private.contacts c
                 where c.id=o.contact_id and c.org_id=p_org and c.customer_id=o.customer_id
                   and c.account_sid=p_account and c.service_sid=p_service)
     and (o.expires_at<=clock_timestamp() or o.attempt>=3 or not exists(select 1 from ambassadors_sms_private.outbox older
                     where older.org_id=o.org_id and older.customer_id=o.customer_id
                       and (older.created_at,older.id)<(o.created_at,o.id)
                       and ((older.state in ('ready','retry','claimed') and older.expires_at>clock_timestamp())
                         or older.state in ('sending','unknown','delivery_conflict'))))
   order by o.created_at,o.id
   limit 1
 loop
  perform ambassadors_sms_private.guard(p_org,candidate.customer_id);
  select * into r from ambassadors_sms_private.outbox where id=candidate.id and org_id=p_org and customer_id=candidate.customer_id for update;
  if not found or r.state not in ('ready','retry','claimed')
   or (r.expires_at>clock_timestamp() and r.attempt<3 and r.not_before>clock_timestamp())
   or (r.expires_at>clock_timestamp() and r.state='claimed' and r.claim_until>clock_timestamp()) then continue;end if;
  if not exists(select 1 from ambassadors_sms_private.contacts c where c.id=r.contact_id and c.org_id=p_org and c.customer_id=r.customer_id
                 and c.account_sid=p_account and c.service_sid=p_service) then continue;end if;
  if r.expires_at>clock_timestamp() and r.attempt<3 and exists(select 1 from ambassadors_sms_private.outbox older where older.org_id=r.org_id and older.customer_id=r.customer_id
     and (older.created_at,older.id)<(r.created_at,r.id)
     and ((older.state in ('ready','retry','claimed') and older.expires_at>clock_timestamp())
       or older.state in ('sending','unknown','delivery_conflict'))) then continue;end if;
  -- One worker run claims or suppresses at most one intent. Suppression is a
  -- null/idle run result; the persisted key prevents a retry from consuming
  -- another intent.
  if r.attempt>=3 or r.expires_at<=clock_timestamp() or not ambassadors_sms_private.live(r) then
   update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id returning * into r;
   perform ambassadors_sms_private.event(p_org,r.customer_id,'sms_suppressed',r.id,r.task_id,r.state);
   perform public.ambassadors_save_mutation(p_org,'sms_worker_claim',p_key,req,v_none);
   return null;
  end if;
  update ambassadors_sms_private.outbox
     set state='claimed',revision=revision+1,attempt=attempt+1,attempt_id=gen_random_uuid(),claim_until=clock_timestamp()+interval '30 seconds',
         result_digest=null,result_kind=null,result_code=null,sending_started_at=null
   where id=r.id returning * into r;
  v:=ambassadors_sms_private.claim_dto(r);
  perform ambassadors_sms_private.event(p_org,r.customer_id,'sms_claimed',r.id,r.task_id,r.state);
  perform public.ambassadors_save_mutation(p_org,'sms_worker_claim',p_key,req,v);
  return v;
 end loop;
 perform public.ambassadors_save_mutation(p_org,'sms_worker_claim',p_key,req,v_none);
 return null;
end;
$$;

create or replace function public.ambassadors_sms_worker_begin(p_org text,p_id uuid,p_revision bigint,p_attempt uuid,p_account text,p_service text)
returns jsonb
language plpgsql security invoker set search_path=''
as $$
declare customer text;r ambassadors_sms_private.outbox%rowtype;s ambassadors_sms_private.contacts%rowtype;
begin
 if p_org is distinct from 'northline' or p_id is null or p_revision is null or p_attempt is null
  or p_account is null or p_account !~ '^AC[0-9a-fA-F]{32}$' or p_service is null or p_service !~ '^MG[0-9a-fA-F]{32}$' then
  raise exception using message='INVALID_INPUT',detail='A bounded worker attempt and provider scope are required.';
 end if;
 select customer_id into customer from ambassadors_sms_private.outbox where id=p_id and org_id=p_org;
 if not found then raise exception using message='UNAUTHORIZED',detail='The notification attempt is unavailable.';end if;
 perform ambassadors_sms_private.guard(p_org,customer);
 select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=customer for update;
 if not found then raise exception using message='UNAUTHORIZED',detail='The notification attempt is unavailable.';end if;
 select * into s from ambassadors_sms_private.contacts where id=r.contact_id and org_id=p_org and customer_id=customer for share;
 if not found or s.account_sid is distinct from p_account or s.service_sid is distinct from p_service then
  raise exception using message='UNAUTHORIZED',detail='The configured provider scope changed.';
 end if;
 -- A retried worker call observes any work that another attempt already began
 -- or settled; it never receives a phone and never sends twice.
 if r.state<>'claimed' or r.revision is distinct from p_revision or r.attempt_id is distinct from p_attempt
  or r.claim_until is null or r.claim_until<=clock_timestamp() then
  return jsonb_build_object('kind','observed','receipt',ambassadors_sms_private.receipt(r));
 end if;
 if not ambassadors_sms_private.live(r) then
  update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id returning * into r;
  perform ambassadors_sms_private.event(p_org,customer,'sms_suppressed',r.id,r.task_id,r.state);
  return jsonb_build_object('kind','observed','receipt',ambassadors_sms_private.receipt(r));
 end if;
 update ambassadors_sms_private.outbox set state='sending',claim_until=null,sending_started_at=clock_timestamp()
  where id=r.id and state='claimed' and revision=p_revision and attempt_id=p_attempt returning * into r;
 if not found then
  select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=customer;
  return jsonb_build_object('kind','observed','receipt',ambassadors_sms_private.receipt(r));
 end if;
 perform ambassadors_sms_private.event(p_org,customer,'sms_sending',r.id,r.task_id,r.state);
 return jsonb_build_object('kind','send','phone',s.phone_e164);
end;
$$;

create or replace function public.ambassadors_sms_worker_suppress(p_org text,p_id uuid,p_revision bigint,p_attempt uuid)
returns jsonb
language plpgsql security invoker set search_path=''
as $$
declare customer text;r ambassadors_sms_private.outbox%rowtype;
begin
 if p_org is distinct from 'northline' or p_id is null or p_revision is null or p_attempt is null then raise exception using message='INVALID_INPUT';end if;
 select customer_id into customer from ambassadors_sms_private.outbox where id=p_id and org_id=p_org;
 if not found then raise exception using message='UNAUTHORIZED',detail='The notification attempt is unavailable.';end if;
 perform ambassadors_sms_private.guard(p_org,customer);
 select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=customer for update;
 if not found then raise exception using message='UNAUTHORIZED',detail='The notification attempt is unavailable.';end if;
 if r.state in ('suppressed','accepted','delivered','failed','unknown','delivery_conflict') then return ambassadors_sms_private.receipt(r);end if;
 if r.state<>'claimed' or r.revision is distinct from p_revision or r.attempt_id is distinct from p_attempt then
  raise exception using message='CONFLICT',detail='The notification claim changed.';
 end if;
 update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id returning * into r;
 perform ambassadors_sms_private.event(p_org,customer,'sms_suppressed',r.id,r.task_id,r.state);
 return ambassadors_sms_private.receipt(r);
end;
$$;

create or replace function public.ambassadors_sms_worker_settle(p_org text,p_id uuid,p_revision bigint,p_attempt uuid,p_result jsonb,p_requested_at timestamptz default null)
returns jsonb
language plpgsql security invoker set search_path=''
as $$
declare customer text;
begin
 if p_org is distinct from 'northline' or p_id is null or p_revision is null or p_attempt is null then raise exception using message='INVALID_INPUT';end if;
 select customer_id into customer from ambassadors_sms_private.outbox where id=p_id and org_id=p_org;
 if not found then raise exception using message='UNAUTHORIZED',detail='The notification attempt is unavailable.';end if;
 perform ambassadors_sms_private.guard(p_org,customer);
 return public.ambassadors_sms_settle(p_org,customer,p_id,p_revision,p_attempt,p_result,p_requested_at);
end;
$$;

create or replace function public.ambassadors_sms_worker_reconcile(p_org text,p_key text)
returns jsonb
language plpgsql security invoker set search_path=''
as $$
declare candidate record;r ambassadors_sms_private.outbox%rowtype;v jsonb;req jsonb;
begin
 if p_org is distinct from 'northline' or length(coalesce(p_key,'')) not between 8 and 160 then
  raise exception using message='INVALID_INPUT',detail='A bounded worker reconciliation key is required.';
 end if;
 req:=jsonb_build_object('organization',p_org,'staleAfterSeconds',120,'limit',1);
 v:=public.ambassadors_mutation_replay(p_org,'sms_worker_reconcile',p_key,req);
 if v is not null then return v;end if;
 for candidate in
  select id,customer_id from ambassadors_sms_private.outbox
   where org_id=p_org and state='sending' and sending_started_at is not null
     and sending_started_at<=clock_timestamp()-interval '120 seconds'
   order by sending_started_at,created_at,id limit 1
 loop
  perform ambassadors_sms_private.guard(p_org,candidate.customer_id);
  select * into r from ambassadors_sms_private.outbox where id=candidate.id and org_id=p_org and customer_id=candidate.customer_id for update;
  if not found or r.state<>'sending' or r.sending_started_at is null or r.sending_started_at>clock_timestamp()-interval '120 seconds' then continue;end if;
  update ambassadors_sms_private.outbox set state='unknown',revision=revision+1,claim_until=null,result_kind='unknown',result_code='PROVIDER_RESULT_UNKNOWN'
   where id=r.id returning * into r;
  perform ambassadors_sms_private.event(p_org,r.customer_id,'sms_attempt_reconciled',r.id,r.task_id,r.state);
  v:=jsonb_build_object('markedUnknown',1);
  perform public.ambassadors_save_mutation(p_org,'sms_worker_reconcile',p_key,req,v);
  return v;
 end loop;
 v:=jsonb_build_object('markedUnknown',0);
 perform public.ambassadors_save_mutation(p_org,'sms_worker_reconcile',p_key,req,v);
 return v;
end;
$$;

revoke all on function public.ambassadors_sms_worker_claim(text,text,text,text) from public,anon,authenticated;
revoke all on function public.ambassadors_sms_worker_begin(text,uuid,bigint,uuid,text,text) from public,anon,authenticated;
revoke all on function public.ambassadors_sms_worker_suppress(text,uuid,bigint,uuid) from public,anon,authenticated;
revoke all on function public.ambassadors_sms_worker_settle(text,uuid,bigint,uuid,jsonb,timestamptz) from public,anon,authenticated;
revoke all on function public.ambassadors_sms_worker_reconcile(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_sms_worker_claim(text,text,text,text) to service_role;
grant execute on function public.ambassadors_sms_worker_begin(text,uuid,bigint,uuid,text,text) to service_role;
grant execute on function public.ambassadors_sms_worker_suppress(text,uuid,bigint,uuid) to service_role;
grant execute on function public.ambassadors_sms_worker_settle(text,uuid,bigint,uuid,jsonb,timestamptz) to service_role;
grant execute on function public.ambassadors_sms_worker_reconcile(text,text) to service_role;

notify pgrst,'reload schema';
