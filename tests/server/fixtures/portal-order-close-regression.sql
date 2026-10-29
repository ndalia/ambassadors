-- Rollback-only regression. Installer and harness guard the exact disposable target.
begin;
do $$
declare k text:='close-fixture-'||gen_random_uuid();r jsonb;again jsonb;before_events bigint;detail text;v_user uuid:=gen_random_uuid();v_grant uuid:=gen_random_uuid();payload jsonb;mode integer;v_consent uuid;metrics jsonb;begin
 metrics:=public.ambassadors_dashboard_metrics('northline');
 select count(*) into before_events from public.agent_events where event_type='checkout_request_closed';
 r:=public.ambassadors_local_portal_order_close('northline','maya','denim-wide-01',k);
 again:=public.ambassadors_local_portal_order_close('northline','maya','denim-wide-01',k);
 if r->'closure'='null'::jsonb or r->'closure'<>again->'closure' or r->'current'<>'null'::jsonb or r->'recordedState'<>'null'::jsonb then raise exception 'Closure replay invalid';end if;
 if (select count(*) from public.agent_events where event_type='checkout_request_closed')<>before_events+1 then raise exception 'Duplicate closure event';end if;
 if public.ambassadors_dashboard_metrics('northline')<>metrics then raise exception 'Closure inflated dashboard metrics';end if;
 if exists(select 1 from public.agent_events where event_type='checkout_request_closed' and redacted_data->>'closureId'=r#>>'{closure,id}' and (redacted_data ? 'orderKey' or redacted_data ? 'authorizationToken' or redacted_data ? 'productId')) then raise exception 'Unsafe closure event';end if;
 begin perform public.ambassadors_local_portal_order_close('northline','maya','tee-essential-01',k);raise exception 'Changed product accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId','denim-wide-01','qty',1,'authorizationToken',repeat('a',64),'idempotencyKey',k),false);raise exception 'Closed checkout accepted';exception when raise_exception then get stacked diagnostics detail=PG_EXCEPTION_DETAIL;if sqlerrm<>'CONFLICT' or detail<>'REQUEST_ABANDONED' then raise;end if;end;
 r:=public.ambassadors_local_portal_order_close('northline','maya','private-product-canary','private-order-key-canary');
 if exists(select 1 from public.agent_events where event_type='checkout_request_closed' and (redacted_data::text like '%private-product-canary%' or redacted_data::text like '%private-order-key-canary%')) then raise exception 'Caller data leaked';end if;
 if exists(select 1 from public.auth_bindings where org_id='northline' and actor_id='maya') then
  select auth_user_id into v_user from public.auth_bindings where org_id='northline' and actor_id='maya';
 else
  insert into auth.users(id) values(v_user);
  insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values(v_user,'northline','maya','customer','maya');
 end if;
 insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,allow_purchases,expires_at) values(v_grant,'northline','maya',v_user,encode(public.digest(gen_random_uuid()::text,'sha256'),'hex'),true,clock_timestamp()+interval '1 hour');
 insert into public.demo_consents(org_id,customer_id,product_id,token_hash,max_price_cents,expires_at,recovery_offer_id,recovery_offer_version)
 values('northline','maya','denim-wide-01',encode(public.digest(repeat('a',64),'sha256'),'hex'),15000,clock_timestamp()+interval '15 minutes',gen_random_uuid(),1) returning id into v_consent;
 payload:=jsonb_build_object('customerId','maya','productId','denim-wide-01','qty',1,'authorizationToken',repeat('a',64),'idempotencyKey',k);
 for mode in 1..4 loop
  begin
   if mode=1 then perform public.ambassadors_order('northline','maya',payload,true);
   elsif mode=2 then perform public.ambassadors_agent_order('northline','maya','personal_agent_demo',payload,false);
   elsif mode=3 then perform public.ambassadors_delegated_agent_order('northline','maya',v_grant,payload,false);
   else perform public.ambassadors_order('northline','maya',payload||jsonb_build_object('productId','tee-black-01'),false);end if;
   raise exception 'Adapter bypassed closure';
  exception when raise_exception then get stacked diagnostics detail=PG_EXCEPTION_DETAIL;if sqlerrm<>'CONFLICT' or detail<>'REQUEST_ABANDONED' then raise;end if;end;
 end loop;
 if exists(select 1 from public.demo_consents where id=v_consent and used_run_id is not null) then raise exception 'Closure consumed consent';end if;
 if has_function_privilege('anon','public.ambassadors_local_portal_order_close(text,text,text,text)','EXECUTE') or has_table_privilege('authenticated','ambassadors_local_portal_orders.closures','INSERT') then raise exception 'Public closure access';end if;
end $$;
rollback;
