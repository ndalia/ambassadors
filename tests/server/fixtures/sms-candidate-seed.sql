-- PREPARED ONLY. Insert-only fictional seed copied from the six original base INSERTs.
-- Never execute scripts/seed.sql for this gate: its reset/temporary-table behavior is not authorized here.
\set ON_ERROR_STOP on
begin;
do $$begin
 if current_database()<>'ambassadors_sms_outbox_test' or host(inet_server_addr())<>'127.0.0.1' or inet_server_port()<>54329 or session_user<>'neha' then raise exception 'EXACT_SMS_TARGET_REQUIRED';end if;
 if exists(select 1 from public.organizations) or exists(select 1 from public.customers) or exists(select 1 from public.products) or exists(select 1 from public.inventory) or exists(select 1 from public.agent_events) then raise exception 'EMPTY_INSERT_ONLY_SEED_TARGET_REQUIRED_NO_RESET';end if;
end$$;
insert into organizations(id,name) values ('northline','Northline Apparel (Demo)');
insert into customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,last_purchased,consented) values
('maya','northline','Maya Chen','loyal',array['minimal','wide-leg','classic'],array['cream','navy','black'],'M',15000,'Classic trench coat',true),
('jordan','northline','Jordan Lee','high_value',array['relaxed','technical','essentials'],array['charcoal','olive','navy'],'L',20000,'Utility overshirt',true),
('priya','northline','Priya Shah','new',array['dress','statement','tailored'],array['burgundy','red','forest'],'S',12000,null,true);
insert into campaigns(id,org_id,title,message,status) values ('fall-edit','northline','The Fall Edit','Fresh picks, personalized for you.','draft');
insert into products(id,org_id,name,category,color,tags,price_cents,is_sale) values
('denim-wide-01','northline','Wide Leg Denim','Denim','navy',array['wide-leg','classic','minimal'],8900,true),
('cardigan-cream-01','northline','Soft Knit Cardigan','Knitwear','cream',array['minimal','classic'],6800,true),
('trench-cream-01','northline','Everyday Trench','Outerwear','cream',array['classic','minimal'],12800,false),
('tee-black-01','northline','Essential Rib Tee','Basics','black',array['minimal','essentials'],3200,true),
('shirt-navy-01','northline','Poplin Button Down','Shirts','navy',array['classic','tailored'],6200,true),
('pant-olive-01','northline','Utility Trouser','Pants','olive',array['relaxed','technical'],8800,false),
('overshirt-olive-01','northline','Utility Overshirt','Outerwear','olive',array['technical','essentials'],9800,true),
('hoodie-charcoal-01','northline','Heavyweight Hoodie','Knitwear','charcoal',array['relaxed','essentials'],7400,true),
('shell-charcoal-01','northline','Lightweight Shell','Outerwear','charcoal',array['technical'],12800,true),
('polo-navy-01','northline','Textured Polo','Shirts','navy',array['essentials','classic'],5100,false),
('dress-burgundy-01','northline','Satin Midi Dress','Dresses','burgundy',array['dress','statement'],11800,true),
('dress-forest-01','northline','Wrap Dress','Dresses','forest',array['dress','tailored'],10800,true),
('blazer-red-01','northline','Tailored Blazer','Outerwear','red',array['statement','tailored'],13800,true),
('skirt-burgundy-01','northline','Pleated Midi Skirt','Skirts','burgundy',array['statement','tailored'],7800,true),
('knit-red-01','northline','Fine Knit Sweater','Knitwear','red',array['statement'],7200,true),
('denim-black-01','northline','Straight Black Jeans','Denim','black',array['minimal','classic'],8800,false),
('tank-cream-01','northline','Layering Tank','Basics','cream',array['essentials','minimal'],2900,false),
('pant-navy-01','northline','Relaxed Chino','Pants','navy',array['relaxed','classic'],7600,true),
('shirt-forest-01','northline','Silk Blend Shirt','Shirts','forest',array['tailored'],7900,true),
('knit-olive-01','northline','Merino Crewneck','Knitwear','olive',array['essentials','minimal'],9600,true),
('dress-black-01','northline','Column Dress','Dresses','black',array['dress','minimal'],10400,true),
('jacket-navy-01','northline','Modern Bomber','Outerwear','navy',array['relaxed','technical'],14900,true),
('short-charcoal-01','northline','Utility Short','Shorts','charcoal',array['technical','relaxed'],4900,true),
('shirt-cream-01','northline','Linen Resort Shirt','Shirts','cream',array['relaxed','classic'],6900,false),
('pant-black-01','northline','Pleated Black Pant','Pants','black',array['tailored','minimal'],9100,true),
('top-burgundy-01','northline','One Shoulder Top','Tops','burgundy',array['statement','dress'],5800,true),
('vest-olive-01','northline','Quilted Vest','Outerwear','olive',array['technical','essentials'],9200,false),
('tee-navy-01','northline','Heavyweight Crew Tee','Basics','navy',array['essentials'],3500,true),
('skirt-black-01','northline','Satin Slip Skirt','Skirts','black',array['dress','minimal'],6400,true),
('coat-forest-01','northline','Long Wool Coat','Outerwear','forest',array['statement','tailored'],18900,false);
insert into inventory(id,org_id,product_id,location_id,qty)
select 'online-'||id,'northline',id,'ONLINE',case when id='denim-wide-01' then 0 else 12 end from products;
insert into inventory(id,org_id,product_id,location_id,qty)
select 'sf-'||id,'northline',id,'SF-STORE',case when id='denim-wide-01' then 3 else 5 end from products;
commit;
