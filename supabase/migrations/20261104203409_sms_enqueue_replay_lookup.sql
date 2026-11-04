-- Read-only exact replay for an already persisted SMS admission. This is
-- intentionally separate from enqueue: it never checks a live grant, creates
-- work, changes state, or exposes contact/provider data.
create or replace function public.ambassadors_sms_enqueue_replay(
  p_org text,
  p_actor text,
  p_task uuid,
  p_key text,
  p_expected_consent uuid default null
) returns jsonb
language plpgsql
security invoker
set search_path=''
as $$
declare
  r ambassadors_sms_private.outbox%rowtype;
begin
  perform ambassadors_sms_private.guard(p_org,p_actor);
  if p_task is null or length(coalesce(p_key,'')) not between 8 and 160 then
    raise exception using message='INVALID_INPUT', detail='A scoped notification replay is required.';
  end if;
  select * into r
    from ambassadors_sms_private.outbox
   where org_id=p_org and customer_id=p_actor and idempotency_key=p_key
   for share;
  if not found then return null; end if;
  if r.task_id is distinct from p_task
     or (p_expected_consent is not null and r.consent_id is distinct from p_expected_consent) then
    raise exception using message='CONFLICT', detail='Changed notification replay.';
  end if;
  return ambassadors_sms_private.receipt(r);
end;
$$;

revoke all on function public.ambassadors_sms_enqueue_replay(text,text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.ambassadors_sms_enqueue_replay(text,text,uuid,text,uuid) to service_role;
notify pgrst, 'reload schema';
