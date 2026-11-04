-- Bounded staff customer page storage helper. The public route keeps its existing
-- mapper and cursor contract; this RPC only replaces the two table reads.
set local search_path = public, pg_catalog;

create or replace function public.ambassadors_local_customer_page(
  p_org text,
  p_q text default null,
  p_limit integer default 20,
  p_after text default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_q text := nullif(btrim(p_q), '');
  v_escaped_q text;
  v_total bigint;
  v_items jsonb;
  v_next text;
begin
  if p_org is distinct from 'northline' then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer page organization is not authorized.';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using message = 'INVALID_INPUT', detail = 'The customer page size is invalid.';
  end if;
  if v_q is not null and (length(v_q) > 80 or v_q ~ '[[:cntrl:]]' or strpos(v_q, '*') > 0) then
    raise exception using message = 'INVALID_INPUT', detail = 'The customer page search is invalid.';
  end if;
  if p_after is not null and (length(p_after) = 0 or length(p_after) > 200) then
    raise exception using message = 'INVALID_INPUT', detail = 'The customer page cursor is invalid.';
  end if;

  v_escaped_q := replace(replace(replace(v_q, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_');

  -- Count independently from the cursor and page bound while retaining the
  -- same statement snapshot as the bounded row read below.
  select count(*)
    into v_total
    from public.customers c
   where c.org_id = p_org
     and (v_q is null or c.name ilike v_escaped_q || '%' escape E'\\');

  -- LIMIT is applied to the raw whitelist before JSON projection. One
  -- lookahead row is enough to produce the existing opaque cursor contract.
  with page_rows as (
    select c.id,
      c.name,
      c.segment,
      c.preferred_styles,
      c.preferred_colors,
      c.size,
      c.budget_cents,
      c.last_purchased,
      c.consented,
      to_jsonb(c)->'beauty' as beauty
      from public.customers c
     where c.org_id = p_org
       and (p_after is null or c.id > p_after)
       and (v_q is null or c.name ilike v_escaped_q || '%' escape E'\\')
     order by c.id asc
     limit p_limit + 1
  ), picked as (
    select * from page_rows order by id asc limit p_limit
  )
  select coalesce((select jsonb_agg(to_jsonb(picked) order by picked.id) from picked), '[]'::jsonb),
    case when exists(select 1 from page_rows offset p_limit)
      then (select picked.id from picked order by picked.id desc limit 1)
      else null
    end
    into v_items, v_next;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'nextCursor', v_next,
    'limit', p_limit
  );
end;
$$;

revoke all on function public.ambassadors_local_customer_page(text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.ambassadors_local_customer_page(text, text, integer, text)
  to service_role;

notify pgrst, 'reload schema';
