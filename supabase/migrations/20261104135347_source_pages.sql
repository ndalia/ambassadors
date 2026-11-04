-- Bounded staff source pages. Existing source RPCs and their frozen 200/400-row
-- DTOs remain unchanged for compatibility; these functions page only the
-- requested source rows while retaining source metadata and recent receipts.

create or replace function public.ambassadors_local_zapier_catalog_source_page(
  p_org text,
  p_actor text,
  p_q text,
  p_after_name text,
  p_after_id text,
  p_limit integer
) returns jsonb
language plpgsql
stable
security invoker
set search_path=pg_catalog,public,ambassadors_local_catalog
as $$
declare
  v_q text:=lower(trim(coalesce(p_q,'')));
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_limit is null or p_limit not between 1 and 50
    or length(v_q)>160 or v_q ~ '[[:cntrl:]]'
    or (p_after_name is null) is distinct from (p_after_id is null)
    or (p_after_name is not null and (length(p_after_name) not between 1 and 300 or length(p_after_id) not between 1 and 120)) then
    raise exception 'INVALID_INPUT';
  end if;

  return (
    with filtered_keys as not materialized (
      select p.id,p.name
      from public.products p
      where p.org_id=p_org
        and (v_q='' or position(v_q in lower(p.name))>0 or position(v_q in lower(p.id))>0)
    ),
    counts as materialized (
      select count(*) total from filtered_keys
    ),
    page_keys as (
      select k.id,k.name
      from filtered_keys k
      where p_after_name is null or (k.name,k.id)>(p_after_name,p_after_id)
      order by k.name,k.id
      limit p_limit+1
    ),
    page_rows as (
      select p.id,p.name,p.category,p.color,p.tags,p.price_cents,p.is_sale,p.beauty,
        coalesce(s.revision,0) revision,s.last_source_at
      from page_keys k
      join public.products p on p.org_id=p_org and p.id=k.id
      left join ambassadors_local_catalog.products s on s.org_id=p_org and s.product_id=p.id
      order by k.name,k.id
      limit p_limit
    ),
    recent as (
      select r.*
      from ambassadors_local_catalog.receipts r
      where r.org_id=p_org
      order by r.received_at desc,r.id
      limit 20
    )
    select jsonb_build_object(
      'products',coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'product',jsonb_build_object(
              'id',r.id,'name',r.name,'category',r.category,'color',r.color,
              'tags',to_jsonb(r.tags),'priceCents',r.price_cents,'isSale',r.is_sale,
              'imageHint',r.color||' '||r.category
            )||case when r.beauty is null then '{}'::jsonb else jsonb_build_object('beauty',r.beauty) end,
            'revision',r.revision,'lastSourceAt',r.last_source_at
          ) order by r.name,r.id
        ) from page_rows r
      ),'[]'::jsonb),
      'total',(select c.total from counts c),
      'limit',p_limit,
      'nextCursor',case when (select count(*) from page_keys)>p_limit then (
        select jsonb_build_object('name',r.name,'id',r.id)
        from page_rows r order by r.name desc,r.id desc limit 1
      ) else null end,
      'receipts',coalesce((select jsonb_agg(ambassadors_local_catalog.dto(r) order by r.received_at desc,r.id) from recent r),'[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.ambassadors_local_zapier_stock_source_page(
  p_org text,
  p_actor text,
  p_q text,
  p_location text,
  p_out_of_stock boolean,
  p_after_name text,
  p_after_product_id text,
  p_after_location text,
  p_limit integer
) returns jsonb
language plpgsql
stable
security invoker
set search_path=pg_catalog,public,ambassadors_local_stock
as $$
declare
  v_q text:=lower(trim(coalesce(p_q,'')));
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_limit is null or p_limit not between 1 and 50
    or p_out_of_stock is null or length(v_q)>160 or v_q ~ '[[:cntrl:]]'
    or (p_location is not null and p_location not in ('ONLINE','SF-STORE'))
    or (p_after_name is null or p_after_product_id is null or p_after_location is null)
       and (p_after_name is not null or p_after_product_id is not null or p_after_location is not null)
    or (p_after_name is not null and (length(p_after_name) not between 1 and 300
      or length(p_after_product_id) not between 1 and 120 or p_after_location not in ('ONLINE','SF-STORE'))) then
    raise exception 'INVALID_INPUT';
  end if;

  return (
    with filtered_keys as not materialized (
      select i.product_id,i.location_id,p.name
      from public.inventory i
      join public.products p on p.org_id=p_org and p.id=i.product_id
      join ambassadors_local_stock.inventory s
        on s.inventory_id=i.id and s.org_id=p_org and s.product_id=i.product_id and s.location_id=i.location_id
      where i.org_id=p_org
        and i.location_id in ('ONLINE','SF-STORE')
        and (p_location is null or i.location_id=p_location)
        and (not p_out_of_stock or i.qty=0)
        and (v_q='' or position(v_q in lower(p.name))>0 or position(v_q in lower(i.product_id))>0)
    ),
    counts as materialized (
      select count(*) total from filtered_keys
    ),
    page_keys as (
      select k.product_id,k.location_id,k.name
      from filtered_keys k
      where p_after_name is null or (k.name,k.product_id,k.location_id)>(p_after_name,p_after_product_id,p_after_location)
      order by k.name,k.product_id,k.location_id
      limit p_limit+1
    ),
    page_rows as (
      select i.product_id,i.location_id,i.qty,s.revision,s.last_source_at,p.name
      from page_keys k
      join public.inventory i on i.org_id=p_org and i.product_id=k.product_id and i.location_id=k.location_id
      join public.products p on p.org_id=p_org and p.id=i.product_id
      join ambassadors_local_stock.inventory s
        on s.inventory_id=i.id and s.org_id=p_org and s.product_id=i.product_id and s.location_id=i.location_id
      order by k.name,k.product_id,k.location_id
      limit p_limit
    ),
    recent as (
      select r.*
      from ambassadors_local_stock.receipts r
      where r.org_id=p_org
      order by r.received_at desc,r.id
      limit 20
    )
    select jsonb_build_object(
      'rows',coalesce((
        select jsonb_agg(jsonb_build_object(
          'productId',r.product_id,'productName',r.name,'locationId',r.location_id,
          'revision',r.revision,'quantity',r.qty,'lastSourceAt',r.last_source_at
        ) order by r.name,r.product_id,r.location_id) from page_rows r
      ),'[]'::jsonb),
      'total',(select c.total from counts c),
      'limit',p_limit,
      'nextCursor',case when (select count(*) from page_keys)>p_limit then (
        select jsonb_build_object('name',r.name,'productId',r.product_id,'locationId',r.location_id)
        from page_rows r order by r.name desc,r.product_id desc,r.location_id desc limit 1
      ) else null end,
      'receipts',coalesce((select jsonb_agg(ambassadors_local_stock.dto(r) order by r.received_at desc,r.id) from recent r),'[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.ambassadors_local_zapier_catalog_source_page(text,text,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.ambassadors_local_zapier_catalog_source_page(text,text,text,text,text,integer) to service_role;
revoke all on function public.ambassadors_local_zapier_stock_source_page(text,text,text,text,boolean,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.ambassadors_local_zapier_stock_source_page(text,text,text,text,boolean,text,text,text,integer) to service_role;
notify pgrst,'reload schema';
