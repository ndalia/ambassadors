-- Rollback-only local storage checks. No Telegram HTTP request is made.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Wrong local demo target'; end if;
end $$;
set local role service_role;
do $$
declare t record; r jsonb; again jsonb; cb jsonb; mapped jsonb;
  k text := 'telegram-storage-check-'||gen_random_uuid()::text;
  denied_parent_key text := 'telegram-preference-denial-'||gen_random_uuid()::text;
  denied_child_key text := 'telegram-child-preference-denial-'||gen_random_uuid()::text;
  blocked boolean;
begin
  select x.id,x.customer_id,x.version into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id
    where x.state='input_required' and x.brain_revision=a.brain_revision order by x.created_at limit 1;
  if not found then raise exception 'Prepare one local recommendation task before running storage checks'; end if;
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
    values(t.customer_id,'northline','',1,'verification','proactive')
    on conflict(customer_id) do update set message_preference='proactive';
  cb:=jsonb_build_array(jsonb_build_object('handleHash',repeat('c',64),'sourceComponentId','cancel-task',
    'actionName','cancel_task','expiresAt',clock_timestamp()+interval '10 minutes'));
  r:=public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,k,repeat('a',64),repeat('b',64),cb);
  assert (r->>'newlyReserved')::boolean;
  again:=public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,k,repeat('a',64),repeat('b',64),cb);
  assert not (again->>'newlyReserved')::boolean;
  assert r->>'id'=again->>'id';
  begin
    perform public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,k,repeat('d',64),repeat('b',64),cb);
    raise exception 'Changed fingerprint unexpectedly succeeded';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  begin
    perform public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,k||'-new',repeat('a',64),repeat('b',64),cb);
    raise exception 'Second key for same task/version unexpectedly succeeded';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  r:=public.ambassadors_local_telegram_settle('northline',t.customer_id,t.id,k,repeat('a',64),'accepted','12345',null);
  assert r->>'status'='accepted' and r->>'messageId'='12345';
  mapped:=public.ambassadors_local_telegram_resolve_callback('northline',repeat('b',64),repeat('c',64));
  assert mapped->>'customerId'=t.customer_id and mapped->>'taskId'=t.id::text;
  assert mapped->>'messageId'='12345' and mapped->>'actionName'='cancel_task';
  begin
    perform public.ambassadors_local_telegram_resolve_callback('northline',repeat('e',64),repeat('c',64));
    raise exception 'Foreign chat unexpectedly resolved';
  exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise; end if; end;
  perform public.ambassadors_local_telegram_set_offset(repeat('f',64),10);
  perform public.ambassadors_local_telegram_set_offset(repeat('f',64),3);
  assert public.ambassadors_local_telegram_get_offset(repeat('f',64))=10;
  update ambassadors_local_context.profiles set message_preference='none' where customer_id=t.customer_id and org_id='northline';
  blocked:=false;
  begin
    perform public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,denied_parent_key,repeat('a',64),repeat('b',64),'[]'::jsonb);
  exception when raise_exception then if sqlerrm='CONSENT_REQUIRED' then blocked:=true; else raise; end if; end;
  assert blocked and not exists(select 1 from ambassadors_local_telegram.receipts where idempotency_key=denied_parent_key);
  blocked:=false;
  begin
    perform public.ambassadors_local_telegram_child_reserve('northline',t.customer_id,t.id,(r->>'id')::uuid,t.version,
      'denim-wide-01',denied_child_key,repeat('c',64),repeat('d',64),'[]'::jsonb);
  exception when raise_exception then if sqlerrm='CONSENT_REQUIRED' then blocked:=true; else raise; end if; end;
  assert blocked and not exists(select 1 from ambassadors_local_telegram.children where idempotency_key=denied_child_key);
  assert not has_function_privilege('anon','public.ambassadors_local_telegram_get_offset(text)','execute');
  assert not has_table_privilege('authenticated','ambassadors_local_telegram.receipts','select');
end $$;
rollback;
select 'PASSED: local reservation, replay/conflict, preference denial, callback ownership, monotonic cursor, ACL; all changes rolled back' as verification;
