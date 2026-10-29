-- Bounded, best-effort pre-domain validation observations only.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Stock ingress diagnostics require the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_stock_ingress;
revoke all on schema ambassadors_local_stock_ingress from public,anon,authenticated;
grant usage on schema ambassadors_local_stock_ingress to service_role;
create table if not exists ambassadors_local_stock_ingress.diagnostics(
 id uuid primary key default gen_random_uuid(),received_at timestamptz not null default clock_timestamp(),
 capability text not null default 'stock_adjustments' check(capability='stock_adjustments'),
 stage text not null default 'validation' check(stage='validation'),reason text not null default 'INVALID_INPUT' check(reason='INVALID_INPUT'),
 http_status integer not null default 400 check(http_status=400)
);
alter table ambassadors_local_stock_ingress.diagnostics enable row level security;
revoke all on ambassadors_local_stock_ingress.diagnostics from public,anon,authenticated;
grant select,insert,delete on ambassadors_local_stock_ingress.diagnostics to service_role;
create or replace function public.ambassadors_local_stock_ingress_diagnostic_append()
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_stock_ingress.diagnostics%rowtype;begin
 perform pg_advisory_xact_lock(172947,21);
 insert into ambassadors_local_stock_ingress.diagnostics default values returning * into r;
 delete from ambassadors_local_stock_ingress.diagnostics where id not in(select id from ambassadors_local_stock_ingress.diagnostics order by received_at desc,id desc limit 20);
 return jsonb_build_object('id',r.id,'receivedAt',r.received_at,'capability',r.capability,'stage',r.stage,'reason',r.reason,'httpStatus',r.http_status);
end $$;
create or replace function public.ambassadors_local_stock_ingress_diagnostics()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('asOf',statement_timestamp(),'limit',20,'entries',coalesce((select jsonb_agg(jsonb_build_object('id',id,'receivedAt',received_at,'capability',capability,'stage',stage,'reason',reason,'httpStatus',http_status) order by received_at desc,id desc) from ambassadors_local_stock_ingress.diagnostics),'[]'::jsonb));
$$;
revoke all on function public.ambassadors_local_stock_ingress_diagnostic_append(),public.ambassadors_local_stock_ingress_diagnostics() from public,anon,authenticated;
grant execute on function public.ambassadors_local_stock_ingress_diagnostic_append(),public.ambassadors_local_stock_ingress_diagnostics() to service_role;
commit;
