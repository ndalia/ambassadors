begin;
set local role service_role;
do $$ declare id text; result jsonb; payload jsonb; begin
  payload:=jsonb_build_object('name','Alex Rivera','preferredStyles',jsonb_build_array('technical'),'preferredColors',jsonb_build_array('olive'),
    'size','M','budgetCents',10000,'notes','Fictional test profile.','consented',true);
  id:=public.ambassadors_local_context_save('northline','operator_demo',null,'context-proof-create',repeat('a',64),payload);
  if id !~ '^customer-' then raise exception 'Generated identity missing'; end if;
  if public.ambassadors_local_context_save('northline','operator_demo',null,'context-proof-create',repeat('a',64),payload)<>id then raise exception 'Create replay changed identity'; end if;
  result:=public.ambassadors_local_context_get('northline','manager_demo',id);
  if result->>'revision'<>'1' or result->'customer'->>'name'<>'Alex Rivera' then raise exception 'Created profile not persisted'; end if;
  payload:=payload||jsonb_build_object('expectedRevision',1,'preferredColors',jsonb_build_array('navy'));
  perform public.ambassadors_local_context_save('northline','manager_demo',id,'context-proof-update',repeat('b',64),payload);
  result:=public.ambassadors_local_context_get('northline','operator_demo',id);
  if result->>'revision'<>'2' or result->'customer'->'preferredColors'<>jsonb_build_array('navy') then raise exception 'Context update not persisted'; end if;
  begin
    perform public.ambassadors_local_context_save('northline','manager_demo',id,'context-proof-stale',repeat('c',64),payload);
    raise exception 'Stale update accepted';
  exception when others then if SQLERRM<>'CONFLICT' then raise; end if; end;
  begin
    perform public.ambassadors_local_context_save('northline',id,null,'context-proof-forged',repeat('d',64),payload);
    raise exception 'Customer write accepted';
  exception when others then if SQLERRM<>'UNAUTHORIZED' then raise; end if; end;
  perform public.ambassadors_local_context_preference('northline',id,'none','context-proof-optout');
  result:=public.ambassadors_local_context_get('northline',id,id);
  if result->>'messagePreference'<>'none' then raise exception 'Messaging opt-out not persisted'; end if;
  perform public.ambassadors_local_context_preference('northline',id,'none','context-proof-optout');
  begin
    perform public.ambassadors_local_context_preference('northline',id,'proactive','context-proof-optout');
    raise exception 'Changed preference replay accepted';
  exception when others then if SQLERRM<>'CONFLICT' then raise; end if; end;
  if has_function_privilege('anon','public.ambassadors_local_context_save(text,text,text,text,text,jsonb)','EXECUTE') then raise exception 'Browser role has mutation capability'; end if;
end $$;
rollback;
