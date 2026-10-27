-- PREPARED ONLY, NOT EXECUTED. Minimal SQL scaffolding, not Supabase Auth.
-- Run only after separate approval to create the exact fresh local test DB.
do $$ begin
  if current_database()<>'ambassadors_a2a_worker_queue_test' then raise exception 'Unexpected queue test database'; end if;
  if exists(select 1 from pg_namespace where nspname='auth') then raise exception 'Auth scaffold already exists; do not reset it'; end if;
  create schema auth;
  create table auth.users(id uuid primary key);
  create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id));
end $$;
-- No roles, passwords, sessions, grants or usable credentials are created.
