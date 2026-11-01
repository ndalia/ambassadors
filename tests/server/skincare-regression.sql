-- Rollback-only guard checks against the dedicated fictional scenario.
begin;
do $$ begin
 if current_database()<>'ambassadors_skincare_demo' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
   or inet_server_port() is distinct from 54329 then raise exception 'Wrong skincare test target';end if;
end $$;
set local role service_role;
do $$
declare approval jsonb;attempt jsonb;case_id uuid;stock_before integer;receipts_before integer;runs_before integer;
 key_prefix text:='skincare-guard-'||gen_random_uuid()::text;
begin
 if ambassadors_skincare.valid_preferences('null'::jsonb) or ambassadors_skincare.valid_preferences('{}'::jsonb)
   or ambassadors_skincare.valid_product('null'::jsonb) or ambassadors_skincare.valid_product('{}'::jsonb) then
  raise exception 'Malformed beauty values were accepted';
 end if;
 if ambassadors_skincare.valid_preferences('{"routineInterests":[],"productPreferences":[],"vipEarlyAccess":true}'::jsonb)
   or ambassadors_skincare.valid_product('{"routineStep":"lip","benefits":[],"features":[],"launch":{}}'::jsonb) then
  raise exception 'Integration authority widened';
 end if;
 if has_function_privilege('anon','public.ambassadors_skincare_state(text,text)','EXECUTE')
   or has_schema_privilege('authenticated','ambassadors_skincare','USAGE') then raise exception 'Scenario permissions are public';end if;
 update public.products set beauty=jsonb_set(jsonb_set(beauty,'{launch,earlyAccessAt}',to_jsonb(clock_timestamp()-interval '1 hour')),
  '{launch,publicReleaseAt}',to_jsonb(clock_timestamp()+interval '1 day')) where id='dew-lip-drop';
 update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','true'::jsonb) where id='maya';
 approval:=public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId','dew-lip-drop','maxPriceCents',2400,'idempotencyKey',key_prefix||'-consent'));
 update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','false'::jsonb) where id='maya';
 select qty into stock_before from public.inventory where product_id='dew-lip-drop' and location_id='SF-STORE';
 select count(*) into receipts_before from public.action_receipts;
 select count(*) into runs_before from public.agent_runs;
 begin
  perform public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId','dew-lip-drop','qty',1,'authorizationToken',approval->>'authorizationToken','idempotencyKey',key_prefix||'-order'),false);
  raise exception 'Withdrawn entitlement permitted a fresh order';
 exception when others then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 if (select qty from public.inventory where product_id='dew-lip-drop' and location_id='SF-STORE')<>stock_before
   or (select count(*) from public.action_receipts)<>receipts_before or (select count(*) from public.agent_runs)<>runs_before then
  raise exception 'Rejected order left commerce effects';end if;
 -- Human completion must recheck the entitlement after the original attempt.
 update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','true'::jsonb) where id='maya';
 update public.playbooks set enabled=false where org_id='northline';
 approval:=public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId','dew-lip-drop','maxPriceCents',2400,'idempotencyKey',key_prefix||'-human-consent'));
 attempt:=public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId','dew-lip-drop','qty',1,'authorizationToken',approval->>'authorizationToken','idempotencyKey',key_prefix||'-human-order'),false);
 if attempt->'run'->>'state'<>'needs_human' then raise exception 'Expected a pending fulfillment case';end if;
 case_id:=(attempt->'humanCase'->>'id')::uuid;
 update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','false'::jsonb) where id='maya';
 begin
  perform public.ambassadors_resolve('northline','operator_demo',case_id,jsonb_build_object('operatorId','operator_demo','storeId','SF-STORE','resolution','Existing policy supports reserve fulfillment under the limit.','evidence','Current reserve stock and customer purchase permission were checked.','idempotencyKey',key_prefix||'-resolve'));
  raise exception 'Human completion bypassed withdrawn entitlement';
 exception when others then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 if (select state from public.human_cases where id=case_id)<>'pending'
   or (select qty from public.inventory where product_id='dew-lip-drop' and location_id='SF-STORE')<>stock_before
   or (select count(*) from public.action_receipts)<>receipts_before then raise exception 'Rejected human completion left effects';end if;
 -- Public release permits a non-VIP, while a not-yet-open window blocks a VIP.
 update public.products set beauty=jsonb_set(jsonb_set(beauty,'{launch,earlyAccessAt}',to_jsonb(clock_timestamp()-interval '2 hours')),
  '{launch,publicReleaseAt}',to_jsonb(clock_timestamp()-interval '1 hour')) where id='dew-lip-drop';
 approval:=public.ambassadors_consent('northline','priya',jsonb_build_object('customerId','priya','productId','dew-lip-drop','maxPriceCents',2400,'idempotencyKey',key_prefix||'-public'));
 if approval->>'authorizationToken' is null then raise exception 'Public release did not permit non-VIP consent';end if;
 update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','true'::jsonb) where id='maya';
 update public.products set beauty=jsonb_set(jsonb_set(beauty,'{launch,earlyAccessAt}',to_jsonb(clock_timestamp()+interval '1 hour')),
  '{launch,publicReleaseAt}',to_jsonb(clock_timestamp()+interval '2 hours')) where id='dew-lip-drop';
 begin
  perform public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId','dew-lip-drop','maxPriceCents',2400,'idempotencyKey',key_prefix||'-future'));
  raise exception 'Future window permitted VIP consent';
 exception when others then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 raise notice 'PASS: access rechecked at consent, fresh order, and human completion; release windows and ACLs enforced';
end $$;
rollback;
