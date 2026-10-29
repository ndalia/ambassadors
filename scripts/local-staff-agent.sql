begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Staff agent audit requires the isolated local demo database'; end if;
end $$;
create or replace function public.ambassadors_local_staff_agent_audit(p_org text,p_staff text,p_customer text,p_task uuid,p_action text,p_key text,p_request jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare request jsonb;replay jsonb;result jsonb;event_id uuid;
begin
  if p_org is distinct from 'northline' or p_staff not in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where org_id=p_org and id=p_customer and consented) then raise exception 'UNAUTHORIZED'; end if;
  if p_task is not null and not exists(select 1 from public.agent_tasks where org_id=p_org and id=p_task and customer_id=p_customer) then raise exception 'NOT_FOUND'; end if;
  request:=jsonb_build_object('staff',p_staff,'customerId',p_customer,'taskId',p_task,'action',p_action,'input',p_request);
  replay:=public.ambassadors_mutation_replay(p_org,'staff_agent_audit',p_key,request);
  if replay is not null then return replay; end if;
  event_id:=public.ambassadors_emit_event(p_org,null,'staff_agent_action',case when p_staff='operator_demo' then 'operator' else 'manager' end,'ok','customer_agent.'||p_action,null,null,
    'Staff initiated an authorized customer-agent action.',jsonb_build_object('initiatingStaff',p_staff,'customerId',p_customer,'taskId',p_task,'action',p_action));
  result:=jsonb_build_object('eventId',event_id,'customerId',p_customer,'taskId',p_task,'initiatingStaff',p_staff);
  perform public.ambassadors_save_mutation(p_org,'staff_agent_audit',p_key,request,result);
  return result;
end $$;
revoke all on function public.ambassadors_local_staff_agent_audit(text,text,text,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_staff_agent_audit(text,text,text,uuid,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
