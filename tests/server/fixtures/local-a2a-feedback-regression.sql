-- Run only in the harness-owned disposable DB; every path uses canonical SQL.
create function c29_test.assert(p_ok boolean,p_message text) returns void language plpgsql as $$ begin
  if p_ok is distinct from true then raise exception '%',p_message;end if;
end $$;
create function c29_test.assert_acl() returns void language plpgsql as $$ begin
  perform c29_test.assert(has_function_privilege('service_role','public.ambassadors_local_a2a_feedback_get(text,text)','execute'),'service role cannot read feedback');
  perform c29_test.assert(not has_function_privilege('anon','public.ambassadors_local_a2a_feedback_get(text,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_a2a_feedback_get(text,text)','execute'),'feedback read exposed');
  perform c29_test.assert(not has_function_privilege('anon','public.ambassadors_a2a_proposals_valid(text,text,jsonb,jsonb)','execute') and not has_function_privilege('authenticated','public.ambassadors_a2a_proposals_valid(text,text,jsonb,jsonb)','execute'),'validator exposed');
end $$;
select c29_test.assert_acl();
begin;
set local role service_role;
do $$ declare w jsonb;begin
  w:=public.ambassadors_local_a2a_feedback_get('northline','maya');
  if w->>'customerId'<>'maya' or w->'feedback' is null or w->'revision' is null then raise exception 'workspace missing';end if;
  begin perform public.ambassadors_local_a2a_feedback_get('other','maya');raise exception 'FOREIGN_READ';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_a2a_feedback_get('northline','absent');raise exception 'UNKNOWN_READ';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_a2a_feedback_get('northline',null);raise exception 'NULL_READ';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
end $$;
rollback;
begin;
update public.customers set consented=false where id='priya';
do $$ begin begin perform public.ambassadors_local_a2a_feedback_get('northline','priya');raise exception 'REVOKED_READ';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;end $$;
rollback;
-- Canonical shape, money, stock, uniqueness and empty-array invariants.
do $$ declare inp jsonb:='{"budgetCents":15000,"preferredStyles":["minimal"]}';
  good jsonb:='{"proposals":[{"productId":"tee-black-01","priceCents":3200,"rationale":"Within budget and available."}],"requiresCustomerApproval":true,"simulated":true}';
  bad jsonb;begin
  perform c29_test.assert(public.ambassadors_a2a_proposals_valid('northline','maya',inp,good),'valid proposal rejected');
  perform c29_test.assert(public.ambassadors_a2a_proposals_valid('northline','maya',inp,jsonb_set(good,'{proposals}','[]')),'empty proposals rejected');
  foreach bad in array array[
    'null'::jsonb,'[]'::jsonb,good||'{"extra":true}',good||'{"requiresCustomerApproval":false}',good||'{"simulated":false}',
    jsonb_set(good,'{proposals}','null'),jsonb_set(good,'{proposals}','{}'),
    jsonb_set(good,'{proposals,0}','null'),jsonb_set(good,'{proposals,0}',good#>'{proposals,0}'||'{"extra":1}'),
    jsonb_set(good,'{proposals,0,productId}','null'),jsonb_set(good,'{proposals,0,productId}','""'),
    jsonb_set(good,'{proposals,0,productId}',to_jsonb(repeat('x',101))),jsonb_set(good,'{proposals,0,productId}','"absent"'),
    jsonb_set(good,'{proposals,0,priceCents}','"3200"'),jsonb_set(good,'{proposals,0,priceCents}','0'),jsonb_set(good,'{proposals,0,priceCents}','3201'),
    jsonb_set(good,'{proposals,0,priceCents}','100000000'),jsonb_set(good,'{proposals,0,priceCents}','3.2'),
    jsonb_set(good,'{proposals,0,rationale}','null'),jsonb_set(good,'{proposals,0,rationale}','""'),jsonb_set(good,'{proposals,0,rationale}',to_jsonb(repeat('x',301))),
    jsonb_set(good,'{proposals}',(good->'proposals')||(good->'proposals')),
    jsonb_set(good,'{proposals}',(good->'proposals')||(good->'proposals')||(good->'proposals')||(good->'proposals'))
  ] loop
    perform c29_test.assert(not public.ambassadors_a2a_proposals_valid('northline','maya',inp,bad),'invalid proposal accepted: '||bad::text);
  end loop;
  perform c29_test.assert(not public.ambassadors_a2a_proposals_valid('northline','maya','{"budgetCents":3000,"preferredStyles":["minimal"]}',good),'request budget bypass');
  perform c29_test.assert(not public.ambassadors_a2a_proposals_valid('northline','maya','{"budgetCents":16000,"preferredStyles":["minimal"]}',good),'profile budget bypass');
  perform c29_test.assert(not public.ambassadors_a2a_proposals_valid('other','maya',inp,good),'org bypass');
end $$;
begin;
update public.inventory set qty=0 where product_id='tee-black-01';
select c29_test.assert(not public.ambassadors_a2a_proposals_valid('northline','maya','{"budgetCents":15000,"preferredStyles":["minimal"]}',
 '{"proposals":[{"productId":"tee-black-01","priceCents":3200,"rationale":"Fit"}],"requiresCustomerApproval":true,"simulated":true}'),'stock bypass');
rollback;
-- A foreign customer's exact negative vote cannot suppress Maya's product.
select public.ambassadors_local_recommendation_feedback_set('northline','jordan','tee-black-01','not_for_me',0,'c29-other-customer');
do $$ declare c jsonb;done jsonb;replay jsonb;fp text;input jsonb:='{"intent":"recommend_and_prepare_cart","budgetCents":15000,"preferredStyles":["minimal"]}';begin
  c:=c29_test.claim('c29-terminal');
  select request_fingerprint into fp from public.a2a_task_messages where message_id_hash=c->>'messageIdHash';
  done:=public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',c->>'messageIdHash',c->'task'->>'id',(c->>'version')::bigint,c->>'leaseToken',(c->>'leaseFence')::bigint,'proposals_ready',
    '{"proposals":[{"productId":"tee-black-01","priceCents":3200,"rationale":"Fit"}],"requiresCustomerApproval":true,"simulated":true}');
  perform public.ambassadors_local_recommendation_feedback_set('northline','maya','tee-black-01','not_for_me',(select revision from ambassadors_local_feedback.revisions where customer_id='maya'),'c29-after-terminal');
  replay:=public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',c->>'messageIdHash','sync',input,null,null,null,60);
  perform c29_test.assert(replay->>'claimState'='replay' and replay->'task'=done->'task','terminal replay changed');
  perform c29_test.assert(fp=(select request_fingerprint from public.a2a_task_messages where message_id_hash=c->>'messageIdHash'),'feedback changed fingerprint');
  begin perform public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',c->>'messageIdHash','sync',jsonb_set(input,'{budgetCents}','14000'),null,null,null,60);raise exception 'FINGERPRINT_BYPASS';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
end $$;
-- All excluded products still allow an empty canonical terminal result.
do $$ declare c jsonb;done jsonb;begin
  c:=c29_test.claim('c29-empty');
  done:=public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',c->>'messageIdHash',c->'task'->>'id',(c->>'version')::bigint,c->>'leaseToken',(c->>'leaseFence')::bigint,'proposals_ready',
    '{"proposals":[],"requiresCustomerApproval":true,"simulated":true}');
  perform c29_test.assert(done->>'checkpointStep'='proposals_ready','empty canonical result failed');
end $$;
-- Checkpointed pause and continuation retain the same exact-negative enforcement.
do $$ declare c jsonb;paused jsonb;continued jsonb;inp jsonb:='{"intent":"recommend_and_prepare_cart","budgetCents":15000,"preferredStyles":["minimal"]}';begin
  c:=public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',repeat('c',64),'checkpointed',inp,null,null,null,60);
  paused:=public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',repeat('c',64),c->'task'->>'id',(c->>'version')::bigint,c->>'leaseToken',(c->>'leaseFence')::bigint,'profile_loaded',null);
  continued:=public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',repeat('d',64),'checkpointed',inp,paused->'task'->>'id',paused->'task'->>'contextId',(paused->>'version')::bigint,60);
  begin
    perform public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',repeat('d',64),continued->'task'->>'id',(continued->>'version')::bigint,continued->>'leaseToken',(continued->>'leaseFence')::bigint,'proposals_ready',
      '{"proposals":[{"productId":"tee-black-01","priceCents":3200,"rationale":"Fit"}],"requiresCustomerApproval":true,"simulated":true}');
    raise exception 'CHECKPOINTED_BYPASS';
  exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
end $$;
