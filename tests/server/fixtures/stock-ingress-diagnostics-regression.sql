-- Run after local-stock-ingress-diagnostics.sql. All diagnostics writes roll back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Diagnostic regression requires the isolated loopback database on port 54329';end if;
end $$;
do $$
declare j jsonb;first_id uuid;last_id uuid;n integer;begin
 -- Same lock as the append RPC also keeps this rollback fixture isolated from appends.
 perform pg_advisory_xact_lock(172947,21);
 delete from ambassadors_local_stock_ingress.diagnostics;
 for n in 1..25 loop
  j:=public.ambassadors_local_stock_ingress_diagnostic_append();
  if n=1 then first_id:=(j->>'id')::uuid;end if;
  last_id:=(j->>'id')::uuid;
  if (select count(*) from jsonb_object_keys(j))<>6 or j->>'capability'<>'stock_adjustments' or j->>'stage'<>'validation' or j->>'reason'<>'INVALID_INPUT' or (j->>'httpStatus')::integer<>400 then raise exception 'Unsafe append metadata';end if;
  if (select count(*) from ambassadors_local_stock_ingress.diagnostics)>20 then raise exception 'Retention exceeded';end if;
 end loop;
 if (select count(*) from ambassadors_local_stock_ingress.diagnostics)<>20 or exists(select 1 from ambassadors_local_stock_ingress.diagnostics where id=first_id) then raise exception 'Retention did not prune oldest';end if;
 j:=public.ambassadors_local_stock_ingress_diagnostics();
 if j->>'limit'<>'20' or jsonb_array_length(j->'entries')<>20 or (j->'entries'->0->>'id')::uuid<>last_id then raise exception 'History order or limit incorrect';end if;
 if has_function_privilege('anon','public.ambassadors_local_stock_ingress_diagnostic_append()','EXECUTE') or has_function_privilege('authenticated','public.ambassadors_local_stock_ingress_diagnostics()','EXECUTE') then raise exception 'Public diagnostic access';end if;
 if (select count(*) from information_schema.columns where table_schema='ambassadors_local_stock_ingress' and table_name='diagnostics')<>6 then raise exception 'Unexpected stored fields';end if;
end $$;
rollback;
