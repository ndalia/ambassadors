-- Ambassadors 48-hour DEMO schema. Mock data only. Run in an isolated demo project.
create extension if not exists pgcrypto;

create table if not exists organizations (
  id text primary key, name text not null, created_at timestamptz not null default now()
);
create table if not exists customers (
  id text primary key, org_id text not null references organizations(id), name text not null,
  segment text not null check(segment in ('new','loyal','high_value')),
  preferred_styles text[] not null default '{}', preferred_colors text[] not null default '{}',
  size text not null, budget_cents integer not null check(budget_cents >= 0),
  last_purchased text, consented boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists products (
  id text primary key, org_id text not null references organizations(id), name text not null,
  category text not null, color text not null, tags text[] not null default '{}',
  price_cents integer not null check(price_cents > 0), is_sale boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists inventory (
  id text primary key, org_id text not null references organizations(id),
  product_id text not null references products(id), location_id text not null,
  qty integer not null check(qty >= 0), unique(org_id,product_id,location_id)
);
create table if not exists campaigns (
  id text primary key, org_id text not null references organizations(id),
  title text not null, message text not null, status text not null default 'draft' check(status in ('draft','sent')),
  launched_at timestamptz
);
create table if not exists recommendation_sets (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  campaign_id text not null references campaigns(id), customer_id text not null references customers(id),
  ranked_products jsonb not null default '[]'::jsonb, generated_at timestamptz not null default now()
);
create table if not exists agent_runs (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  customer_id text not null references customers(id), task text not null,
  initiator text not null check(initiator in ('customer','personal_agent','brand_agent')),
  state text not null check(state in ('requested','running','needs_human','completed','failed')),
  receipt_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists orders (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  customer_id text not null references customers(id), product_id text not null references products(id),
  run_id uuid not null references agent_runs(id), quantity integer not null check(quantity>0),
  unit_price_cents integer not null check(unit_price_cents>0),
  total_cents integer not null check(total_cents>0), fulfillment_location text,
  status text not null check(status in ('pending','needs_human','simulated_completed','failed')),
  simulated boolean not null default true check(simulated=true),
  idempotency_key text not null, created_at timestamptz not null default now(),
  unique(org_id,idempotency_key)
);
create table if not exists agent_events (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  run_id uuid references agent_runs(id), event_type text not null, actor_type text not null,
  status text not null default 'ok', tool_name text, case_id uuid,
  duration_ms integer, summary text not null,
  redacted_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists human_cases (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  run_id uuid not null references agent_runs(id), customer_id text not null references customers(id),
  product_id text not null references products(id),
  failure_code text not null, state text not null default 'pending' check(state in ('pending','in_progress','resolved')),
  summary text not null, location_suggestion text,
  operator_minutes integer check(operator_minutes>=0), resolution text, evidence text,
  created_at timestamptz not null default now(), resolved_at timestamptz
);
create table if not exists human_interventions (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  case_id uuid not null references human_cases(id), operator_id text not null,
  action_type text not null, structured_steps jsonb not null,
  evidence text, duration_minutes integer not null check(duration_minutes>=0),
  created_at timestamptz not null default now()
);
create table if not exists playbooks (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  code text not null, description text not null,
  source_case_id uuid references human_cases(id),
  status text not null default 'proposed' check(status in ('proposed','approved','rejected')),
  conditions jsonb not null, action_spec jsonb not null,
  requires_customer_consent boolean not null default true,
  approved_by text, approved_at timestamptz, enabled boolean not null default false,
  revision integer not null default 1, created_at timestamptz not null default now(),
  unique(org_id,code,revision),
  check(enabled=false or (status='approved' and approved_by is not null and approved_at is not null))
);
create table if not exists agent_messages (
  id uuid primary key default gen_random_uuid(), org_id text not null references organizations(id),
  customer_id text references customers(id), external_principal text,
  request_kind text not null, request_redacted jsonb not null default '{}'::jsonb,
  response_redacted jsonb, status text not null, created_at timestamptz not null default now()
);
create index if not exists idx_events_org_created on agent_events(org_id,created_at desc);
create index if not exists idx_cases_org_state on human_cases(org_id,state);
create index if not exists idx_runs_org_created on agent_runs(org_id,created_at desc);
create index if not exists idx_inventory_product_location on inventory(org_id,product_id,location_id);

-- IMPORTANT: these tables are accessed only by server-side service credentials in the demo.
-- Do NOT expose them directly to browsers with an anonymous Supabase key.
-- Before going beyond demo mode, implement proper auth, tenant-isolated RLS and audited service roles.
