// Synthetic, provider-free 10,000-customer benchmark. It only uses the
// explicitly named disposable database and never reads hosted credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.includes('--confirm-disposable-db=ambassadors_capacity_test'), 'Explicit disposable database confirmation is required.');
for (const prefix of ['--confirm-disposable-db=', '--duration-seconds=', '--concurrency=']) assert.ok(args.filter(value => value.startsWith(prefix)).length <= 1, 'Duplicate benchmark option.');
assert.ok(args.every(value => ['--confirm-disposable-db=', '--duration-seconds=', '--concurrency='].some(prefix => value.startsWith(prefix))), 'Unknown benchmark option.');
const database = args.find(v => v.startsWith('--confirm-disposable-db='))?.slice(24);
const duration = Number(args.find(v => v.startsWith('--duration-seconds='))?.slice(19) ?? 30);
const concurrency = Number(args.find(v => v.startsWith('--concurrency='))?.slice(14) ?? 50);
assert.equal(process.versions.node.split('.')[0], '24', 'Capacity benchmark requires Node 24.');
assert.equal(database, 'ambassadors_capacity_test', 'Use --confirm-disposable-db=ambassadors_capacity_test.');
assert.ok(Number.isInteger(duration) && duration >= 1 && duration <= 1800, 'Duration must be 1..1800 seconds.');
assert.ok(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 50, 'Concurrency must be 1..50.');
assert.equal(process.env.SUPABASE_URL ?? '', '', 'Hosted Supabase URL is forbidden in this benchmark.');
assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '', '', 'Hosted Supabase credentials are forbidden in this benchmark.');

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG'))), PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '5', PGGSSENCMODE: 'disable' };
for (const key of Object.keys(env)) if (key.startsWith('SUPABASE_')) delete env[key];
const psqlArgs = ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const sql = (input, target = database) => execFileSync('psql', psqlArgs, { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 120000 }).trim();
const migrationNames = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
const migrationSql = migrationNames.map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n');
const readIndexMigration = migrationNames.find(name => name.endsWith('_bounded_staff_read_indexes.sql'));
assert.ok(readIndexMigration, 'The managed bounded-read index migration is required.');
const baselineMigrationSql = migrationNames.filter(name => name !== readIndexMigration).map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n');
const fixtureSql = `create extension if not exists pgcrypto; create schema if not exists auth; create table if not exists auth.users(id uuid primary key,email text); create table if not exists auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz); ${baselineMigrationSql}`;
const hash = value => createHash('sha256').update(value).digest('hex');

function exists() { return sql(`select exists(select 1 from pg_database where datname='${database}');`, 'postgres') === 't'; }
function stats() {
  return JSON.parse(sql("select json_build_object('databaseSizeBytes',pg_database_size(current_database()),'activeConnections',(select count(*) from pg_stat_activity where datname=current_database()),'workerConnections',(select count(*) from pg_stat_activity where datname=current_database() and application_name like 'ambassadors-capacity-worker-%'),'cacheHitRatio',(select round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) from pg_stat_database where datname=current_database()));"));
}

const seedSql = `
    insert into organizations(id,name) values('northline','Northline synthetic capacity fixture');
    insert into products(id,org_id,name,category,color,tags,price_cents,is_sale) select 'bench-product-'||lpad(i::text,3,'0'),'northline','Synthetic product '||i,'tops',case when i%2=0 then 'navy' else 'cream' end,array['capacity'],5000+i*100,false from generate_series(1,20)i;
    insert into inventory(id,org_id,product_id,location_id,qty) select 'bench-stock-'||id,'northline',id,'SF-STORE',10000 from products where org_id='northline';
    insert into customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented,created_at) select 'bench-customer-'||lpad(i::text,5,'0'),'northline',case when i%10=0 then 'Maya ' when i%10=1 then 'Jordan ' else 'Priya ' end||lpad(i::text,5,'0'),case when i%3=0 then 'high_value' when i%3=1 then 'loyal' else 'new' end,array['capacity'],array[case when i%2=0 then 'navy' else 'cream' end],case when i%3=0 then 'M' else 'L' end,15000+(i%5)*1000,true,timestamptz '2026-11-01T00:00:00Z'-(i%90||' days')::interval from generate_series(1,10000)i;
    insert into agent_runs(id,org_id,customer_id,task,initiator,state,created_at,updated_at) select md5('bench-run-'||id)::uuid,'northline',id,'Synthetic capacity task','brand_agent',case when row_number() over(order by id)%5=0 then 'needs_human' else 'completed' end,created_at,created_at from customers where org_id='northline';
    insert into orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,fulfillment_location,status,simulated,idempotency_key,created_at) select md5('bench-order-'||r.customer_id)::uuid,'northline',r.customer_id,'bench-product-'||lpad(((row_number() over(order by r.customer_id)-1)%20+1)::text,3,'0'),r.id,1,5000,5000,'SF-STORE','simulated_completed',true,'bench-order-'||r.customer_id,r.created_at from agent_runs r where r.org_id='northline';
    insert into human_cases(id,org_id,run_id,customer_id,product_id,failure_code,state,summary,location_suggestion,created_at) select md5('bench-case-'||r.customer_id)::uuid,'northline',r.id,r.customer_id,'bench-product-'||lpad(((row_number() over(order by r.customer_id)-1)%20+1)::text,3,'0'),case when row_number() over(order by r.customer_id)%2=0 then 'STOCK_EXHAUSTED' else 'STORE_FULFILLMENT_RULE_MISSING' end,case when row_number() over(order by r.customer_id)%3=0 then 'resolved' else 'pending' end,'Synthetic fulfillment exception for '||r.customer_id,'SF-STORE',r.created_at from agent_runs r where r.org_id='northline' and right(r.customer_id,1)::int%4=0;
    insert into playbooks(id,org_id,code,description,source_case_id,status,conditions,action_spec,requires_customer_consent,revision) select md5('bench-playbook-'||id)::uuid,'northline','bench-playbook-'||row_number() over(order by id),'Synthetic bounded procedure',id,case when row_number() over(order by id)%3=0 then 'approved' else 'proposed' end,'{"source":"capacity"}'::jsonb,'{"action":"review"}'::jsonb,true,1 from human_cases where org_id='northline' limit 1000;
    insert into agent_events(id,org_id,run_id,event_type,actor_type,status,summary,created_at) select md5('bench-event-'||r.id||'-'||e)::uuid,'northline',r.id,'recommendation_ranked','brand_agent','ok','Synthetic capacity event',r.created_at+(e||' minutes')::interval from agent_runs r cross join generate_series(1,5)e where r.org_id='northline';
    analyze customers; analyze agent_runs; analyze orders; analyze human_cases; analyze playbooks; analyze agent_events;
`;
function seed() { sql(seedSql); }
function applyReadIndexMigration() { sql(`begin;
    ${readFileSync(`${root}/supabase/migrations/${readIndexMigration}`, 'utf8')}
    analyze customers; analyze agent_runs; analyze orders; analyze human_cases; analyze playbooks; analyze agent_events;
  commit;`);
}

function plans() {
  const queries = {
    customerPrefix: "explain (analyze,buffers,format json) select id,name from customers where org_id='northline' and name ilike 'Maya%' order by id limit 21",
    customerCount: "explain (analyze,buffers,format json) select count(*) from customers where org_id='northline' and name ilike 'Maya%'",
    customerDetail: "explain (analyze,buffers,format json) select c.id,c.name,o.id,o.status,o.total_cents from customers c left join orders o on o.org_id=c.org_id and o.customer_id=c.id where c.org_id='northline' and c.id='bench-customer-00010' order by o.created_at desc limit 20",
    casePage: "explain (analyze,buffers,format json) select id,customer_id,state,summary from human_cases where org_id='northline' and state='pending' order by id limit 21",
    playbookPage: "explain (analyze,buffers,format json) select id,source_case_id,status from playbooks where org_id='northline' and status='proposed' order by id limit 21",
    eventHistory: "explain (analyze,buffers,format json) select id,event_type,summary,created_at from agent_events where org_id='northline' and run_id=(select id from agent_runs where customer_id='bench-customer-00010') order by created_at,id limit 20",
  };
  return Object.fromEntries(Object.entries(queries).map(([name, query]) => [name, JSON.parse(sql(query))[0]]));
}

function workerSql(id) {
  return `create temporary table capacity_latencies(kind text,ms double precision);
    do $$ declare started timestamptz:=clock_timestamp(); qstarted timestamptz; kind text; elapsed double precision; i integer:=0; selected integer; prefix text; case_status text; playbook_status text;
    begin perform setseed(${((id%97)+1)/100}); while clock_timestamp()<started+interval '${duration} seconds' loop i:=i+1;
      for j in 1..10 loop kind:=case when (i+j)%5=0 then 'customer_prefix' when (i+j)%5=1 then 'customer_detail' when (i+j)%5=2 then 'case_page' when (i+j)%5=3 then 'playbook_page' else 'event_history' end; selected:=1+floor(random()*10000); prefix:=case when random()<0.5 then 'Maya%' else 'Jordan%' end; case_status:=case when random()<0.7 then 'pending' else 'resolved' end; playbook_status:=case when random()<0.6 then 'proposed' else 'approved' end; qstarted:=clock_timestamp();
      if kind='customer_prefix' then perform 1 from customers where org_id='northline' and name ilike prefix order by id limit 21;
      elsif kind='customer_detail' then perform 1 from customers c left join orders o on o.org_id=c.org_id and o.customer_id=c.id where c.org_id='northline' and c.id='bench-customer-'||lpad(selected::text,5,'0') order by o.created_at desc limit 20;
      elsif kind='case_page' then perform 1 from human_cases where org_id='northline' and state=case_status order by id limit 21;
      elsif kind='playbook_page' then perform 1 from playbooks where org_id='northline' and status=playbook_status order by id limit 21;
      else perform 1 from agent_events where org_id='northline' and run_id=md5('bench-run-bench-customer-'||lpad(selected::text,5,'0'))::uuid order by created_at,id limit 20; end if;
      elapsed:=extract(epoch from(clock_timestamp()-qstarted))*1000; insert into capacity_latencies values(kind,elapsed); end loop; end loop; end $$;
    select json_build_object('worker',${id},'samples',(select count(*) from capacity_latencies),'p50Ms',(select percentile_cont(.5) within group(order by ms) from capacity_latencies),'p95Ms',(select percentile_cont(.95) within group(order by ms) from capacity_latencies),'p99Ms',(select percentile_cont(.99) within group(order by ms) from capacity_latencies),'maxMs',(select max(ms) from capacity_latencies),'byKind',(select coalesce(json_object_agg(kind,stats),'{}'::json) from(select kind,json_build_object('samples',count(*),'p50Ms',percentile_cont(.5) within group(order by ms),'p99Ms',percentile_cont(.99) within group(order by ms),'maxMs',max(ms),'p95Ms',percentile_cont(.95) within group(order by ms))stats from capacity_latencies group by kind)s));`;
}

function runWorker(id) {
  return new Promise((resolve,reject) => {
    const child=spawn('psql',psqlArgs,{env:{...env,PGAPPNAME:`ambassadors-capacity-worker-${id}`},stdio:['pipe','pipe','pipe']}); let out=''; let err='';
    child.stdout.on('data',v=>{out+=v}); child.stderr.on('data',v=>{err+=v}); child.on('error',reject); child.on('close',code=>{if(code!==0)return reject(new Error(`Worker ${id} failed: ${err.slice(0,1000)}`)); try{resolve(JSON.parse(out.trim().split('\n').at(-1)))}catch{reject(new Error(`Worker ${id} returned invalid JSON: ${out.slice(-500)}`))}}); child.stdin.end(workerSql(id));
  });
}

function runObserver() {
  return new Promise((resolve,reject) => {
    const child=spawn('psql',psqlArgs,{env:{...env,PGAPPNAME:'ambassadors-capacity-observer'},stdio:['pipe','pipe','pipe']}); let err=''; child.stderr.on('data',v=>{err+=v}); child.on('error',reject); child.on('close',code=>{if(code!==0)return reject(new Error(err)); const match=err.match(/peakWorkerConnections[^0-9]*(\d+)/); resolve({peakWorkerConnections:Number(match?.[1]??0)})});
    child.stdin.end(`do $$ declare started timestamptz:=clock_timestamp(); peak integer:=0; current integer; begin while clock_timestamp()<started+interval '${duration+2} seconds' loop perform pg_stat_clear_snapshot(); select count(*) into current from pg_stat_activity where datname=current_database() and application_name like 'ambassadors-capacity-worker-%'; peak:=greatest(peak,current); perform pg_sleep(.1); end loop; raise notice '%',json_build_object('peakWorkerConnections',peak); end $$;`);
  });
}

let created=false; const startedAt=new Date().toISOString();
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;",'postgres'),'t','Requires loopback PostgreSQL:54329.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');",'postgres'),'t','Requires local fixture roles.');
  assert.equal(exists(),false,`Refusing to overwrite pre-existing ${database}.`);
  sql(`create database ${database};`,'postgres'); created=true; sql(`begin;${fixtureSql}commit;`); seed();
  const before=stats(); const baselineQueryPlans=plans(); applyReadIndexMigration();
  assert.equal(sql("select count(*) from pg_index i join pg_class c on c.oid=i.indexrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('idx_bounded_customers_name_trgm','idx_bounded_customers_org_id','idx_bounded_cases_org_state_id','idx_bounded_playbooks_org_status_id','idx_bounded_orders_customer_created','idx_bounded_events_run_created') and i.indisvalid and i.indisready;"),'6','All managed read indexes must be valid and ready.');
  const queryPlans=plans(); const [observed,...workers]=await Promise.all([runObserver(),...Array.from({length:concurrency},(_,i)=>runWorker(i+1))]); const after=stats();
  const report={status:'MEASURED_SYNTHETIC_DATABASE_ONLY',startedAt,finishedAt:new Date().toISOString(),database,customers:10000,concurrency,durationSeconds:duration,fixtureHash:hash(seedSql),benchmarkSourceHash:hash(readFileSync(new URL(import.meta.url))),migrationHash:hash(migrationSql),readIndexMigration,before,after,observed,workerSamples:workers.reduce((sum,item)=>sum+item.samples,0),workers,baselineQueryPlans,queryPlans,gates:{providerFree:true,realHttp:false,realProviders:false,restartRecovery:false,duplicatePurchaseRaces:false,tenantIsolation:false,backupRestore:false,productionCapacity:false}};
  const directory=`${root}/output/capacity/${startedAt.replaceAll(/[:.]/g,'-')}`; mkdirSync(directory,{recursive:true}); writeFileSync(`${directory}/benchmark.json`,JSON.stringify(report,null,2)+'\n'); writeFileSync(`${directory}/query-plans.json`,JSON.stringify({before:baselineQueryPlans,after:queryPlans},null,2)+'\n'); console.log(JSON.stringify({...report,artifactDirectory:directory}));
} finally { if(created){try{sql(`drop database ${database} with(force);`,'postgres')}catch(error){console.error(`Cleanup failed for ${database}: ${error.message}`);process.exitCode=1}} }
