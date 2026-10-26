-- pgcrypto may be installed in Supabase's `extensions` schema instead of `public`.
-- Keep the public path for app tables and add extensions only for these pgcrypto callers.
alter function public.ambassadors_mutation_replay(text, text, text, jsonb)
  set search_path = public, extensions, pg_temp;

alter function public.ambassadors_save_mutation(text, text, text, jsonb, jsonb)
  set search_path = public, extensions, pg_temp;

alter function public.ambassadors_consent(text, text, jsonb)
  set search_path = public, extensions, pg_temp;

alter function public.ambassadors_order(text, text, jsonb, boolean)
  set search_path = public, extensions, pg_temp;
