-- Hosted Supabase Auth bindings for the five fixed Northline demo principals.
-- This migration expects Supabase's existing auth.users and auth.sessions tables.

create table public.auth_bindings (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  org_id text not null references public.organizations(id),
  actor_id text not null,
  role text not null check (role in ('customer', 'operator', 'manager')),
  customer_id text references public.customers(id),
  enabled boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, actor_id),
  constraint auth_bindings_northline_actor_ck check (
    org_id = 'northline'
    and (
      (role = 'customer' and actor_id in ('maya', 'jordan', 'priya') and customer_id is not null and customer_id = actor_id)
      or (role = 'operator' and actor_id = 'operator_demo' and customer_id is null)
      or (role = 'manager' and actor_id = 'manager_demo' and customer_id is null)
    )
  )
);

comment on table public.auth_bindings is
  'Service-only mapping from Supabase Auth users to the fixed Northline demo principals. Authorization never comes from user metadata.';

alter table public.auth_bindings enable row level security;
create policy auth_bindings_service_role_all
  on public.auth_bindings
  for all
  to service_role
  using (true)
  with check (true);

revoke all on table public.auth_bindings from public, anon, authenticated;
grant select, insert, update, delete on table public.auth_bindings to service_role;

grant usage on schema public to service_role;
grant usage on schema auth to service_role;
grant select (id, user_id) on table auth.sessions to service_role;

create or replace function public.ambassadors_resolve_auth_session(
  p_auth_user_id uuid,
  p_session_id uuid
) returns table (
  actor_id text,
  role text,
  customer_id text,
  org_id text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select b.actor_id, b.role, b.customer_id, b.org_id
  from public.auth_bindings as b
  join auth.sessions as s
    on s.id = p_session_id
   and s.user_id = p_auth_user_id
  where b.auth_user_id = p_auth_user_id
    and b.enabled
    and b.org_id = 'northline'
    and (
      (b.role = 'customer' and b.actor_id in ('maya', 'jordan', 'priya') and b.customer_id is not null and b.customer_id = b.actor_id)
      or (b.role = 'operator' and b.actor_id = 'operator_demo' and b.customer_id is null)
      or (b.role = 'manager' and b.actor_id = 'manager_demo' and b.customer_id is null)
    )
    and (
      b.role <> 'customer'
      or exists (
        select 1
        from public.customers as c
        where c.org_id = b.org_id
          and c.id = b.customer_id
      )
    );
$$;

comment on function public.ambassadors_resolve_auth_session(uuid, uuid) is
  'Returns a fixed Northline principal only for a live Supabase Auth session and enabled server-owned binding. Pass user and session IDs from the same verified access token.';

revoke all on function public.ambassadors_resolve_auth_session(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ambassadors_resolve_auth_session(uuid, uuid) to service_role;
