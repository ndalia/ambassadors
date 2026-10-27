-- PREPARED ONLY. Future separately approved fresh local SMS database scaffold.
\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'ambassadors_sms_outbox_test' or host(inet_server_addr())<>'127.0.0.1' or inet_server_port()<>54329 or session_user<>'neha' then
  raise exception 'EXACT_SMS_TARGET_REQUIRED';end if;
 if exists(select 1 from pg_namespace where nspname='auth') then raise exception 'FRESH_AUTH_SCAFFOLD_REQUIRED';end if;
 if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3 then raise exception 'EXISTING_SUPABASE_ROLES_REQUIRED_NO_ROLE_CREATION';end if;
end $$;
create schema auth;
create table auth.users(id uuid primary key);
create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id));
commit;
