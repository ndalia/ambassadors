import type { Campaign, Customer, DashboardMetrics, HumanCase, Playbook, Product } from '@/contracts';
export const customers: Customer[] = [
 { id:'maya', name:'Maya Chen', segment:'loyal', preferredStyles:['minimal','wide-leg','classic'], preferredColors:['cream','navy','black'], size:'M', budgetCents:15000, lastPurchased:'Classic trench coat', consented:true },
 { id:'jordan', name:'Jordan Lee', segment:'high_value', preferredStyles:['relaxed','technical','essentials'], preferredColors:['charcoal','olive','navy'], size:'L', budgetCents:20000, lastPurchased:'Utility overshirt', consented:true },
 { id:'priya', name:'Priya Shah', segment:'new', preferredStyles:['dress','statement','tailored'], preferredColors:['burgundy','red','forest'], size:'S', budgetCents:12000, consented:true },
];
const rawProducts:[string,string,string,string,string[],number,boolean][] = [
 ['denim-wide-01','Wide Leg Denim','Denim','navy',['wide-leg','classic','minimal'],8900,true],
 ['cardigan-cream-01','Soft Knit Cardigan','Knitwear','cream',['minimal','classic'],6800,true],
 ['trench-cream-01','Everyday Trench','Outerwear','cream',['classic','minimal'],12800,false],
 ['tee-black-01','Essential Rib Tee','Basics','black',['minimal','essentials'],3200,true],
 ['shirt-navy-01','Poplin Button Down','Shirts','navy',['classic','tailored'],6200,true],
 ['pant-olive-01','Utility Trouser','Pants','olive',['relaxed','technical'],8800,false],
 ['overshirt-olive-01','Utility Overshirt','Outerwear','olive',['technical','essentials'],9800,true],
 ['hoodie-charcoal-01','Heavyweight Hoodie','Knitwear','charcoal',['relaxed','essentials'],7400,true],
 ['shell-charcoal-01','Lightweight Shell','Outerwear','charcoal',['technical'],12800,true],
 ['polo-navy-01','Textured Polo','Shirts','navy',['essentials','classic'],5100,false],
 ['dress-burgundy-01','Satin Midi Dress','Dresses','burgundy',['dress','statement'],11800,true],
 ['dress-forest-01','Wrap Dress','Dresses','forest',['dress','tailored'],10800,true],
 ['blazer-red-01','Tailored Blazer','Outerwear','red',['statement','tailored'],13800,true],
 ['skirt-burgundy-01','Pleated Midi Skirt','Skirts','burgundy',['statement','tailored'],7800,true],
 ['knit-red-01','Fine Knit Sweater','Knitwear','red',['statement'],7200,true],
 ['denim-black-01','Straight Black Jeans','Denim','black',['minimal','classic'],8800,false],
 ['tank-cream-01','Layering Tank','Basics','cream',['essentials','minimal'],2900,false],
 ['pant-navy-01','Relaxed Chino','Pants','navy',['relaxed','classic'],7600,true],
 ['shirt-forest-01','Silk Blend Shirt','Shirts','forest',['tailored'],7900,true],
 ['knit-olive-01','Merino Crewneck','Knitwear','olive',['essentials','minimal'],9600,true],
 ['dress-black-01','Column Dress','Dresses','black',['dress','minimal'],10400,true],
 ['jacket-navy-01','Modern Bomber','Outerwear','navy',['relaxed','technical'],14900,true],
 ['short-charcoal-01','Utility Short','Shorts','charcoal',['technical','relaxed'],4900,true],
 ['shirt-cream-01','Linen Resort Shirt','Shirts','cream',['relaxed','classic'],6900,false],
 ['pant-black-01','Pleated Black Pant','Pants','black',['tailored','minimal'],9100,true],
 ['top-burgundy-01','One Shoulder Top','Tops','burgundy',['statement','dress'],5800,true],
 ['vest-olive-01','Quilted Vest','Outerwear','olive',['technical','essentials'],9200,false],
 ['tee-navy-01','Heavyweight Crew Tee','Basics','navy',['essentials'],3500,true],
 ['skirt-black-01','Satin Slip Skirt','Skirts','black',['dress','minimal'],6400,true],
 ['coat-forest-01','Long Wool Coat','Outerwear','forest',['statement','tailored'],18900,false],
];
export const products: Product[] = rawProducts.map(([id,name,category,color,tags,priceCents,isSale]) => ({id,name,category,color,tags,priceCents,isSale,imageHint:`${color} ${category}`}));
export const campaign: Campaign = { id:'fall-edit', title:'The Fall Edit', message:'Fresh picks, personalized for you.', status:'draft' };
export const seededMetrics: DashboardMetrics = { totalRequests:28, completedOutcomes:21, orders:11, escalations:7, operatorMinutes:78, automatedPlaybookReuses:2, a2aRequests:3, topFailureCodes:[{code:'STORE_FULFILLMENT_RULE_MISSING', count:4},{code:'CONSENT_REQUIRED',count:2},{code:'INSUFFICIENT_STOCK',count:1}], dataMode:'seeded' };
export const sampleCases:HumanCase[] = [{id:'case-demo-1',runId:'run-demo-1',customerId:'maya',failureCode:'STORE_FULFILLMENT_RULE_MISSING',state:'pending',productId:'denim-wide-01',summary:'Online stock unavailable; SF store has 3 units but fulfillment rule is not active.',locationSuggestion:'SF-STORE'}];
export const samplePlaybooks:Playbook[]=[{id:'pb-demo-1',code:'TRANSFER_FROM_STORE_UNDER_LIMIT',status:'proposed',description:'Fulfill from store under approved limit when online stock is unavailable.',constraints:{maxOrderValueCents:10000,storeStockGte:1,customerConsentRequired:true},sourceCaseId:'case-demo-1',enabled:false}];
