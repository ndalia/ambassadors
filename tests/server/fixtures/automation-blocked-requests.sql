-- Disposable-only C40 assertions; canonical C39 helpers are loaded by the verifier.
do $$ begin
 if current_database()<>'ambassadors_blocked_requests_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create or replace function public.br_test_ack(label text,p_key text default null) returns jsonb language sql as $$
 select public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',r.id,r.version,0,
  'Reviewed original provider uncertainty.',coalesce(p_key,'br-ack-'||label)) from ambassadors_local_telegram_feedback.refreshes r where r.customer_id='fr-'||label and r.origin='fresh_request';
$$;
create or replace function public.br_test_legacy(label text) returns jsonb language sql as $$
 select public.ambassadors_local_telegram_feedback_refresh_request('northline',repeat('b',64),c.chat_hash,b.handle_hash,c.message_id,'br-legacy-'||label,
  ('x'||substr(md5('br-legacy-'||label),1,12))::bit(48)::bigint)
 from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children c on c.id=b.child_id
 where b.handle_hash=encode(public.digest(label||':one:legacy','sha256'),'hex');
$$;
create or replace function public.br_test_get(label text,p_actor text default 'manager_demo') returns jsonb language sql as $$
 select public.ambassadors_local_automation_reviews_get('northline',p_actor,'telegram_refresh',r.id)
 from ambassadors_local_telegram_feedback.refreshes r where r.customer_id='fr-'||label and r.origin='fresh_request';
$$;
create or replace function public.br_test_blocked(label text) returns uuid language plpgsql as $$ declare command uuid;begin
 perform public.fr_test_seed(label);perform public.fr_test_request(label);command:=public.fr_test_attention(label);return command;
end $$;
