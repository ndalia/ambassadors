-- Managed SMS notification outbox migration. No runtime/route/phone/provider
-- registration is enabled by this schema alone.
-- Requires the existing Northline base, mutation/event helpers and customer-agent schema.
-- Keep this schema OUT of Supabase exposed_schemas. Only service_role uses public RPCs.
create schema if not exists ambassadors_sms_private;
revoke all on schema ambassadors_sms_private from public, anon, authenticated;
grant usage on schema ambassadors_sms_private to service_role;

create table if not exists ambassadors_sms_private.contacts (
 id uuid primary key default gen_random_uuid(), org_id text not null check(org_id='northline') references public.organizations(id),
 customer_id text not null references public.customers(id), phone_e164 text check(phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
 account_sid text not null check(account_sid ~ '^AC[0-9a-fA-F]{32}$'), service_sid text not null check(service_sid ~ '^MG[0-9a-fA-F]{32}$'),
 revision bigint not null default 1 check(revision>0), opted_out boolean not null default false,
 verified_until timestamptz not null, evidence_id uuid not null, verified_by text not null check(verified_by='manager_demo'),
 created_at timestamptz not null default clock_timestamp(), unique(org_id,customer_id), unique(id,org_id,customer_id),
 unique(org_id,account_sid,service_sid,phone_e164), check(verified_until>created_at and verified_until<=created_at+interval '24 hours')
);
create table if not exists ambassadors_sms_private.consents (
 id uuid primary key default gen_random_uuid(),org_id text not null check(org_id='northline'),customer_id text not null,contact_id uuid not null,
 purpose text not null default 'demo_notification' check(purpose='demo_notification'),
 granted_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null,revoked_at timestamptz,
 foreign key(contact_id,org_id,customer_id) references ambassadors_sms_private.contacts(id,org_id,customer_id),
 unique(id,contact_id,org_id,customer_id),check(expires_at>granted_at and expires_at<=granted_at+interval '1 hour')
);
create unique index if not exists sms_one_current_consent on ambassadors_sms_private.consents(contact_id) where revoked_at is null;
create table if not exists ambassadors_sms_private.outbox (
 id uuid primary key default gen_random_uuid(),org_id text not null check(org_id='northline'),customer_id text not null,task_id uuid not null references public.agent_tasks(id),
 task_version integer not null check(task_version>=0),contact_id uuid not null,contact_revision bigint not null check(contact_revision>0),consent_id uuid not null unique,
 idempotency_key text not null check(length(idempotency_key) between 8 and 160),fingerprint text not null check(fingerprint ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz not null,state text not null default 'ready' check(state in ('ready','claimed','sending','retry','accepted','delivered','failed','suppressed','unknown','delivery_conflict')),
 revision bigint not null default 1 check(revision>0),attempt integer not null default 0 check(attempt between 0 and 3),attempt_id uuid,
 claim_until timestamptz,not_before timestamptz not null default clock_timestamp(),provider_sid text unique check(provider_sid is null or provider_sid ~ '^SM[0-9a-fA-F]{32}$'),
 provider_status text check(provider_status is null or provider_status in ('accepted','queued','sending','sent','delivered','failed','undelivered','canceled')),
 result_digest text,result_kind text check(result_kind is null or result_kind in ('accepted','retry_safe','rejected','unknown')),result_code text check(result_code is null or result_code='PROVIDER_RESULT_UNKNOWN' or result_code ~ '^TWILIO_[0-9]{1,8}$'),created_at timestamptz not null default clock_timestamp(),retain_until timestamptz not null default clock_timestamp()+interval '30 days',
 foreign key(consent_id,contact_id,org_id,customer_id) references ambassadors_sms_private.consents(id,contact_id,org_id,customer_id),
 unique(id,contact_id,org_id),unique(org_id,customer_id,idempotency_key),check(expires_at>created_at and expires_at<=created_at+interval '5 minutes'),
 check((attempt=0 and attempt_id is null) or (attempt>0 and attempt_id is not null))
);
create table if not exists ambassadors_sms_private.callbacks (
 id uuid primary key default gen_random_uuid(),org_id text not null check(org_id='northline'),contact_id uuid not null references ambassadors_sms_private.contacts(id),
 notification_id uuid references ambassadors_sms_private.outbox(id),attempt_id uuid,account_sid text not null,service_sid text not null,
 message_sid text not null check(message_sid ~ '^SM[0-9a-fA-F]{32}$'),kind text not null check(kind in ('status','stop')),
 fingerprint text not null check(fingerprint ~ '^[a-f0-9]{64}$'),status text,error_code text check(error_code is null or error_code ~ '^[0-9]{1,8}$'),
 foreign key(notification_id,contact_id,org_id) references ambassadors_sms_private.outbox(id,contact_id,org_id),
 check((kind='status' and notification_id is not null and attempt_id is not null and status is not null and status in ('accepted','queued','sending','sent','delivered','failed','undelivered','canceled'))
  or (kind='stop' and notification_id is null and attempt_id is null and status is null)),
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '30 days',
 unique(org_id,fingerprint)
);
create index if not exists sms_outbox_due on ambassadors_sms_private.outbox(org_id,customer_id,not_before) where state in ('ready','retry','claimed');
create index if not exists sms_callbacks_retention on ambassadors_sms_private.callbacks(expires_at);
alter table ambassadors_sms_private.contacts enable row level security;
alter table ambassadors_sms_private.consents enable row level security;
alter table ambassadors_sms_private.outbox enable row level security;
alter table ambassadors_sms_private.callbacks enable row level security;
revoke all on all tables in schema ambassadors_sms_private from public,anon,authenticated,service_role;
grant select,insert,update on ambassadors_sms_private.contacts,ambassadors_sms_private.consents,ambassadors_sms_private.outbox to service_role;
grant select,insert,delete on ambassadors_sms_private.callbacks to service_role;
do $$ begin
 if not exists (select 1 from pg_catalog.pg_policies where schemaname='ambassadors_sms_private' and tablename='contacts' and policyname='sms_contacts_backend') then
  execute 'create policy sms_contacts_backend on ambassadors_sms_private.contacts for all to service_role using(true) with check(true)';
 end if;
 if not exists (select 1 from pg_catalog.pg_policies where schemaname='ambassadors_sms_private' and tablename='consents' and policyname='sms_consents_backend') then
  execute 'create policy sms_consents_backend on ambassadors_sms_private.consents for all to service_role using(true) with check(true)';
 end if;
 if not exists (select 1 from pg_catalog.pg_policies where schemaname='ambassadors_sms_private' and tablename='outbox' and policyname='sms_outbox_backend') then
  execute 'create policy sms_outbox_backend on ambassadors_sms_private.outbox for all to service_role using(true) with check(true)';
 end if;
 if not exists (select 1 from pg_catalog.pg_policies where schemaname='ambassadors_sms_private' and tablename='callbacks' and policyname='sms_callbacks_backend') then
  execute 'create policy sms_callbacks_backend on ambassadors_sms_private.callbacks for all to service_role using(true) with check(true)';
 end if;
end $$;

create or replace function ambassadors_sms_private.guard(p_org text,p_customer text) returns void
language plpgsql security invoker set search_path='' as $$
begin
 if p_org is distinct from 'northline' or p_customer is null or p_customer not in ('maya','jordan','priya') then
  raise exception using message='UNAUTHORIZED',detail='A scoped customer is required.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org||':sms:'||p_customer,0));
 perform 1 from public.customers where org_id=p_org and id=p_customer for share;
 if not found then raise exception using message='UNAUTHORIZED',detail='The customer is unavailable.';end if;
end;$$;
create or replace function ambassadors_sms_private.receipt(p ambassadors_sms_private.outbox) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',(p).id,'taskId',(p).task_id,'channel','sms','state',(p).state);
$$;
create or replace function ambassadors_sms_private.claim_dto(p ambassadors_sms_private.outbox) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',(p).id,'orgId',(p).org_id,'customerId',(p).customer_id,'taskId',(p).task_id,'taskVersion',(p).task_version,
 'contactId',(p).contact_id,'contactRevision',(p).contact_revision,'consentId',(p).consent_id,'expiresAtMs',floor(extract(epoch from (p).expires_at)*1000),
 'revision',(p).revision,'attempt',(p).attempt,'attemptId',(p).attempt_id);
$$;
create or replace function ambassadors_sms_private.event(p_org text,p_customer text,p_kind text,p_notification uuid,p_task uuid,p_state text,p_reference uuid default null) returns void
language plpgsql security invoker set search_path='' as $$
declare trace jsonb;
begin
 select jsonb_build_object('attemptId',attempt_id,'revision',revision,'resultKind',result_kind,'resultCode',result_code) into trace
  from ambassadors_sms_private.outbox where id=p_notification and org_id=p_org and customer_id=p_customer;
 perform public.ambassadors_emit_event(p_org,null,p_kind,case when p_kind='sms_contact_attested' then 'manager'
   when p_kind in ('sms_consent_granted','sms_consent_revoked','sms_enqueued','sms_opted_out') then 'customer' else 'brand_agent' end,'ok','sms_notification',null,null,
  'A bounded SMS delivery state was recorded.',jsonb_build_object('customerId',p_customer,'notificationId',p_notification,'taskId',p_task,'deliveryState',p_state,'referenceId',p_reference)||coalesce(trace,'{}'::jsonb));
end;$$;
create or replace function ambassadors_sms_private.live(p ambassadors_sms_private.outbox) returns boolean
language plpgsql security invoker set search_path='' as $$
declare c public.customers%rowtype;a public.customer_agents%rowtype;t public.agent_tasks%rowtype;
 s ambassadors_sms_private.contacts%rowtype;m ambassadors_sms_private.consents%rowtype; memory_id uuid;
begin
 -- Existing customer-agent transitions lock agent before task; keep that order.
 select * into c from public.customers where org_id=p.org_id and id=p.customer_id for share;
 if not found or not c.consented then return false;end if;
 select * into a from public.customer_agents where org_id=p.org_id and customer_id=p.customer_id for share;
 if not found or a.status<>'active' then return false;end if;
 select * into t from public.agent_tasks where id=p.task_id and org_id=p.org_id and customer_id=p.customer_id and customer_agent_id=a.id for share;
 if not found or t.version<>p.task_version or t.state not in ('queued','running','input_required') or t.brain_revision<>a.brain_revision then return false;end if;
 select id into memory_id from public.agent_memory_consents where org_id=p.org_id and customer_agent_id=a.id and customer_id=p.customer_id
  and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1 for share;
 if t.memory_consent_id is distinct from memory_id then return false;end if;
 select * into s from ambassadors_sms_private.contacts where id=p.contact_id and org_id=p.org_id and customer_id=p.customer_id for share;
 if not found or s.opted_out or s.phone_e164 is null or s.revision<>p.contact_revision or s.verified_until<=clock_timestamp() then return false;end if;
 select * into m from ambassadors_sms_private.consents where id=p.consent_id and contact_id=s.id and org_id=p.org_id and customer_id=p.customer_id for share;
 return found and m.revoked_at is null and m.expires_at>clock_timestamp() and p.expires_at<=m.expires_at
  and p.expires_at<=s.verified_until and p.expires_at>clock_timestamp()+interval '6 seconds';
end;$$;
create or replace function ambassadors_sms_private.cancel_unsent(p_org text,p_customer text,p_consent uuid) returns integer
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;n integer:=0;
begin
 for r in update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null
  where org_id=p_org and customer_id=p_customer and (p_consent is null or consent_id=p_consent)
   and state in ('ready','retry','claimed') returning * loop
  n:=n+1;perform ambassadors_sms_private.event(p_org,p_customer,'sms_suppressed',r.id,r.task_id,r.state);
 end loop;return n;
end;$$;
create or replace function ambassadors_sms_private.immutable_outbox() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if row(new.id,new.org_id,new.customer_id,new.task_id,new.task_version,new.contact_id,new.contact_revision,new.consent_id,new.idempotency_key,new.fingerprint,new.expires_at,new.created_at,new.retain_until)
  is distinct from row(old.id,old.org_id,old.customer_id,old.task_id,old.task_version,old.contact_id,old.contact_revision,old.consent_id,old.idempotency_key,old.fingerprint,old.expires_at,old.created_at,old.retain_until) then
  raise exception using message='UNAUTHORIZED',detail='Notification provenance is immutable.';end if;return new;
end;$$;
drop trigger if exists sms_immutable_outbox on ambassadors_sms_private.outbox;
create trigger sms_immutable_outbox before update on ambassadors_sms_private.outbox for each row execute function ambassadors_sms_private.immutable_outbox();

-- Manager records an externally verified demo contact attestation; this function does NOT verify a phone itself.
create or replace function public.ambassadors_sms_register_contact(p_org text,p_actor text,p_customer text,p_phone text,p_account text,p_service text,p_evidence uuid,p_verified_until timestamptz,p_key text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.contacts%rowtype;v jsonb;req jsonb;
begin
 if p_actor is distinct from 'manager_demo' then raise exception using message='UNAUTHORIZED',detail='A verified manager is required.';end if;
 perform ambassadors_sms_private.guard(p_org,p_customer);
 if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' or p_account is null or p_account !~ '^AC[0-9a-fA-F]{32}$'
  or p_service is null or p_service !~ '^MG[0-9a-fA-F]{32}$' or p_evidence is null or p_verified_until is null
  or length(coalesce(p_key,'')) not between 8 and 160 then
  raise exception using message='INVALID_INPUT',detail='A bounded verified contact attestation is required.';end if;
 -- Mutation helpers persist only a request digest and redacted response, never this phone value.
 req:=jsonb_build_object('customer',p_customer,'phone',p_phone,'account',p_account,'service',p_service,'evidence',p_evidence,'until',p_verified_until);
 v:=public.ambassadors_mutation_replay(p_org,'sms_register',p_key,req);if v is not null then return v;end if;
 if p_verified_until<=clock_timestamp() or p_verified_until>clock_timestamp()+interval '24 hours' then raise exception using message='INVALID_INPUT',detail='Contact verification is limited to 24 hours.';end if;
 if exists(select 1 from ambassadors_sms_private.contacts where org_id=p_org and customer_id=p_customer) then
  raise exception using message='CONFLICT',detail='The single demo contact is already registered; no implicit replacement or opt-in is allowed.';end if;
 insert into ambassadors_sms_private.contacts(org_id,customer_id,phone_e164,account_sid,service_sid,evidence_id,verified_until,verified_by)
 values(p_org,p_customer,p_phone,p_account,p_service,p_evidence,p_verified_until,p_actor) returning * into r;
 v:=jsonb_build_object('id',r.id,'customerId',r.customer_id,'verifiedUntil',r.verified_until);
 perform ambassadors_sms_private.event(p_org,p_customer,'sms_contact_attested',null,null,'verified',r.id);
 perform public.ambassadors_save_mutation(p_org,'sms_register',p_key,req,v);return v;
end;$$;
create or replace function public.ambassadors_sms_grant_consent(p_org text,p_actor text,p_contact uuid,p_seconds integer,p_key text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s ambassadors_sms_private.contacts%rowtype;m ambassadors_sms_private.consents%rowtype;v jsonb;req jsonb;until_at timestamptz;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then raise exception using message='CONSENT_REQUIRED',detail='Current profile consent is required.';end if;
 if p_seconds is null or p_seconds not between 60 and 3600 or length(coalesce(p_key,'')) not between 8 and 160 then raise exception using message='INVALID_INPUT',detail='A bounded consent confirmation is required.';end if;
 req:=jsonb_build_object('customer',p_actor,'contact',p_contact,'seconds',p_seconds);
 v:=public.ambassadors_mutation_replay(p_org,'sms_consent:'||p_actor,p_key,req);if v is not null then return v;end if;
 select * into s from ambassadors_sms_private.contacts where id=p_contact and org_id=p_org and customer_id=p_actor for update;
 if not found or s.opted_out or s.phone_e164 is null or s.verified_until<=clock_timestamp()+interval '60 seconds' then raise exception using message='CONSENT_REQUIRED',detail='The verified SMS contact is unavailable.';end if;
 until_at:=least(clock_timestamp()+make_interval(secs=>p_seconds),s.verified_until);
 update ambassadors_sms_private.consents set revoked_at=clock_timestamp() where contact_id=s.id and org_id=p_org and revoked_at is null;
 perform ambassadors_sms_private.cancel_unsent(p_org,p_actor,null);
 insert into ambassadors_sms_private.consents(org_id,customer_id,contact_id,expires_at) values(p_org,p_actor,s.id,until_at) returning * into m;
 v:=jsonb_build_object('id',m.id,'contactId',s.id,'purpose',m.purpose,'expiresAtMs',floor(extract(epoch from m.expires_at)*1000));
 perform ambassadors_sms_private.event(p_org,p_actor,'sms_consent_granted',null,null,'confirmed',m.id);
 perform public.ambassadors_save_mutation(p_org,'sms_consent:'||p_actor,p_key,req,v);return v;
end;$$;
create or replace function public.ambassadors_sms_revoke_consent(p_org text,p_actor text,p_consent uuid,p_key text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m ambassadors_sms_private.consents%rowtype;v jsonb;req jsonb;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if length(coalesce(p_key,'')) not between 8 and 160 then raise exception using message='INVALID_INPUT',detail='An idempotency key is required.';end if;
 req:=jsonb_build_object('customer',p_actor,'consent',p_consent);v:=public.ambassadors_mutation_replay(p_org,'sms_revoke:'||p_actor,p_key,req);if v is not null then return v;end if;
 select * into m from ambassadors_sms_private.consents where id=p_consent and org_id=p_org and customer_id=p_actor for update;
 if not found then raise exception using message='UNAUTHORIZED',detail='The SMS consent is unavailable.';end if;
 if m.revoked_at is null then
  update ambassadors_sms_private.consents set revoked_at=clock_timestamp() where id=m.id;
  perform ambassadors_sms_private.cancel_unsent(p_org,p_actor,m.id);
  perform ambassadors_sms_private.event(p_org,p_actor,'sms_consent_revoked',null,null,'revoked',m.id);
 end if;
 v:=jsonb_build_object('id',m.id,'revoked',true);perform public.ambassadors_save_mutation(p_org,'sms_revoke:'||p_actor,p_key,req,v);return v;
end;$$;
create or replace function public.ambassadors_sms_load_contact(p_org text,p_actor text,p_account text,p_service text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare s ambassadors_sms_private.contacts%rowtype;m ambassadors_sms_private.consents%rowtype;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then return null;end if;
 select * into s from ambassadors_sms_private.contacts where org_id=p_org and customer_id=p_actor for share;
 if not found or s.account_sid is distinct from p_account or s.service_sid is distinct from p_service or s.opted_out or s.phone_e164 is null or s.verified_until<=clock_timestamp() then return null;end if;
 select * into m from ambassadors_sms_private.consents where org_id=p_org and customer_id=p_actor and contact_id=s.id and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found then return null;end if;
 return jsonb_build_object('id',s.id,'orgId',s.org_id,'customerId',s.customer_id,'revision',s.revision,'phone',s.phone_e164,
 'verified',true,'consentId',m.id,'purpose',m.purpose,'expiresAtMs',floor(extract(epoch from least(m.expires_at,s.verified_until))*1000),'revoked',false,'optedOut',false);
end;$$;
create or replace function public.ambassadors_sms_enqueue(p_org text,p_actor text,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;old_row ambassadors_sms_private.outbox%rowtype;until_at timestamptz;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if jsonb_typeof(p_payload) is distinct from 'object' or (p_payload-array['taskId','taskVersion','contactId','contactRevision','consentId','expiresAtMs','idempotencyKey','fingerprint'])<>'{}'::jsonb
  or jsonb_typeof(p_payload->'taskVersion') is distinct from 'number' or jsonb_typeof(p_payload->'contactRevision') is distinct from 'number' or jsonb_typeof(p_payload->'expiresAtMs') is distinct from 'number'
  or coalesce(p_payload->>'taskId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  or coalesce(p_payload->>'contactId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  or coalesce(p_payload->>'consentId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  or coalesce(p_payload->>'taskVersion','') !~ '^(0|[1-9][0-9]{0,8})$' or coalesce(p_payload->>'contactRevision','') !~ '^[1-9][0-9]{0,14}$'
  or coalesce(p_payload->>'expiresAtMs','') !~ '^[1-9][0-9]{0,14}$' or coalesce(p_payload->>'fingerprint','') !~ '^[a-f0-9]{64}$'
  or length(coalesce(p_payload->>'idempotencyKey','')) not between 8 and 160 then raise exception using message='INVALID_INPUT',detail='A bounded notification intent is required.';end if;
 r.org_id:=p_org;r.customer_id:=p_actor;r.task_id:=(p_payload->>'taskId')::uuid;r.task_version:=(p_payload->>'taskVersion')::integer;
 r.contact_id:=(p_payload->>'contactId')::uuid;r.contact_revision:=(p_payload->>'contactRevision')::bigint;r.consent_id:=(p_payload->>'consentId')::uuid;
 r.fingerprint:=p_payload->>'fingerprint';r.idempotency_key:=p_payload->>'idempotencyKey';r.expires_at:=to_timestamp((p_payload->>'expiresAtMs')::bigint/1000.0);
 -- Compare canonical bindings as well as caller digest: a forged digest cannot rebind a replay.
 select * into old_row from ambassadors_sms_private.outbox where org_id=p_org and customer_id=p_actor and idempotency_key=r.idempotency_key for update;
 if found then
  if row(old_row.task_id,old_row.task_version,old_row.contact_id,old_row.contact_revision,old_row.consent_id,old_row.fingerprint)
   is distinct from row(r.task_id,r.task_version,r.contact_id,r.contact_revision,r.consent_id,r.fingerprint) then raise exception using message='CONFLICT',detail='Changed notification replay.';end if;
  return ambassadors_sms_private.receipt(old_row);
 end if;
 if r.expires_at>clock_timestamp()+interval '5 minutes' or not ambassadors_sms_private.live(r) then raise exception using message='CONSENT_REQUIRED',detail='Current task and SMS consent are required.';end if;
 if exists(select 1 from ambassadors_sms_private.outbox where consent_id=r.consent_id) then raise exception using message='CONFLICT',detail='This consent already has one notification intent.';end if;
 insert into ambassadors_sms_private.outbox(org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at)
 values(r.org_id,r.customer_id,r.task_id,r.task_version,r.contact_id,r.contact_revision,r.consent_id,r.idempotency_key,r.fingerprint,r.expires_at) returning * into r;
 perform ambassadors_sms_private.event(p_org,p_actor,'sms_enqueued',r.id,r.task_id,r.state);return ambassadors_sms_private.receipt(r);
end;$$;
create or replace function public.ambassadors_sms_get_receipt(p_org text,p_actor text,p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=p_actor;
 if not found then raise exception using message='NOT_FOUND',detail='The notification is unavailable.';end if;return ambassadors_sms_private.receipt(r);
end;$$;
create or replace function public.ambassadors_sms_claim(p_org text,p_actor text,p_id uuid,p_key text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;v jsonb;req jsonb;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if length(coalesce(p_key,'')) not between 8 and 160 then raise exception using message='INVALID_INPUT',detail='An idempotency key is required.';end if;
 req:=jsonb_build_object('notificationId',p_id,'customer',p_actor);v:=public.ambassadors_mutation_replay(p_org,'sms_claim:'||p_actor,p_key,req);if v is not null then return v;end if;
 select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=p_actor for update;
 if not found then raise exception using message='NOT_FOUND',detail='The notification is unavailable.';end if;
 if r.state not in ('ready','retry','claimed') or r.not_before>clock_timestamp() or (r.state='claimed' and r.claim_until>clock_timestamp()) then return null;end if;
 if r.attempt>=3 or not ambassadors_sms_private.live(r) then
  update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id returning * into r;
  perform ambassadors_sms_private.event(p_org,p_actor,'sms_suppressed',r.id,r.task_id,r.state);return null;
 end if;
 update ambassadors_sms_private.outbox set state='claimed',revision=revision+1,attempt=attempt+1,attempt_id=gen_random_uuid(),claim_until=clock_timestamp()+interval '30 seconds',result_digest=null,result_kind=null,result_code=null
 where id=r.id returning * into r;
 v:=ambassadors_sms_private.claim_dto(r);perform ambassadors_sms_private.event(p_org,p_actor,'sms_claimed',r.id,r.task_id,r.state);
 perform public.ambassadors_save_mutation(p_org,'sms_claim:'||p_actor,p_key,req,v);return v;
end;$$;
create or replace function public.ambassadors_sms_begin_send(p_org text,p_actor text,p_id uuid,p_revision bigint,p_attempt uuid) returns boolean
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=p_actor for update;
 if not found or p_revision is null or p_attempt is null or r.state<>'claimed' or r.revision is distinct from p_revision or r.attempt_id is distinct from p_attempt or r.claim_until<=clock_timestamp() then return false;end if;
 if not ambassadors_sms_private.live(r) then
  update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id;
  perform ambassadors_sms_private.event(p_org,p_actor,'sms_suppressed',r.id,r.task_id,'suppressed');return false;
 end if;
 update ambassadors_sms_private.outbox set state='sending',claim_until=null where id=r.id;
 perform ambassadors_sms_private.event(p_org,p_actor,'sms_sending',r.id,r.task_id,'sending');return true;
end;$$;
create or replace function public.ambassadors_sms_suppress(p_org text,p_actor text,p_id uuid,p_revision bigint,p_attempt uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=p_actor for update;
 if not found or p_revision is null or p_attempt is null or r.revision is distinct from p_revision or r.attempt_id is distinct from p_attempt or r.state<>'claimed' then raise exception using message='CONFLICT',detail='The notification claim changed.';end if;
 update ambassadors_sms_private.outbox set state='suppressed',revision=revision+1,claim_until=null where id=r.id returning * into r;
 perform ambassadors_sms_private.event(p_org,p_actor,'sms_suppressed',r.id,r.task_id,r.state);return ambassadors_sms_private.receipt(r);
end;$$;
create or replace function ambassadors_sms_private.reduce_status(p_current text,p_incoming text) returns text
language sql immutable security invoker set search_path='' as $$
 select case when p_current=p_incoming then 'ignore'
 when p_current in ('delivered','failed','undelivered','canceled') then
  case when p_incoming in ('delivered','failed','undelivered','canceled') then 'conflict' else 'ignore' end
 when p_current is null or p_incoming in ('delivered','failed','undelivered','canceled') then 'apply'
 when array_position(array['accepted','queued','sending','sent'],p_incoming)>array_position(array['accepted','queued','sending','sent'],p_current) then 'apply' else 'ignore' end;
$$;
create or replace function ambassadors_sms_private.record_status(p ambassadors_sms_private.outbox,p_sid text,p_status text)
returns ambassadors_sms_private.outbox language plpgsql security invoker set search_path='' as $$
declare decision text;
begin
 decision:=ambassadors_sms_private.reduce_status(p.provider_status,p_status);
 -- A signed status contradicts a definitive HTTP rejection in either arrival order.
 if p.result_kind in ('retry_safe','rejected') or (p.provider_sid is not null and p.provider_sid<>p_sid) then decision:='conflict';end if;
 if decision='conflict' then
  update ambassadors_sms_private.outbox set state='delivery_conflict' where id=p.id returning * into p;
 elsif decision='apply' then
  update ambassadors_sms_private.outbox set provider_sid=p_sid,provider_status=p_status,
   state=case when state='delivery_conflict' then state when p_status='delivered' then 'delivered'
    when p_status in ('failed','undelivered','canceled') then 'failed' else 'accepted' end
  where id=p.id returning * into p;
 end if;
 return p;
end;$$;
create or replace function public.ambassadors_sms_settle(p_org text,p_actor text,p_id uuid,p_revision bigint,p_attempt uuid,p_result jsonb,p_requested_at timestamptz default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;d text;kind text;due_at timestamptz;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 if jsonb_typeof(p_result) is distinct from 'object' then raise exception using message='INVALID_INPUT',detail='A bounded provider result is required.';end if;
 kind:=p_result->>'kind';
 if kind is null or kind not in ('accepted','retry_safe','rejected','unknown')
  or (kind='accepted' and ((p_result-array['kind','sid','status'])<>'{}'::jsonb or coalesce(p_result->>'sid','') !~ '^SM[0-9a-fA-F]{32}$'
   or coalesce(p_result->>'status','') not in ('accepted','queued','sending','sent','delivered','failed','undelivered','canceled')))
  or (kind='retry_safe' and (p_result<>jsonb_build_object('kind','retry_safe','code','TWILIO_20429')))
  or (kind='unknown' and (p_result<>jsonb_build_object('kind','unknown','code','PROVIDER_RESULT_UNKNOWN')))
  or (kind='rejected' and ((p_result-array['kind','code','optedOut'])<>'{}'::jsonb or coalesce(p_result->>'code','') !~ '^TWILIO_[0-9]{1,8}$'
   or jsonb_typeof(p_result->'optedOut') is distinct from 'boolean' or p_result->'optedOut' is distinct from to_jsonb(p_result->>'code'='TWILIO_21610'))) then
  raise exception using message='INVALID_INPUT',detail='A bounded provider result is required.';end if;
 select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=p_actor for update;
 if not found or p_revision is null or p_attempt is null or r.revision is distinct from p_revision or r.attempt_id is distinct from p_attempt then
  raise exception using message='CONFLICT',detail='The notification attempt changed.';end if;
 d:=encode(sha256(convert_to(p_result::text,'UTF8')),'hex');
 if r.result_digest is not null then
  if r.result_digest<>d then raise exception using message='CONFLICT',detail='Changed settlement replay.';end if;
  return ambassadors_sms_private.receipt(r);
 end if;
 if r.state not in ('sending','unknown','accepted','delivered','failed','delivery_conflict') then raise exception using message='CONFLICT',detail='This attempt was not authorized for sending.';end if;
 -- A callback can precede the HTTP result. A response may not regress verified delivery.
 if kind='accepted' then r:=ambassadors_sms_private.record_status(r,p_result->>'sid',p_result->>'status');
 elsif r.provider_sid is null then
  if kind='retry_safe' then
   due_at:=greatest(clock_timestamp()+make_interval(secs=>power(2,r.attempt-1)::integer),coalesce(p_requested_at,clock_timestamp()));
   due_at:=least(due_at,clock_timestamp()+interval '30 seconds');
   if r.attempt<3 and p_requested_at is not null and due_at<r.expires_at-interval '6 seconds' then
    update ambassadors_sms_private.outbox set state='retry',not_before=due_at where id=r.id returning * into r;
   else update ambassadors_sms_private.outbox set state='failed' where id=r.id returning * into r;end if;
  elsif kind='unknown' then update ambassadors_sms_private.outbox set state='unknown' where id=r.id returning * into r;
  else update ambassadors_sms_private.outbox set state=case when p_result->>'code'='TWILIO_21610' then 'suppressed' else 'failed' end where id=r.id returning * into r;
  end if;
 end if;
 if kind in ('retry_safe','rejected') and r.provider_sid is not null then
  update ambassadors_sms_private.outbox set state='delivery_conflict' where id=r.id returning * into r;
 end if;
 update ambassadors_sms_private.outbox set result_digest=d,result_kind=kind,result_code=p_result->>'code' where id=r.id returning * into r;
 if kind='rejected' and p_result->>'code'='TWILIO_21610' then
  update ambassadors_sms_private.contacts set opted_out=true,revision=revision+case when opted_out then 0 else 1 end where id=r.contact_id;
  update ambassadors_sms_private.consents set revoked_at=coalesce(revoked_at,clock_timestamp()) where contact_id=r.contact_id and org_id=p_org;
  perform ambassadors_sms_private.cancel_unsent(p_org,p_actor,null);
 end if;
 perform ambassadors_sms_private.event(p_org,p_actor,'sms_attempt_settled',r.id,r.task_id,r.state);return ambassadors_sms_private.receipt(r);
end;$$;
-- Called only after official SDK signature/account verification by the backend adapter.
create or replace function public.ambassadors_sms_apply_status(p_org text,p_id uuid,p_attempt uuid,p_account text,p_service text,p_sid text,p_status text,p_error text default null)
returns void language plpgsql security invoker set search_path='' as $$
declare r ambassadors_sms_private.outbox%rowtype;s ambassadors_sms_private.contacts%rowtype;customer text;d text;inserted uuid;
begin
 if p_org is distinct from 'northline' or p_attempt is null or p_sid is null or p_sid !~ '^SM[0-9a-fA-F]{32}$'
  or p_status is null or p_status not in ('accepted','queued','sending','sent','delivered','failed','undelivered','canceled')
  or (p_error is not null and p_error !~ '^[0-9]{1,8}$') then raise exception using message='INVALID_INPUT',detail='A bounded SMS callback is required.';end if;
 select customer_id into customer from ambassadors_sms_private.outbox where org_id=p_org and id=p_id;
 if not found then raise exception using message='UNAUTHORIZED',detail='The callback attempt is unavailable.';end if;
 perform ambassadors_sms_private.guard(p_org,customer);
 select * into r from ambassadors_sms_private.outbox where id=p_id and org_id=p_org and customer_id=customer for update;
 select * into s from ambassadors_sms_private.contacts where id=r.contact_id and org_id=p_org and customer_id=customer;
 if p_account is distinct from s.account_sid or p_service is distinct from s.service_sid or r.attempt_id is distinct from p_attempt or r.state not in ('sending','unknown','accepted','delivered','failed','delivery_conflict','retry','suppressed')
  or (r.state in ('retry','suppressed') and coalesce(r.result_kind,'') not in ('retry_safe','rejected')) then
  raise exception using message='UNAUTHORIZED',detail='The callback attempt is unavailable.';end if;
 if r.retain_until<=clock_timestamp() then return;end if;
 d:=encode(sha256(convert_to(jsonb_build_object('kind','status','id',p_id,'attempt',p_attempt,'account',p_account,'sid',p_sid,'status',p_status,'error',p_error)::text,'UTF8')),'hex');
 insert into ambassadors_sms_private.callbacks(org_id,contact_id,notification_id,attempt_id,account_sid,service_sid,message_sid,kind,fingerprint,status,error_code,expires_at)
 values(p_org,s.id,r.id,p_attempt,p_account,s.service_sid,p_sid,'status',d,p_status,p_error,r.retain_until) on conflict(org_id,fingerprint) do nothing returning id into inserted;
 if inserted is null then return;end if;
 r:=ambassadors_sms_private.record_status(r,p_sid,p_status);
 if p_error='21610' then
  update ambassadors_sms_private.contacts set opted_out=true,revision=revision+case when opted_out then 0 else 1 end where id=s.id;
  update ambassadors_sms_private.consents set revoked_at=coalesce(revoked_at,clock_timestamp()) where org_id=p_org and contact_id=s.id;
  perform ambassadors_sms_private.cancel_unsent(p_org,customer,null);
 end if;
 perform ambassadors_sms_private.event(p_org,customer,'sms_status_recorded',r.id,r.task_id,r.state);
end;$$;
create or replace function public.ambassadors_sms_opt_out(p_org text,p_account text,p_service text,p_phone text,p_inbound_sid text)
returns void language plpgsql security invoker set search_path='' as $$
declare s ambassadors_sms_private.contacts%rowtype;customer text;d text;inserted uuid;
begin
 if p_org is distinct from 'northline' or p_inbound_sid is null or p_inbound_sid !~ '^SM[0-9a-fA-F]{32}$' then raise exception using message='INVALID_INPUT',detail='A verified opt-out callback is required.';end if;
 select customer_id into customer from ambassadors_sms_private.contacts where org_id=p_org and account_sid=p_account and service_sid=p_service and phone_e164=p_phone;
 if not found then return;end if;
 perform ambassadors_sms_private.guard(p_org,customer);
 select * into s from ambassadors_sms_private.contacts where org_id=p_org and customer_id=customer and account_sid=p_account and service_sid=p_service and phone_e164=p_phone for update;
 if not found then return;end if;
 d:=encode(sha256(convert_to(jsonb_build_object('kind','stop','account',p_account,'service',p_service,'sid',p_inbound_sid)::text,'UTF8')),'hex');
 insert into ambassadors_sms_private.callbacks(org_id,contact_id,account_sid,service_sid,message_sid,kind,fingerprint)
 values(p_org,s.id,p_account,p_service,p_inbound_sid,'stop',d) on conflict(org_id,fingerprint) do nothing returning id into inserted;
 if inserted is null then return;end if;
 update ambassadors_sms_private.contacts set opted_out=true,revision=revision+case when opted_out then 0 else 1 end where id=s.id;
 update ambassadors_sms_private.consents set revoked_at=coalesce(revoked_at,clock_timestamp()) where org_id=p_org and contact_id=s.id;
 perform ambassadors_sms_private.cancel_unsent(p_org,customer,null);
 perform ambassadors_sms_private.event(p_org,customer,'sms_opted_out',null,null,'suppressed',s.id);
end;$$;
-- Manual, separately approved maintenance only. No scheduler or activation is installed.
create or replace function public.ambassadors_sms_scrub_expired(p_org text,p_actor text,p_key text,p_limit integer default 50) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r record;n integer:=0;k integer:=0;j integer:=0;v jsonb;req jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' or p_limit is null or p_limit not between 1 and 100 or length(coalesce(p_key,'')) not between 8 and 160 then
  raise exception using message='UNAUTHORIZED',detail='A bounded backend retention operation is required.';end if;
 -- Lock the complete fixed demo customer set before choosing any bounded batch.
 -- UUID ordering, p_limit and expiry changes cannot invert lock acquisition.
 for r in select customer_id from pg_catalog.unnest(array['maya','jordan','priya']) as customers(customer_id) order by customer_id collate "C" loop
  perform ambassadors_sms_private.guard(p_org,r.customer_id);
 end loop;
 req:=jsonb_build_object('limit',p_limit);v:=public.ambassadors_mutation_replay(p_org,'sms_retention',p_key,req);if v is not null then return v;end if;
 for r in select id,customer_id from ambassadors_sms_private.contacts where org_id=p_org and phone_e164 is not null and verified_until<=clock_timestamp() order by id limit p_limit loop
  update ambassadors_sms_private.contacts set phone_e164=null,revision=revision+1 where id=r.id and phone_e164 is not null and verified_until<=clock_timestamp();
  if found then n:=n+1;end if;
  update ambassadors_sms_private.consents set revoked_at=coalesce(revoked_at,clock_timestamp()) where contact_id=r.id;
  perform ambassadors_sms_private.cancel_unsent(p_org,r.customer_id,null);
 end loop;
 delete from ambassadors_sms_private.callbacks where id in (select id from ambassadors_sms_private.callbacks where org_id=p_org and expires_at<=clock_timestamp() order by id limit p_limit);
 get diagnostics k=row_count;
 -- Provider IDs have a 30-day bound. Keep non-content tombstones and immutable idempotency keys.
 for r in select id,customer_id from ambassadors_sms_private.outbox where org_id=p_org and provider_sid is not null and retain_until<=clock_timestamp() order by id limit p_limit loop
  update ambassadors_sms_private.outbox set provider_sid=null where id=r.id and retain_until<=clock_timestamp();
  if found then j:=j+1;end if;
 end loop;
 v:=jsonb_build_object('contactsScrubbed',n,'callbacksPurged',k,'providerIdsScrubbed',j);
 perform public.ambassadors_save_mutation(p_org,'sms_retention',p_key,req,v);return v;
end;$$;

-- PostgreSQL grants EXECUTE to PUBLIC by default. Revoke it explicitly for EVERY new helper/RPC.
do $$ declare r record;begin
 for r in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%') loop
  execute format('revoke all on function %s from public,anon,authenticated',r.signature);
  execute format('grant execute on function %s to service_role',r.signature);
 end loop;
end;$$;
