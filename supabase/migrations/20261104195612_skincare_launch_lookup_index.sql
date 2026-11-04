-- The storefront polls the current skincare launch frequently. Keep the
-- tenant/name/id lookup bounded to products that actually have a launch.
set local search_path = public, pg_catalog;

create index if not exists idx_bounded_products_org_launch_name_id
  on public.products(org_id, name, id)
  where beauty->>'launch' is not null;
