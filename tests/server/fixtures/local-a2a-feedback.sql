-- Only installed by the disposable C29 harness after canonical migrations and seed.
create schema c29_test;
create function c29_test.claim(p_key text) returns jsonb language plpgsql as $$
declare c jsonb;h text;begin
  h:=encode(public.digest(p_key,'sha256'),'hex');
  c:=public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',h,'sync',
    '{"intent":"recommend_and_prepare_cart","budgetCents":15000,"preferredStyles":["minimal"]}',null,null,null,60);
  return public.ambassadors_a2a_checkpoint_advance('northline','maya','personal_agent_demo',h,c->'task'->>'id',
    (c->>'version')::bigint,c->>'leaseToken',(c->>'leaseFence')::bigint,'profile_loaded',null);
end $$;
