-- Measured on the isolated 10,000-customer fixture. These indexes support the
-- additive staff pages and bounded order/event reads; they grant no new access.
create extension if not exists pg_trgm with schema public;
set local search_path=public,extensions,pg_catalog;

create index if not exists idx_bounded_customers_name_trgm
  on public.customers using gin(name gin_trgm_ops);
create index if not exists idx_bounded_customers_org_id
  on public.customers(org_id,id);
create index if not exists idx_bounded_cases_org_state_id
  on public.human_cases(org_id,state,id);
create index if not exists idx_bounded_playbooks_org_status_id
  on public.playbooks(org_id,status,id);
create index if not exists idx_bounded_orders_customer_created
  on public.orders(org_id,customer_id,created_at,id);
create index if not exists idx_bounded_events_run_created
  on public.agent_events(org_id,run_id,created_at,id);
