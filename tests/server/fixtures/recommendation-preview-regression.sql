-- Real canonical schema, test rows and every assertion roll back together.
begin;
do $$ begin
  if current_database()<>'ambassadors_recommendation_preview_test'
    or inet_server_addr() is distinct from '127.0.0.1'::inet
    or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'Assertion failed: %',label; end if;
end $$;
create function pg_temp.denied(statement text,expected text,label text) returns void language plpgsql as $$ begin
  begin execute statement; exception when others then
    if sqlerrm=expected then return; end if;
    raise exception 'Wrong denial for %: %',label,sqlerrm;
  end;
  raise exception 'Expected denial for %',label;
end $$;
create function pg_temp.preview(customer text) returns jsonb language sql stable as $$
  select public.ambassadors_local_recommendation_preview_get('northline','operator_demo',customer);
$$;
create function pg_temp.fingerprint() returns jsonb language sql stable as $$ select jsonb_build_array(
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.customers t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from ambassadors_local_context.profiles t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.customer_agents t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.agent_memory_consents t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.agent_memories t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.customer_agent_receipts t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.agent_tasks t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.mutation_receipts t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.agent_events t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.orders t),
  (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from ambassadors_local_customer_experiences.commands t)
); $$;

insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
  select id,'northline','Preview fixture','new',array['classic'],array['navy'],'M',15000,id<>'rp-no-consent'
  from unnest(array['rp-none','rp-no-grant','rp-styles','rp-colors','rp-empty','rp-latest','rp-expired',
    'rp-revoked','rp-superseded','rp-disabled','rp-no-consent']) id;
insert into public.organizations(id,name) values('rp-other-org','Foreign preview fixture');
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
  values('rp-foreign','rp-other-org','Foreign preview fixture','new','M',15000,true);
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source)
  select id,'northline','PRIVATE_PREVIEW_NOTE',7,'operator_demo' from public.customers where id like 'rp-%' and org_id='northline';
insert into public.customer_agents(org_id,customer_id,brain_revision,status)
  select 'northline',id,19,case when id='rp-disabled' then 'disabled' else 'active' end
  from public.customers where id like 'rp-%' and org_id='northline' and id<>'rp-none';

create function pg_temp.consent(customer text,grant_id uuid,created timestamptz,expires timestamptz,revoked timestamptz default null)
returns void language sql as $$
  insert into public.agent_memory_consents(id,org_id,customer_agent_id,customer_id,purpose,granted_by,created_at,expires_at,revoked_at)
    select grant_id,'northline',id,customer,'recommendations',customer,created,expires,revoked from public.customer_agents where customer_id=customer;
$$;
create function pg_temp.memory(customer text,grant_id uuid,key text,value jsonb,rev integer,state text default 'active')
returns uuid language plpgsql as $$ declare agent uuid;receipt uuid:=gen_random_uuid();memory uuid:=gen_random_uuid();begin
  select id into strict agent from public.customer_agents where customer_id=customer and org_id='northline';
  insert into public.customer_agent_receipts(id,org_id,customer_agent_id,customer_id,memory_consent_id,kind,action,status)
    values(receipt,'northline',agent,customer,grant_id,'customer_confirmation','memory_saved','persisted');
  insert into public.agent_memories(id,org_id,customer_agent_id,customer_id,memory_consent_id,memory_key,value_json,revision,status,source_actor_id,source_receipt_id)
    values(memory,'northline',agent,customer,grant_id,key,value,rev,state,customer,receipt);
  return memory;
end $$;

do $$ declare customer text;grant_id uuid;old_id uuid;new_id uuid;begin
  foreach customer in array array['rp-styles','rp-colors','rp-empty','rp-expired','rp-revoked','rp-superseded'] loop
    grant_id:=gen_random_uuid();
    perform pg_temp.consent(customer,grant_id,now()-interval '1 day',
      case when customer='rp-expired' then now()-interval '1 hour' else now()+interval '1 day' end,
      case when customer='rp-revoked' then now()-interval '1 hour' else null end);
    if customer='rp-colors' then
      perform pg_temp.memory(customer,grant_id,'preferred_colors','["forest"]',1);
    elsif customer='rp-empty' then
      perform pg_temp.memory(customer,grant_id,'preferred_styles','[]',1);
      perform pg_temp.memory(customer,grant_id,'preferred_colors','[]',1);
    elsif customer='rp-superseded' then
      old_id:=pg_temp.memory(customer,grant_id,'preferred_styles','["PRIVATE_SUPERSEDED"]',1,'superseded');
      new_id:=pg_temp.memory(customer,grant_id,'preferred_styles','["technical"]',2);
      update public.agent_memories set supersedes_id=old_id where id=new_id;
      perform pg_temp.memory(customer,grant_id,'preferred_colors','["PRIVATE_REVOKED"]',1,'revoked');
      perform pg_temp.memory(customer,grant_id,'preferred_colors','["PRIVATE_EXPIRED"]',2,'expired');
    else
      perform pg_temp.memory(customer,grant_id,'preferred_styles','["relaxed"]',1);
    end if;
  end loop;
  -- Same timestamp forces canonical ID-descending tie-breaking; newer invalid grants cannot mask it.
  old_id:='00000000-0000-0000-0000-000000000001';new_id:='00000000-0000-0000-0000-000000000002';
  perform pg_temp.consent('rp-latest','ffffffff-ffff-ffff-ffff-ffffffffffff',now()-interval '3 days',now()+interval '1 day');
  perform pg_temp.consent('rp-latest',old_id,now()-interval '2 days',now()+interval '1 day');
  perform pg_temp.consent('rp-latest',new_id,now()-interval '2 days',now()+interval '1 day');
  perform pg_temp.memory('rp-latest',old_id,'preferred_styles','["PRIVATE_OLDER_GRANT"]',1);
  perform pg_temp.memory('rp-latest',new_id,'preferred_colors','["cream"]',1);
  perform pg_temp.consent('rp-latest',gen_random_uuid(),now(),now()-interval '1 hour');
  perform pg_temp.consent('rp-latest',gen_random_uuid(),now(),now()+interval '1 day',now());
end $$;
insert into public.agent_tasks(org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,memory_consent_id,checkpoint_json,receipt_json,idempotency_key)
  select 'northline',a.id,a.customer_id,'prepare_recommendations','input_required',4,19,c.id,
    '{"step":"proposals_ready","brainRevision":19}', '{"fixture":true}','preview-readonly-task'
  from public.customer_agents a join public.agent_memory_consents c on c.customer_agent_id=a.id where a.customer_id='rp-expired';

-- Checkout facts use existing canonical rows directly inside this rollback; no action is executed.
insert into public.agent_runs(id,org_id,customer_id,task,initiator,state)
  values('00000000-0000-0000-0000-000000000010','northline','rp-latest','Preview history fixture','customer','completed'),
    ('00000000-0000-0000-0000-000000000011','northline','rp-colors','Other history fixture','customer','completed');
insert into public.orders(org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key,created_at)
  select 'northline','rp-latest','tee-black-01','00000000-0000-0000-0000-000000000010',1,3200,3200,
    case when i=8 then 'failed' else 'simulated_completed' end,'preview-order-'||i,now()-make_interval(mins=>i)
  from generate_series(1,8) i;
insert into public.orders(org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
  values('northline','rp-colors','tee-black-01','00000000-0000-0000-0000-000000000011',1,3200,3200,'simulated_completed','preview-other-customer');

do $$ declare r jsonb;before jsonb;signature text:='public.ambassadors_local_recommendation_preview_get(text,text,text)';begin
  perform pg_temp.assert(has_function_privilege('service_role',signature,'execute')
    and not has_function_privilege('anon',signature,'execute')
    and not has_function_privilege('authenticated',signature,'execute'),'service-only RPC ACL');
  perform pg_temp.assert((select provolatile='s' and not prosecdef from pg_proc where oid=signature::regprocedure),'stable invoker function');
  before:=pg_temp.fingerprint();
  perform pg_temp.denied($q$select public.ambassadors_local_recommendation_preview_get('other','operator_demo','rp-latest')$q$,'UNAUTHORIZED','wrong organization');
  perform pg_temp.denied($q$select public.ambassadors_local_recommendation_preview_get('northline','manager_demo','rp-latest')$q$,'UNAUTHORIZED','Manager');
  perform pg_temp.denied($q$select public.ambassadors_local_recommendation_preview_get('northline','rp-latest','rp-latest')$q$,'UNAUTHORIZED','customer actor');
  perform pg_temp.denied($q$select public.ambassadors_local_recommendation_preview_get('northline',null,'rp-latest')$q$,'UNAUTHORIZED','anonymous actor');
  perform pg_temp.denied($q$select pg_temp.preview('rp-foreign')$q$,'NOT_FOUND','foreign customer');
  perform pg_temp.denied($q$select pg_temp.preview('rp-no-consent')$q$,'UNAUTHORIZED','unconsented customer');
  perform pg_temp.denied($q$select pg_temp.preview('rp-disabled')$q$,'UNAUTHORIZED','disabled agent');
  perform pg_temp.assert(pg_temp.fingerprint()=before,'denials leave all related state unchanged');
  r:=pg_temp.preview('rp-none');
  perform pg_temp.assert(r->'memories'='[]'::jsonb and r->'brainRevision'='null'::jsonb
    and r#>'{customer,preferredStyles}'='["classic"]'::jsonb and r->>'profileRevision'='7','missing agent profile fallback');
  perform pg_temp.assert(pg_temp.preview('rp-no-grant')->'memories'='[]'::jsonb,'missing consent fallback');
  perform pg_temp.assert(pg_temp.preview('rp-styles')->'memories'='[{"key":"preferred_styles","value":["relaxed"]}]'::jsonb,'styles-only leaves color key absent');
  perform pg_temp.assert(pg_temp.preview('rp-colors')->'memories'='[{"key":"preferred_colors","value":["forest"]}]'::jsonb,'colors-only leaves style key absent');
  perform pg_temp.assert(pg_temp.preview('rp-empty')->'memories'='[{"key":"preferred_colors","value":[]},{"key":"preferred_styles","value":[]}]'::jsonb,'empty arrays remain explicit overrides');
  perform pg_temp.assert(pg_temp.preview('rp-expired')->'memories'='[]'::jsonb,'expired grant fallback');
  perform pg_temp.assert(pg_temp.preview('rp-revoked')->'memories'='[]'::jsonb,'revoked grant fallback');
  perform pg_temp.assert(pg_temp.preview('rp-superseded')->'memories'='[{"key":"preferred_styles","value":["technical"]}]'::jsonb,'superseded revoked and expired memories excluded');
  r:=pg_temp.preview('rp-latest');
  perform pg_temp.assert(r->'memories'='[{"key":"preferred_colors","value":["cream"]}]'::jsonb,'latest valid grant with canonical timestamp and ID ordering');
  perform pg_temp.assert(r->>'brainRevision'='19' and jsonb_array_length(r->'purchaseHistory')=5,'brain revision and bounded purchase history');
  perform pg_temp.assert((select array_agg(h->>'purchasedAt' order by n) from jsonb_array_elements(r->'purchaseHistory') with ordinality x(h,n))=
    (select array_agg(to_jsonb(created_at)#>>'{}' order by created_at desc) from
      (select created_at from public.orders where customer_id='rp-latest' and status='simulated_completed' order by created_at desc limit 5) o),'customer-scoped completed history newest first');
  perform pg_temp.assert(not exists(select 1 from jsonb_array_elements(r->'memories') m where
    (select array_agg(k order by k) from jsonb_object_keys(m) k)<>array['key','value'])
    and (select array_agg(k order by k) from jsonb_object_keys(r) k)=array['brainRevision','customer','memories','profileRevision','purchaseHistory']
    and r::text not like '%PRIVATE_%' and not (r->'customer' ?| array['notes','contact','email','phone']),'redacted preference projection');
  perform pg_temp.assert(pg_temp.fingerprint()=before,'successful reads do not bootstrap scrub invalidate or emit');
end $$;

-- This checks returned profile and memory against canonical values in the same SQL statement;
-- it does not claim a two-connection concurrency proof.
select pg_temp.assert(bool_and(r#>'{customer,preferredStyles}'=to_jsonb(c.preferred_styles)
  and r#>'{memories,0,value}'=m.value_json and r->>'profileRevision'=x.revision::text),
  'profile and memory match canonical same-statement observation')
from public.customers c join ambassadors_local_context.profiles x on x.customer_id=c.id
join public.agent_memories m on m.customer_id=c.id and m.status='active'
cross join lateral (select pg_temp.preview(c.id) r) p where c.id='rp-styles';

set local role anon;
do $$ begin
  begin perform public.ambassadors_local_recommendation_preview_get('northline','operator_demo','rp-styles');
  exception when insufficient_privilege then return; end;
  raise exception 'anon unexpectedly executed preview';
end $$;
reset role;
set local role authenticated;
do $$ begin
  begin perform public.ambassadors_local_recommendation_preview_get('northline','operator_demo','rp-styles');
  exception when insufficient_privilege then return; end;
  raise exception 'authenticated unexpectedly executed preview';
end $$;
reset role;

-- Toggle access mode only after fixture writes, keeping every row within this rollback.
set transaction read only;
set local role service_role;
do $$ declare before jsonb;r jsonb;begin
  perform pg_temp.assert(current_setting('transaction_read_only')='on','actual read-only transaction');
  before:=pg_temp.fingerprint();
  r:=pg_temp.preview('rp-none');
  perform pg_temp.assert(r->'memories'='[]'::jsonb and r->'brainRevision'='null'::jsonb,'service read with absent agent');
  r:=pg_temp.preview('rp-expired');
  perform pg_temp.assert(r->'memories'='[]'::jsonb and r->>'brainRevision'='19','service read omits expired active memory');
  perform pg_temp.assert(exists(select 1 from public.agent_memories where customer_id='rp-expired'
    and status='active' and value_json='["relaxed"]'::jsonb),'expired memory is not scrubbed');
  perform pg_temp.assert(not exists(select 1 from public.customer_agents where customer_id='rp-none')
    and pg_temp.fingerprint()=before,'read-only calls preserve complete state fingerprints');
end $$;
rollback;
