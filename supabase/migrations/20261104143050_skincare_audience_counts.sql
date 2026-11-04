-- One bounded aggregate replaces five exact customer-count reads used by the
-- staff skincare promotion preview.  It returns counts only; no customer data
-- or product/action authority crosses the RPC boundary.
create or replace function public.ambassadors_skincare_audience_counts(
  p_org text,
  p_as_of timestamptz,
  p_early_access_at timestamptz,
  p_public_release_at timestamptz
) returns jsonb
language plpgsql
stable
security invoker
set search_path=pg_catalog,public
as $$
declare
  v_total integer;
  v_vip integer;
  v_new integer;
  v_returning integer;
  v_eligible integer;
begin
  if p_org is distinct from 'northline' then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_as_of is null or not isfinite(p_as_of)
    or (p_early_access_at is not null and not isfinite(p_early_access_at))
    or (p_public_release_at is not null and not isfinite(p_public_release_at)) then
    raise exception 'INVALID_INPUT';
  end if;

  select
    count(*),
    count(*) filter (where c.beauty @> jsonb_build_object('vipEarlyAccess', true)),
    count(*) filter (where c.segment='new'
      and (c.beauty->>'vipEarlyAccess' is null or c.beauty->>'vipEarlyAccess'<>'true')),
    count(*) filter (where c.segment<>'new'
      and (c.beauty->>'vipEarlyAccess' is null or c.beauty->>'vipEarlyAccess'<>'true')),
    count(*) filter (where c.consented
      and p_early_access_at is not null and p_public_release_at is not null
      and p_public_release_at>p_early_access_at and p_as_of>=p_early_access_at
      and (p_as_of>=p_public_release_at or c.beauty @> jsonb_build_object('vipEarlyAccess', true)))
  into v_total,v_vip,v_new,v_returning,v_eligible
  from public.customers c
  where c.org_id=p_org and c.beauty is not null;

  return jsonb_build_object('total',v_total,'vip',v_vip,'new',v_new,'returning',v_returning,'eligible',v_eligible);
end;
$$;

revoke all on function public.ambassadors_skincare_audience_counts(text,timestamptz,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.ambassadors_skincare_audience_counts(text,timestamptz,timestamptz,timestamptz) to service_role;
notify pgrst,'reload schema';
