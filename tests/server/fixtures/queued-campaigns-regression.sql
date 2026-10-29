begin;
do $$ begin
 if current_database()<>'ambassadors_queued_campaigns_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create function pg_temp.denied(statement text,expected text,label text) returns void language plpgsql as $$ begin
 begin execute statement;exception when others then if sqlerrm=expected then return;end if;raise exception 'Wrong denial for %: %',label,sqlerrm;end;
 raise exception 'Expected denial for %',label;
end $$;
create function pg_temp.counts() returns jsonb language sql as $$ select jsonb_build_array(
 (select count(*) from ambassadors_local_queued_campaigns.campaigns),(select count(*) from ambassadors_local_queued_campaigns.members),
 (select count(*) from ambassadors_local_customer_experiences.commands),(select count(*) from public.agent_events),(select count(*) from public.customer_agents)); $$;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
 select id,'northline','Queued fixture','new','M',10000,id<>'qc-no-consent' from unnest(array['qc-a','qc-b','qc-c','qc-no-consent','qc-transactional','qc-unbound']) id;
insert into public.organizations(id,name) values('qc-other-org','Foreign fixture');
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('qc-foreign','qc-other-org','Foreign fixture','new','M',10000,true);
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
 select 'northline',id,repeat('a',64),'929933','shared_demo','active','transactional_and_proactive',1 from public.customers where id in ('qc-a','qc-b','qc-c');
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,source,message_preference) values('qc-transactional','northline','','operator_demo','transactional');
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('a',64);
create temporary table saved(label text primary key,body jsonb);
insert into saved values('receipt',public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo',' PRIVATE_QC_NAME ',array['qc-c','qc-a'],'queued-fixture-replay',false,null));
do $$ declare r jsonb;s jsonb;before jsonb;begin
 select body into r from saved where label='receipt';
 perform pg_temp.assert(r->>'name'='PRIVATE_QC_NAME' and r#>>'{recipients,0,customerId}'='qc-a' and r#>>'{recipients,1,customerId}'='qc-c','normalized audience and name');
 before:=pg_temp.counts();update public.customers set consented=false where id='qc-a';
 s:=public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','PRIVATE_QC_NAME',array['qc-a','qc-c'],'queued-fixture-replay',true,repeat('a',64));
 perform pg_temp.assert(s=r and pg_temp.counts()=before,'immutable reordered replay before current policy');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Changed',array['qc-a','qc-c'],'queued-fixture-replay',true,repeat('a',64))$q$,'CONFLICT','changed name replay');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','PRIVATE_QC_NAME',array['qc-a'],'queued-fixture-replay',true,repeat('a',64))$q$,'CONFLICT','changed audience replay');
 perform pg_temp.assert(not exists(select 1 from public.agent_events where redacted_data::text like '%PRIVATE_QC_NAME%' or summary like '%PRIVATE_QC_NAME%'),'organizational name never enters public event data');
 update public.customers set consented=true where id='qc-a';
 s:=public.ambassadors_local_queued_campaign_get('northline','operator_demo',(r->>'id')::uuid);
 perform pg_temp.assert(jsonb_array_length(s->'members')=2 and s#>>'{members,0,reasonCode}'='TRANSPORT_DISABLED','policy skips are complete members');
 perform pg_temp.denied(format('update ambassadors_local_queued_campaigns.campaigns set name=''Changed'' where id=%L::uuid',r->>'id'),'CONFLICT','immutable parent');
 perform pg_temp.denied(format('delete from ambassadors_local_queued_campaigns.members where campaign_id=%L::uuid',r->>'id'),'CONFLICT','immutable members');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('other','manager_demo','Cross org',array['qc-a'],'queued-other-org',false,null)$q$,'UNAUTHORIZED','foreign staff organization');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','maya','Customer',array['qc-a'],'queued-wrong-actor',false,null)$q$,'UNAUTHORIZED','customer actor');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo',chr(133),array['qc-a'],'queued-c1-name',false,null)$q$,'INVALID_INPUT','C1 control name');
end $$;
do $$ declare before jsonb;r jsonb;begin
 before:=pg_temp.counts();
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Invalid',array['qc-a','qc-missing'],'queued-missing-member',true,repeat('a',64))$q$,'NOT_FOUND','missing audience validates upfront');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Foreign',array['qc-a','qc-foreign'],'queued-foreign-member',true,repeat('a',64))$q$,'NOT_FOUND','cross-organization audience validates upfront');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Duplicates',array['qc-a','qc-a'],'queued-duplicate-member',false,null)$q$,'INVALID_INPUT','duplicate audience');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Oversized',array_fill('qc-a'::text,array[11]),'queued-large-member',false,null)$q$,'INVALID_INPUT','oversized audience');
 perform pg_temp.assert(pg_temp.counts()=before,'invalid audiences leave no children or events');
 perform public.ambassadors_local_customer_experience_enqueue('northline','manager_demo','qc-b','queued-fixture-active',true,repeat('a',64));
 before:=pg_temp.counts();
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Late active',array['qc-a','qc-b'],'queued-late-active',true,repeat('a',64))$q$,'CONFLICT','later active member rolls back first member');
 perform pg_temp.assert(pg_temp.counts()=before and not exists(select 1 from ambassadors_local_customer_experiences.commands where customer_id='qc-a' and state='queued'),'no partial child, bootstrap or event after late active conflict');
 r:=public.ambassadors_local_queued_campaign_enqueue('northline','operator_demo','Policy skips',array['qc-no-consent','qc-transactional','qc-unbound'],'queued-policy-skips',true,repeat('a',64));
 r:=public.ambassadors_local_queued_campaign_get('northline','manager_demo',(r->>'id')::uuid);
 perform pg_temp.assert((select array_agg(x->>'reasonCode' order by x->>'customerId') from jsonb_array_elements(r->'members') x)=array['CONSENT_REQUIRED','PROMOTIONS_DISABLED','CONTACT_UNAVAILABLE'],'three independent policy skip reasons');
end $$;
do $$ declare r jsonb;s jsonb;c uuid;oldkey text;before jsonb;begin
 select body into r from saved where label='receipt';c:=(r#>>'{recipients,0,commandId}')::uuid;
 begin delete from public.customers where id='qc-a';raise exception 'Customer deletion bypassed saved membership';exception when foreign_key_violation then null;end;
 perform pg_temp.assert(exists(select 1 from public.customers where id='qc-a'),'restrictive membership preserves customer history');
 update ambassadors_local_customer_experiences.commands set state='accepted',step='done' where id=c;
 before:=(select jsonb_agg(to_jsonb(x) order by id) from ambassadors_local_customer_experiences.commands x);
 s:=public.ambassadors_local_queued_campaign_get('northline','manager_demo',(r->>'id')::uuid);
 perform pg_temp.assert(s#>>'{members,0,state}'='accepted' and s#>'{members,0,effectiveOutcome}'='null'::jsonb,'recorded acceptance without child proof is unproven');
 perform public.ambassadors_local_queued_campaign_list('northline','manager_demo');
 perform pg_temp.assert(before=(select jsonb_agg(to_jsonb(x) order by id) from ambassadors_local_customer_experiences.commands x),'reads do not reconcile or change commands');
 update ambassadors_local_customer_experiences.commands set actor_id='operator_demo' where id=c;
 perform pg_temp.denied(format('select public.ambassadors_local_queued_campaign_get(''northline'',''manager_demo'',%L::uuid)',r->>'id'),'INTERNAL_ERROR','foreign actor membership');
 perform pg_temp.denied($q$select public.ambassadors_local_queued_campaign_list('northline','manager_demo')$q$,'INTERNAL_ERROR','corrupt selected campaign fails whole list');
 update ambassadors_local_customer_experiences.commands set actor_id='manager_demo' where id=c;
 select idempotency_key into oldkey from ambassadors_local_customer_experiences.commands where id=c;
 update ambassadors_local_customer_experiences.commands set idempotency_key='queued-wrong-derived-key' where id=c;
 perform pg_temp.denied(format('select public.ambassadors_local_queued_campaign_get(''northline'',''manager_demo'',%L::uuid)',r->>'id'),'INTERNAL_ERROR','wrong derived key');
 update ambassadors_local_customer_experiences.commands set idempotency_key=oldkey,customer_id='qc-c' where id=c;
 perform pg_temp.denied(format('select public.ambassadors_local_queued_campaign_get(''northline'',''manager_demo'',%L::uuid)',r->>'id'),'INTERNAL_ERROR','foreign customer membership');
 update ambassadors_local_customer_experiences.commands set customer_id='qc-a' where id=c;
 -- Corrupt only the disposable fixture to prove a missing member cannot shrink a read.
 alter table ambassadors_local_queued_campaigns.members disable trigger queued_campaign_immutable;
 delete from ambassadors_local_queued_campaigns.members where campaign_id=(r->>'id')::uuid and command_id=c;
 alter table ambassadors_local_queued_campaigns.members enable trigger queued_campaign_immutable;
 perform pg_temp.denied(format('select public.ambassadors_local_queued_campaign_get(''northline'',''manager_demo'',%L::uuid)',r->>'id'),'INTERNAL_ERROR','missing original member');
 insert into ambassadors_local_queued_campaigns.members values((r->>'id')::uuid,'qc-a',c);
end $$;
do $$ declare i integer;r jsonb;begin
 for i in 1..22 loop perform public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo','Bounded history',array['qc-c'],'queued-bound-'||i,false,null);end loop;
 r:=public.ambassadors_local_queued_campaign_list('northline','operator_demo');
 perform pg_temp.assert(jsonb_array_length(r->'campaigns')=20 and (r->>'total')::integer=24 and r->>'limit'='20','bounded newest list retains exact total');
 perform pg_temp.assert(not exists(select 1 from jsonb_array_elements(r->'campaigns') x where x#>>'{receipt,name}'<>'Bounded history'),'newest twenty exclude older campaigns');
 perform pg_temp.assert(exists(select 1 from pg_constraint where conrelid='ambassadors_local_queued_campaigns.campaigns'::regclass and confrelid='public.organizations'::regclass),'real organization reset FK');
 perform pg_temp.assert(not has_table_privilege('service_role','ambassadors_local_queued_campaigns.campaigns','UPDATE') and not has_table_privilege('service_role','ambassadors_local_queued_campaigns.members','DELETE'),'service only select and insert grants');
 perform pg_temp.assert((select bool_and(relrowsecurity) from pg_class where oid in('ambassadors_local_queued_campaigns.campaigns'::regclass,'ambassadors_local_queued_campaigns.members'::regclass)),'private RLS enabled');
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_queued_campaign_enqueue(text,text,text,text[],text,boolean,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_queued_campaign_list(text,text)','execute'),'private RPC ACL');
end $$;
rollback;
