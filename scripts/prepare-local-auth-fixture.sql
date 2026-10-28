-- SQL permission-test fixture only; this does not provide Supabase Auth or verify login.
do $$ begin
  if current_database() not in (
    'ambassadors_backend_test','ambassadors_audit_test','ambassadors_protocol_test',
    'ambassadors_extension_test','ambassadors_auth_test','ambassadors_delegation_test',
    'ambassadors_identity_test','ambassadors_a2a_tasks_test','ambassadors_a2a_recovery_test',
    'ambassadors_a2a_scheduler_test'
  ) then
    raise exception 'Refusing an auth fixture outside the isolated local test databases';
  end if;
  create schema if not exists auth;
  create table if not exists auth.users(id uuid primary key);
  create table if not exists auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id));
end $$;
