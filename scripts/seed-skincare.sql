-- Run after scripts/seed.sql, only inside the isolated skincare scenario.
begin;
do $$ begin
 if current_database()<>'ambassadors_skincare_demo' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
  or inet_server_port() is distinct from 54329 then raise exception 'Skincare seed requires its dedicated loopback database';end if;
end $$;
update public.organizations set name='Dew Edit (Fictional Demo)' where id='northline';
delete from public.inventory where org_id='northline';
delete from public.products where org_id='northline';
delete from public.campaigns where org_id='northline';
insert into public.campaigns(id,org_id,title,message,status) values('dew-drop','northline','The Dew Drop','A new lip essential, selected around your routine.','draft');
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale,beauty) values
('dew-lip-drop','northline','Cushion Lip Veil','Lip care','clear',array['lip-care','hydration'],2400,false,
 jsonb_build_object('routineStep','lip','benefits',jsonb_build_array('lip-care','hydration'),'features',jsonb_build_array('fragrance-free','glossy'),'launch',jsonb_build_object('campaignId','dew-drop','earlyAccessAt',clock_timestamp()-interval '1 hour','publicReleaseAt',clock_timestamp()+interval '3 days'))),
('dew-cleanser','northline','Soft Reset Cleanser','Cleanser','clear',array['cleanse','simple-routine'],2800,false,'{"routineStep":"cleanse","benefits":["cleanse","simple-routine"],"features":["fragrance-free","lightweight"]}'),
('dew-essence','northline','Daily Dew Essence','Essence','clear',array['hydration','glow'],3200,false,'{"routineStep":"essence","benefits":["hydration","glow"],"features":["lightweight","fragrance-free"]}'),
('dew-moisturizer','northline','Cloud Comfort Cream','Moisturizer','clear',array['hydration','comfort'],3400,false,'{"routineStep":"moisturize","benefits":["hydration","comfort"],"features":["rich","fragrance-free"]}'),
('dew-lip-clear','northline','Everyday Lip Veil','Lip care','clear',array['lip-care','simple-routine'],1800,false,'{"routineStep":"lip","benefits":["lip-care","simple-routine"],"features":["fragrance-free","glossy"]}'),
('dew-lip-rose','northline','Rose Lip Veil','Lip care','rose',array['lip-care','glow'],2000,false,'{"routineStep":"lip","benefits":["lip-care","glow"],"features":["tinted","glossy"]}'),
('dew-travel-cleanser','northline','Soft Reset Travel','Travel','clear',array['cleanse','travel'],1400,false,'{"routineStep":"travel","benefits":["cleanse","travel"],"features":["lightweight","fragrance-free"]}'),
('dew-travel-moisturizer','northline','Cloud Comfort Travel','Travel','clear',array['hydration','travel'],1600,false,'{"routineStep":"travel","benefits":["hydration","travel"],"features":["rich","fragrance-free"]}');
update public.customers set preferred_styles='{}',preferred_colors='{}',size='N/A',budget_cents=8000,
 last_purchased=case id when 'maya' then 'Cloud Comfort Cream' when 'jordan' then 'Soft Reset Cleanser' else null end,
 segment=case id when 'maya' then 'loyal' when 'jordan' then 'high_value' else 'new' end,
 beauty=jsonb_build_object('routineInterests',case id when 'maya' then jsonb_build_array('lip-care','hydration') when 'jordan' then jsonb_build_array('cleanse','simple-routine') else jsonb_build_array('glow','hydration') end,
 'productPreferences',case id when 'maya' then jsonb_build_array('fragrance-free','glossy') when 'jordan' then jsonb_build_array('lightweight') else jsonb_build_array('tinted','lightweight') end,
 'vipEarlyAccess',id='maya','source','seeded_customer_confirmation','updatedAt',clock_timestamp()) where org_id='northline';
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented,beauty)
select 'customer-00000000-0000-4000-8000-'||lpad(n::text,12,'0'),'northline',name,segment,'{}','{}','N/A',budget,true,
 jsonb_build_object('routineInterests',interests,'productPreferences',preferences,'vipEarlyAccess',vip,'source','seeded_customer_confirmation','updatedAt',clock_timestamp())
from (values
 (4,'Noor Ali','loyal',7500,true,'["lip-care","hydration"]'::jsonb,'["fragrance-free","glossy"]'::jsonb),
 (5,'Sam Rivera','loyal',6500,true,'["hydration","comfort"]'::jsonb,'["rich"]'::jsonb),
 (6,'Alex Morgan','loyal',9000,true,'["lip-care","glow"]'::jsonb,'["tinted","glossy"]'::jsonb),
 (7,'Ellis Park','high_value',5500,false,'["travel","cleanse"]'::jsonb,'["lightweight"]'::jsonb),
 (8,'Riley Scott','high_value',6000,false,'["hydration","comfort"]'::jsonb,'["fragrance-free"]'::jsonb),
 (9,'Casey James','high_value',4500,false,'["simple-routine","lip-care"]'::jsonb,'["fragrance-free"]'::jsonb),
 (10,'Jamie Brooks','new',3500,false,'["glow","hydration"]'::jsonb,'["lightweight"]'::jsonb),
 (11,'Drew Kim','new',3000,false,'["travel","cleanse"]'::jsonb,'["fragrance-free"]'::jsonb),
 (12,'Morgan Lane','new',4000,false,'["lip-care","glow"]'::jsonb,'["tinted"]'::jsonb)
) as seeds(n,name,segment,budget,vip,interests,preferences);
insert into public.inventory(id,org_id,product_id,location_id,qty)
 select 'online-'||id,'northline',id,'ONLINE',case when id='dew-lip-drop' then 0 else 30 end from public.products where org_id='northline';
insert into public.inventory(id,org_id,product_id,location_id,qty)
 select 'sf-'||id,'northline',id,'SF-STORE',12 from public.products where org_id='northline';
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
 select id,org_id,case id when 'maya' then 'Enjoys a simple daily routine and early access to new lip products.' when 'jordan' then 'Prefers lightweight essentials. A recent order is the support demonstration.' when 'priya' then 'Exploring a glow-focused routine. Prefers lightweight textures and tinted lip care.' else 'Fictional audience profile with explicitly seeded preferences.' end,
 1,'seeded_customer_confirmation','proactive' from public.customers where org_id='northline'
 on conflict(customer_id) do update set notes=excluded.notes,source=excluded.source,message_preference=excluded.message_preference;
-- Real canonical simulated purchases establish history and receipt-backed support context.
do $$ declare approval jsonb;result jsonb;item record;begin
 for item in select * from (values('maya','dew-moisturizer',3400),('jordan','dew-cleanser',2800)) v(customer_id,product_id,price) loop
  approval:=public.ambassadors_consent('northline',item.customer_id,jsonb_build_object('customerId',item.customer_id,'productId',item.product_id,'maxPriceCents',item.price,'idempotencyKey','skincare-seed-consent-'||item.customer_id));
  result:=public.ambassadors_order('northline',item.customer_id,jsonb_build_object('customerId',item.customer_id,'productId',item.product_id,'qty',1,'authorizationToken',approval->>'authorizationToken','idempotencyKey','skincare-seed-order-'||item.customer_id),false);
  if result->'run'->>'state'<>'completed' then raise exception 'Skincare seed purchase did not complete';end if;
 end loop;
end $$;
insert into ambassadors_skincare.scenario(org_id,campaign_id,started_at) values('northline','dew-drop',clock_timestamp())
 on conflict(org_id) do update set campaign_id=excluded.campaign_id,started_at=excluded.started_at;
commit;
