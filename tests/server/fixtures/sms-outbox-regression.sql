-- PREPARED, NOT RUN. Schema must already be separately approved/applied.
-- No CREATE/ALTER/GRANT/RESET/DROP/TRUNCATE or COMMIT is permitted in this fixture.
\set ON_ERROR_STOP on
begin read only;
do $$begin
 if current_database()<>'ambassadors_sms_outbox_test' or host(inet_server_addr())<>'127.0.0.1' or inet_server_port()<>54329 or session_user<>'neha' then raise exception 'EXACT_SMS_TARGET_REQUIRED';end if;
 if exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()) then raise exception 'OTHER_SMS_TARGET_SESSIONS';end if;
 if to_regclass('ambassadors_sms_private.outbox') is null then raise exception 'CANDIDATE_NOT_APPLIED';end if;
 if exists(select 1 from public.agent_events) or exists(select 1 from public.customer_agents) or exists(select 1 from public.agent_tasks)
  or exists(select 1 from ambassadors_sms_private.contacts) or exists(select 1 from ambassadors_sms_private.consents)
  or exists(select 1 from ambassadors_sms_private.outbox) or exists(select 1 from ambassadors_sms_private.callbacks)
  or exists(select 1 from public.mutation_receipts) or exists(select 1 from public.orders) or exists(select 1 from public.action_receipts)
  or exists(select 1 from auth.users) or exists(select 1 from auth.sessions) then raise exception 'FRESH_EMPTY_FIXTURE_BASELINE_REQUIRED_NO_RESET';end if;
 if (select count(*) from public.customers where consented and org_id='northline')<>3 or (select count(*) from public.products)<>30 or (select count(*) from public.inventory)<>60 then raise exception 'EXPECTED_INSERT_ONLY_SEED_REQUIRED';end if;
end$$;
select md5(coalesce((select string_agg(row_to_json(e)::text,',' order by id) from public.agent_events e),'')) as audit_hash,
 md5((select string_agg(row_to_json(c)::text,',' order by id) from public.customers c)) as customer_hash,
 md5((select string_agg(id||':'||qty,',' order by id) from public.inventory)) as stock_hash \gset
rollback;
begin;
set local statement_timeout='25s';set local lock_timeout='3s';set local role service_role;
do $$
declare contact jsonb;consent jsonb;task jsonb;intent jsonb;receipt jsonb;again jsonb;work jsonb;row_state text;events_before bigint;
 account text:='ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';service text:='MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';sid text:='SMcccccccccccccccccccccccccccccccc';
 phone text:='+12025550123';contact_id uuid;task_id uuid;notification uuid;consent_id uuid;assertions integer:=0;scenario integer;failure jsonb;scenario_sid text;
begin
 -- Fixed fictional numbers and attestation IDs; no Auth account, credential or provider is created.
 contact:=public.ambassadors_sms_register_contact('northline','manager_demo','maya',phone,account,service,'60000000-0000-4000-8000-000000000001',clock_timestamp()+interval '2 hours','sms-fixture-register');contact_id:=(contact->>'id')::uuid;
 if contact ? 'phone' then raise exception 'PHONE_IN_REGISTRATION_RECEIPT';end if;assertions:=assertions+1;
 begin perform public.ambassadors_sms_register_contact('northline','maya','jordan',phone,account,service,'60000000-0000-4000-8000-000000000002',clock_timestamp()+interval '2 hours','sms-fixture-unauthorized');raise exception 'EXPECTED_UNAUTHORIZED';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;assertions:=assertions+1;
 begin perform public.ambassadors_sms_load_contact('other','maya','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');raise exception 'EXPECTED_TENANT_DENIAL';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;assertions:=assertions+1;
 consent:=public.ambassadors_sms_grant_consent('northline','maya',contact_id,600,'sms-fixture-consent');consent_id:=(consent->>'id')::uuid;
 if public.ambassadors_sms_load_contact('northline','jordan','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') is not null then raise exception 'CROSS_CUSTOMER_CONTACT';end if;assertions:=assertions+1;
 perform public.ambassadors_bootstrap_customer_agent('northline','maya','sms-fixture-bootstrap');
 task:=public.ambassadors_create_agent_task('northline','maya','{"kind":"prepare_recommendations","idempotencyKey":"sms-fixture-task"}');task_id:=(task->>'id')::uuid;
 intent:=jsonb_build_object('taskId',task_id,'taskVersion',0,'contactId',contact_id,'contactRevision',1,'consentId',consent_id,'expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '3 minutes')*1000),'idempotencyKey','sms-fixture-enqueue','fingerprint',repeat('a',64));
 receipt:=public.ambassadors_sms_enqueue('northline','maya',intent);notification:=(receipt->>'id')::uuid;
 again:=public.ambassadors_sms_enqueue('northline','maya',intent);if again<>receipt then raise exception 'ENQUEUE_REPLAY_CHANGED';end if;assertions:=assertions+1;
 begin perform public.ambassadors_sms_enqueue('northline','maya',intent||'{"taskVersion":1}');raise exception 'EXPECTED_CHANGED_REPLAY';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;assertions:=assertions+1;
 begin perform public.ambassadors_sms_enqueue('northline','maya',intent||'{"idempotencyKey":"different-key-same-consent"}');raise exception 'EXPECTED_SINGLE_INTENT';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;assertions:=assertions+1;
 begin perform public.ambassadors_sms_get_receipt('northline','jordan',notification);raise exception 'EXPECTED_FOREIGN_RECEIPT_DENIAL';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;assertions:=assertions+1;
 work:=public.ambassadors_sms_claim('northline','maya',notification,'sms-fixture-claim');
 if work is null or public.ambassadors_sms_claim('northline','maya',notification,'sms-fixture-claim')<>work then raise exception 'CLAIM_REPLAY_CHANGED';end if;assertions:=assertions+1;
 if public.ambassadors_sms_claim('northline','maya',notification,'sms-fixture-second-claim') is not null then raise exception 'TWO_CLAIM_WINNERS';end if;assertions:=assertions+1;
 if public.ambassadors_sms_begin_send('northline','maya',notification,(work->>'revision')::bigint+1,(work->>'attemptId')::uuid) then raise exception 'STALE_REVISION_SENT';end if;assertions:=assertions+1;
 if public.ambassadors_sms_begin_send('northline','maya',notification,(work->>'revision')::bigint,'60000000-0000-4000-8000-000000000099') then raise exception 'FORGED_ATTEMPT_SENT';end if;assertions:=assertions+1;
 if not public.ambassadors_sms_begin_send('northline','maya',notification,(work->>'revision')::bigint,(work->>'attemptId')::uuid) then raise exception 'VALID_SEND_NOT_AUTHORIZED';end if;assertions:=assertions+1;
 -- Simulate a lost HTTP result through the real settlement transition, not a fake provider grant.
 receipt:=public.ambassadors_sms_settle('northline','maya',notification,(work->>'revision')::bigint,(work->>'attemptId')::uuid,'{"kind":"unknown","code":"PROVIDER_RESULT_UNKNOWN"}',null);
 if receipt->>'state'<>'unknown' or public.ambassadors_sms_claim('northline','maya',notification,'sms-fixture-no-blind-resend') is not null then raise exception 'AMBIGUOUS_SEND_RECLAIMED';end if;assertions:=assertions+1;
 -- This is a SQL boundary fixture, not an official SDK signature-validation test.
 perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,sid,'sent',null);
 perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,sid,'delivered',null);
 select count(*) into events_before from public.agent_events;
 perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,sid,'delivered',null);
 if (select count(*) from public.agent_events)<>events_before then raise exception 'DUPLICATE_CALLBACK_EVENT';end if;assertions:=assertions+1;
 perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,sid,'queued',null);
 if public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'delivered' then raise exception 'CALLBACK_REGRESSION';end if;assertions:=assertions+1;
 if (select state from public.agent_tasks where id=task_id)<>'queued' or (select version from public.agent_tasks where id=task_id)<>0 then raise exception 'DELIVERY_CHANGED_BUSINESS_TASK';end if;assertions:=assertions+1;
 perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,sid,'failed','30003');
 if public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'delivery_conflict' then raise exception 'TERMINAL_CONFLICT_LOST';end if;assertions:=assertions+1;
 begin perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,'ACdddddddddddddddddddddddddddddddd',service,sid,'delivered',null);raise exception 'EXPECTED_FOREIGN_ACCOUNT_DENIAL';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;assertions:=assertions+1;
 -- Both arrival orders for definitive retry-safe/permanent HTTP rejection versus signed delivery.
 for scenario in 1..4 loop
  failure:=case when scenario<=2 then '{"kind":"retry_safe","code":"TWILIO_20429"}'::jsonb else '{"kind":"rejected","code":"TWILIO_30003","optedOut":false}'::jsonb end;
  scenario_sid:='SM'||lpad(scenario::text,32,'0');
  consent:=public.ambassadors_sms_grant_consent('northline','maya',contact_id,600,'sms-conflict-consent-'||scenario);
  intent:=intent||jsonb_build_object('consentId',consent->>'id','idempotencyKey','sms-conflict-enqueue-'||scenario);
  receipt:=public.ambassadors_sms_enqueue('northline','maya',intent);notification:=(receipt->>'id')::uuid;
  work:=public.ambassadors_sms_claim('northline','maya',notification,'sms-conflict-claim-'||scenario);
  if not public.ambassadors_sms_begin_send('northline','maya',notification,(work->>'revision')::bigint,(work->>'attemptId')::uuid) then raise exception 'CONFLICT_FIXTURE_BEGIN_FAILED';end if;
  if scenario%2=0 then perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,scenario_sid,'delivered',null);end if;
  receipt:=public.ambassadors_sms_settle('northline','maya',notification,(work->>'revision')::bigint,(work->>'attemptId')::uuid,failure,clock_timestamp());
  if scenario%2=1 then perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,scenario_sid,'delivered',null);end if;
  if public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'delivery_conflict' then raise exception 'HTTP_CALLBACK_REJECTION_ORDER_CONFLICT_LOST';end if;assertions:=assertions+1;
  select count(*) into events_before from public.agent_events;
  perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,scenario_sid,'delivered',null);
  if (select count(*) from public.agent_events)<>events_before then raise exception 'REJECTION_CONFLICT_CALLBACK_REPLAY_EVENT';end if;assertions:=assertions+1;
  perform public.ambassadors_sms_apply_status('northline',notification,(work->>'attemptId')::uuid,account,service,scenario_sid,'queued',null);
  if public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'delivery_conflict' then raise exception 'REJECTION_CONFLICT_REGRESSED';end if;assertions:=assertions+1;
  if public.ambassadors_sms_claim('northline','maya',notification,'sms-conflict-no-resend-'||scenario) is not null then raise exception 'REJECTION_CONFLICT_RECLAIMED';end if;assertions:=assertions+1;
  if public.ambassadors_sms_settle('northline','maya',notification,(work->>'revision')::bigint,(work->>'attemptId')::uuid,failure,clock_timestamp())->>'state'<>'delivery_conflict' then raise exception 'REJECTION_SETTLEMENT_REPLAY_REGRESSED';end if;assertions:=assertions+1;
 end loop;
 -- Fresh consent cancels only unsent intents, and cannot reuse the previous notification.
 consent:=public.ambassadors_sms_grant_consent('northline','maya',contact_id,600,'sms-fixture-consent-two');
 intent:=intent||jsonb_build_object('consentId',consent->>'id','idempotencyKey','sms-fixture-enqueue-two');
 receipt:=public.ambassadors_sms_enqueue('northline','maya',intent);notification:=(receipt->>'id')::uuid;
 perform public.ambassadors_sms_revoke_consent('northline','maya',(consent->>'id')::uuid,'sms-fixture-revoke');
 if public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'suppressed' then raise exception 'REVOKE_DID_NOT_CANCEL_UNSENT';end if;assertions:=assertions+1;
 consent:=public.ambassadors_sms_grant_consent('northline','maya',contact_id,600,'sms-fixture-consent-three');
 intent:=intent||jsonb_build_object('consentId',consent->>'id','idempotencyKey','sms-fixture-enqueue-three');
 receipt:=public.ambassadors_sms_enqueue('northline','maya',intent);notification:=(receipt->>'id')::uuid;
 perform public.ambassadors_sms_opt_out('northline',account,service,phone,'SMeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
 select count(*) into events_before from public.agent_events;
 perform public.ambassadors_sms_opt_out('northline',account,service,phone,'SMeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
 if (select count(*) from public.agent_events)<>events_before or public.ambassadors_sms_load_contact('northline','maya','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') is not null
  or public.ambassadors_sms_get_receipt('northline','maya',notification)->>'state'<>'suppressed' then raise exception 'STOP_DEDUP_OR_SUPPRESSION_FAILED';end if;assertions:=assertions+1;
 begin perform public.ambassadors_sms_grant_consent('northline','maya',contact_id,600,'sms-fixture-no-auto-optin');raise exception 'EXPECTED_OPT_OUT_DENIAL';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;assertions:=assertions+1;
 if exists(select 1 from public.agent_events where (event_type='sms_contact_attested' and actor_type<>'manager') or (event_type='sms_status_recorded' and actor_type<>'brand_agent')) then raise exception 'SMS_ACTOR_PROVENANCE_MISMATCH';end if;assertions:=assertions+1;
 if exists(select 1 from public.orders) or exists(select 1 from public.action_receipts) then raise exception 'SMS_CREATED_COMMERCE_EFFECT';end if;assertions:=assertions+1;
 if exists(select 1 from public.agent_events where coalesce(redacted_data::text,'') like '%'||phone||'%')
  or exists(select 1 from public.mutation_receipts where response_json::text like '%'||phone||'%') then raise exception 'PHONE_IN_AUDIT_OR_RECEIPTS';end if;assertions:=assertions+1;
 perform set_config('ambassadors.sms_fixture_assertions',assertions::text,true);
end$$;
-- A second customer exercises definitive retry, attempt fencing and task cancellation.
do $$declare c jsonb;m jsonb;t jsonb;i jsonb;r jsonb;w jsonb;w2 jsonb;n uuid;count_before integer;
begin
 c:=public.ambassadors_sms_register_contact('northline','manager_demo','jordan','+12025550124','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','60000000-0000-4000-8000-000000000003',clock_timestamp()+interval '2 hours','sms-jordan-register');
 m:=public.ambassadors_sms_grant_consent('northline','jordan',(c->>'id')::uuid,600,'sms-jordan-consent');
 perform public.ambassadors_bootstrap_customer_agent('northline','jordan','sms-jordan-bootstrap');
 t:=public.ambassadors_create_agent_task('northline','jordan','{"kind":"prepare_recommendations","idempotencyKey":"sms-jordan-task"}');
 i:=jsonb_build_object('taskId',t->>'id','taskVersion',0,'contactId',c->>'id','contactRevision',1,'consentId',m->>'id','expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '3 minutes')*1000),'idempotencyKey','sms-jordan-enqueue','fingerprint',repeat('b',64));
 r:=public.ambassadors_sms_enqueue('northline','jordan',i);n:=(r->>'id')::uuid;
 w:=public.ambassadors_sms_claim('northline','jordan',n,'sms-jordan-claim');
 if not public.ambassadors_sms_begin_send('northline','jordan',n,(w->>'revision')::bigint,(w->>'attemptId')::uuid) then raise exception 'RETRY_FIXTURE_BEGIN_FAILED';end if;
 r:=public.ambassadors_sms_settle('northline','jordan',n,(w->>'revision')::bigint,(w->>'attemptId')::uuid,'{"kind":"retry_safe","code":"TWILIO_20429"}',clock_timestamp());
 if r->>'state'<>'retry' then raise exception 'RETRY_NOT_BOUNDED_OR_DUE';end if;
 -- Explicit fixture-only due transitions, contained in this rollback transaction. Production has no test clock.
 update ambassadors_sms_private.outbox set not_before=expires_at-interval '10 seconds' where id=n and org_id='northline' and customer_id='jordan' and state='retry';
 if public.ambassadors_sms_claim('northline','jordan',n,'sms-jordan-too-early') is not null then raise exception 'EARLY_PRODUCTION_CLAIM';end if;
 update ambassadors_sms_private.outbox set not_before=clock_timestamp()-interval '1 microsecond' where id=n and org_id='northline' and customer_id='jordan' and state='retry';
 w2:=public.ambassadors_sms_claim('northline','jordan',n,'sms-jordan-retry-claim');
 if w2 is null or (w2->>'attempt')::integer<>2 or w2->>'attemptId'=w->>'attemptId' then raise exception 'RETRY_DID_NOT_FENCE_ATTEMPT';end if;
 if public.ambassadors_sms_begin_send('northline','jordan',n,(w->>'revision')::bigint,(w->>'attemptId')::uuid) then raise exception 'OLD_ATTEMPT_SENT';end if;
 perform public.ambassadors_cancel_agent_task('northline','jordan',(t->>'id')::uuid,'{"expectedVersion":0,"idempotencyKey":"sms-jordan-cancel"}');
 if public.ambassadors_sms_begin_send('northline','jordan',n,(w2->>'revision')::bigint,(w2->>'attemptId')::uuid) then raise exception 'CANCELED_TASK_SENT';end if;
 if public.ambassadors_sms_get_receipt('northline','jordan',n)->>'state'<>'suppressed' then raise exception 'CANCELED_TASK_NOT_SUPPRESSED';end if;
 perform set_config('ambassadors.sms_fixture_assertions',(current_setting('ambassadors.sms_fixture_assertions')::integer+5)::text,true);
end$$;
-- Historical expired fixture records require no wall-clock overrides and are rolled back.
set local role neha;
insert into ambassadors_sms_private.contacts(id,org_id,customer_id,phone_e164,account_sid,service_sid,evidence_id,verified_by,created_at,verified_until)
 values('60000000-0000-4000-8000-000000000010','northline','priya','+12025550125','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','60000000-0000-4000-8000-000000000011','manager_demo',clock_timestamp()-interval '2 hours',clock_timestamp()-interval '1 hour');
insert into ambassadors_sms_private.callbacks(org_id,contact_id,account_sid,service_sid,message_sid,kind,fingerprint,created_at,expires_at)
 values('northline','60000000-0000-4000-8000-000000000010','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','SMffffffffffffffffffffffffffffffff','stop',repeat('f',64),clock_timestamp()-interval '31 days',clock_timestamp()-interval '1 day');
set local role service_role;
do $$declare v jsonb;begin
 if public.ambassadors_sms_load_contact('northline','priya','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') is not null then raise exception 'EXPIRED_CONTACT_VISIBLE';end if;
 v:=public.ambassadors_sms_scrub_expired('northline','manager_demo','sms-retention-fixture',100);
 if (v->>'contactsScrubbed')::integer<>1 or (v->>'callbacksPurged')::integer<>1 then raise exception 'BOUNDED_RETENTION_FAILED';end if;
 if exists(select 1 from ambassadors_sms_private.contacts where customer_id='priya' and phone_e164 is not null) then raise exception 'EXPIRED_PHONE_RETAINED_AFTER_SCRUB';end if;
 if public.ambassadors_sms_scrub_expired('northline','manager_demo','sms-retention-fixture',100)<>v then raise exception 'RETENTION_REPLAY_CHANGED';end if;
 perform set_config('ambassadors.sms_fixture_assertions',(current_setting('ambassadors.sms_fixture_assertions')::integer+4)::text,true);
end$$;
-- ACL checks run as the owner and assert both invocation and table boundaries.
set local role neha;
do $$begin
 if has_schema_privilege('anon','ambassadors_sms_private','USAGE') or has_schema_privilege('authenticated','ambassadors_sms_private','USAGE') then raise exception 'PRIVATE_SCHEMA_EXPOSED';end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%'))
  and (p.prosecdef or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') or not has_function_privilege('service_role',p.oid,'EXECUTE'))) then raise exception 'SMS_FUNCTION_ACL_OR_DEFINER';end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_sms_private' and c.relkind='r'
  and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT'))) then raise exception 'SMS_TABLE_ACL_OR_RLS';end if;
end$$;
select current_setting('ambassadors.sms_fixture_assertions')::integer as sql_assertions \gset
rollback;
select jsonb_build_object('status',case when
 md5(coalesce((select string_agg(row_to_json(e)::text,',' order by id) from public.agent_events e),''))=:'audit_hash'
 and md5((select string_agg(row_to_json(c)::text,',' order by id) from public.customers c))=:'customer_hash'
 and md5((select string_agg(id||':'||qty,',' order by id) from public.inventory))=:'stock_hash'
 and not exists(select 1 from ambassadors_sms_private.contacts) and not exists(select 1 from ambassadors_sms_private.consents)
 and not exists(select 1 from ambassadors_sms_private.outbox) and not exists(select 1 from ambassadors_sms_private.callbacks)
 and not exists(select 1 from public.mutation_receipts) and not exists(select 1 from public.agent_tasks)
 and not exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid())
 then 'PASSED' else 'FAILED_ROLLBACK_AUDIT' end,'database',current_database(),'assertions',:sql_assertions,'rolledBack',true,'otherSessions',(select count(*) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()));
