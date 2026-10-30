-- Helpers are installed only in the verifier-owned disposable database.
do $$begin if current_database()<>'ambassadors_empty_recommendations_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;end $$;
create or replace function public.er_test_prepare(label text) returns jsonb language plpgsql as $$
declare customer text:='fr-'||label;requested jsonb;claim jsonb;t jsonb;lease_owner uuid:=gen_random_uuid();begin
 perform public.fr_test_seed(label);
 update public.customers set budget_cents=3200 where id=customer;
 perform public.fr_test_assert((select count(*)=1 from public.products p where p.org_id='northline' and p.price_cents<=3200
   and exists(select 1 from public.inventory i where i.product_id=p.id and i.qty>0)),'exactly one eligible product before feedback');
 perform public.ambassadors_local_recommendation_feedback_set('northline',customer,'tee-black-01','not_for_me',0,'empty-vote-'||label);
 perform public.fr_test_assert(not exists(select 1 from public.products p where p.org_id='northline' and p.price_cents<=3200
   and exists(select 1 from public.inventory i where i.product_id=p.id and i.qty>0)
   and not exists(select 1 from ambassadors_local_feedback.votes v where v.customer_id=customer and v.product_id=p.id and v.value='not_for_me')),'not_for_me excludes the last eligible product');
 requested:=public.fr_test_request(label);
 update ambassadors_local_telegram_feedback.refreshes set created_at='1990-01-01' where id=(requested->'command'->>'id')::uuid;
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(lease_owner);
 perform public.fr_test_assert(claim->'command'->>'id'=requested->'command'->>'id','exact clean request claimed');
 t:=public.ambassadors_create_agent_task('northline',customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',claim->>'taskKey'));
 t:=public.ambassadors_advance_agent_task('northline',customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','running',
   'checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey','empty-running-'||label));
 t:=public.ambassadors_advance_agent_task('northline',customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','input_required',
   'checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
     'proposals',jsonb_build_object('proposals','[]'::jsonb,'requiresCustomerApproval',true,'simulated',true)),'idempotencyKey','empty-ready-'||label));
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint((requested->'command'->>'id')::uuid,lease_owner,(claim->>'fence')::bigint,jsonb_build_object('taskId',t->>'id','taskVersion',t->'version'));
 return jsonb_build_object('id',requested->'command'->>'id','owner',lease_owner,'fence',claim->'fence','taskId',t->>'id','customerId',customer);
end $$;
