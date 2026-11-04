-- Customer-owned SMS status read. This returns only a masked contact and the
-- existing redacted receipt; it does not contact Twilio or expose private rows.
-- A configured server must fence consent grants to the account/service that
-- attested the reviewed contact. The legacy two-argument read remains the
-- provider-free path used while configuration is disabled or incomplete.
create or replace function ambassadors_sms_private.preferences(p_org text,p_actor text,p_account text,p_service text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s ambassadors_sms_private.contacts%rowtype; m ambassadors_sms_private.consents%rowtype;
  profile_consented boolean:=false; contact_visible boolean:=false; has_consent boolean:=false;
  scope_matches boolean:=p_account is null and p_service is null;
  v_contact jsonb:=null; v_consent jsonb:=null; v_receipt jsonb:=null;
begin
 perform ambassadors_sms_private.guard(p_org,p_actor);
 select coalesce(consented,false) into profile_consented from public.customers where org_id=p_org and id=p_actor;
 select * into s from ambassadors_sms_private.contacts where org_id=p_org and customer_id=p_actor for share;
 contact_visible:=found and s.phone_e164 is not null;
 if p_account is not null or p_service is not null then
  scope_matches:=p_account is not null and p_service is not null
    and s.account_sid is not distinct from p_account and s.service_sid is not distinct from p_service;
 end if;
 if contact_visible then
  v_contact:=jsonb_build_object('id',s.id,'maskedPhone','••••'||right(s.phone_e164,4),
    'verifiedUntil',s.verified_until,'optedOut',s.opted_out);
  select * into m from ambassadors_sms_private.consents where org_id=p_org and customer_id=p_actor and contact_id=s.id
    order by granted_at desc,id desc limit 1;
  has_consent:=found;
  if has_consent then
   v_consent:=jsonb_build_object('id',m.id,'contactId',m.contact_id,'expiresAt',m.expires_at,
     'revoked',m.revoked_at is not null,'used',exists(select 1 from ambassadors_sms_private.outbox o where o.consent_id=m.id));
  end if;
 end if;
 select jsonb_build_object('id',o.id,'taskId',o.task_id,'channel','sms','state',o.state) into v_receipt
   from ambassadors_sms_private.outbox o where o.org_id=p_org and o.customer_id=p_actor
   order by o.created_at desc,o.id desc limit 1;
 return jsonb_build_object('asOf',clock_timestamp(),
   'canGrant',profile_consented and contact_visible and scope_matches and not s.opted_out
     and s.verified_until>clock_timestamp()+interval '60 seconds',
   'contact',v_contact,'consent',v_consent,'latestReceipt',v_receipt);
end;$$;

create or replace function public.ambassadors_sms_preferences(p_org text,p_actor text)
returns jsonb language sql security invoker set search_path='' as $$
 select ambassadors_sms_private.preferences(p_org,p_actor,null,null);
$$;

create or replace function public.ambassadors_sms_preferences_scoped(p_org text,p_actor text,p_account text,p_service text)
returns jsonb language sql security invoker set search_path='' as $$
 select ambassadors_sms_private.preferences(p_org,p_actor,p_account,p_service);
$$;

do $$ declare r record;begin
 for r in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('ambassadors_sms_preferences','ambassadors_sms_preferences_scoped') loop
  execute format('revoke all on function %s from public,anon,authenticated',r.signature);
  execute format('grant execute on function %s to service_role',r.signature);
 end loop;
end;$$;

revoke all on function ambassadors_sms_private.preferences(text,text,text,text) from public,anon,authenticated;
grant execute on function ambassadors_sms_private.preferences(text,text,text,text) to service_role;

notify pgrst, 'reload schema';
