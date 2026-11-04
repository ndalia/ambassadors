-- Bounded, tenant-scoped catalog reads for the existing external-agent MCP tool.
-- The service adapter retains the existing Product[] wire projection and read
-- telemetry; this function does not grant purchase or inventory authority.
set local search_path = public, extensions, pg_catalog;

create index if not exists idx_bounded_products_org_name_id
  on public.products(org_id, name, id);

create or replace function public.ambassadors_catalog_search_page(
  p_org text,
  p_query text,
  p_limit integer,
  p_offset integer
) returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_query text;
begin
  if p_org is distinct from 'northline'
     or p_limit is null or p_limit not between 1 and 30
     or p_offset is null or p_offset not between 0 and 10000
     or (p_query is not null and length(p_query) > 120) then
    raise exception using message = 'INVALID_INPUT';
  end if;

  v_query := lower(trim(coalesce(p_query, '')));

  return (
    with filtered as not materialized (
      select
        p.id,
        p.name,
        p.category,
        p.color,
        p.tags,
        p.price_cents,
        p.is_sale,
        to_jsonb(p)->'beauty' as beauty
      from public.products p
      where p.org_id = p_org
        and (
          v_query = ''
          or position(v_query in lower(p.name)) > 0
          or position(v_query in lower(p.category)) > 0
          or position(v_query in lower(p.color)) > 0
          or exists (
            select 1
            from unnest(p.tags) as tag(value)
            where position(v_query in lower(tag.value)) > 0
          )
        )
    ),
    counts as materialized (
      select count(*) as total
      from filtered
    ),
    page as (
      select *
      from filtered
      order by name, id
      offset p_offset
      limit p_limit
    )
    select jsonb_build_object(
      'products', coalesce((
        select jsonb_agg(
          jsonb_strip_nulls(jsonb_build_object(
            'id', page.id,
            'name', page.name,
            'category', page.category,
            'color', page.color,
            'tags', page.tags,
            'priceCents', page.price_cents,
            'isSale', page.is_sale,
            'imageHint', page.color || ' ' || page.category,
            'beauty', page.beauty
          )) order by page.name, page.id
        )
        from page
      ), '[]'::jsonb),
      'total', (select counts.total from counts),
      'offset', p_offset,
      'hasMore', (select counts.total > p_offset + p_limit from counts),
      'simulated', true
    )
  );
end;
$$;

revoke all on function public.ambassadors_catalog_search_page(text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.ambassadors_catalog_search_page(text,text,integer,integer) to service_role;
notify pgrst, 'reload schema';
