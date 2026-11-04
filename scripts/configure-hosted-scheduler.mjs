import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const project = 'swvvnbnatmxuzfptufkc';
const value = flag => args[args.indexOf(flag) + 1];
const known = new Set(['--project-ref', '--enable', '--disable', '--execution-enabled', '--output', '--queue', '--prepare-network']);
const httpQueue = args.includes('--queue') ? value('--queue') : null;
const prepareNetwork = args.includes('--prepare-network');
if (httpQueue !== null || prepareNetwork) {
  const queueValid = ['relationship', 'telegram', 'sms'].includes(httpQueue);
  if (value('--project-ref') !== project || args.filter(arg => arg === '--project-ref').length !== 1 || args.filter(arg => arg === '--output').length !== 1 || !value('--output')
    || args.includes('--execution-enabled') || args.some((arg, index) => arg.startsWith('--') && !known.has(arg) || !arg.startsWith('--') && !['--project-ref', '--output', '--queue'].includes(args[index - 1]))
    || args.filter(arg => arg === '--prepare-network').length > 1
    || (prepareNetwork ? httpQueue !== null || args.includes('--enable') || args.includes('--disable')
      : !queueValid || args.filter(arg => arg === '--queue').length !== 1 || Number(args.includes('--enable')) + Number(args.includes('--disable')) !== 1
        || args.filter(arg => arg === '--enable').length > 1 || args.filter(arg => arg === '--disable').length > 1)) {
    throw new Error('Usage: --project-ref swvvnbnatmxuzfptufkc (--prepare-network | --queue relationship|telegram|sms (--enable | --disable)) --output <new-owner-only-sql-file>');
  }
  const target = resolve(value('--output'));
  if (target.startsWith(`${root}/`) || target === root) throw new Error('Configuration artifacts must be outside the repository.');
  const key = `http-scheduler-${randomUUID()}`;
  const enabled = args.includes('--enable');
  const fingerprint = prepareNetwork ? `jsonb_build_array('http_wake_network_prepare')` : `jsonb_build_array('http_scheduler_v2', '${httpQueue}', ${enabled})`;
  const action = prepareNetwork ? `
 execute 'create extension if not exists pg_net with schema extensions';
 if not ambassadors_hosted.http_wake_network_ready() then raise exception 'Asynchronous HTTP support is not ready';end if;
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values('${key}',fp,jsonb_build_object('action','http_wake_network_prepare','idempotencyKey','${key}','createdAt',clock_timestamp()));`
    : `${enabled ? `
 if not ambassadors_hosted.http_wake_network_ready() then raise exception 'Asynchronous HTTP support is not ready';end if;
 ${httpQueue === 'relationship' ? `perform public.ambassadors_hosted_scheduler_configure(false,false,'legacy-cutover-${key}');
 perform public.ambassadors_relationship_planner_configure(true);
 if to_regclass('cron.job') is not null then execute $old$select cron.unschedule(jobid) from cron.job where jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')$old$;end if;` : ''}
 perform public.ambassadors_hosted_http_scheduler_configure_v2('${httpQueue}',true,'${key}');
 if to_regclass('cron.job') is null or to_regprocedure('cron.schedule(text,text,text)') is null then raise exception 'Cron must be installed before HTTP scheduler configuration';end if;
 perform cron.schedule('ambassadors-http-${httpQueue}','* * * * *',$job$select public.ambassadors_hosted_http_scheduler_tick('${httpQueue}');$job$);`
      : `
 ${httpQueue === 'relationship' ? 'perform public.ambassadors_relationship_planner_configure(false);' : ''}
 perform public.ambassadors_hosted_http_scheduler_configure_v2('${httpQueue}',false,'${key}');
 if to_regclass('cron.job') is not null then execute $off$select cron.unschedule(jobid) from cron.job where jobname='ambassadors-http-${httpQueue}'$off$;end if;`}`;
  const sql = `-- Explicit configuration for confirmed project ${project}; no bearer/provider credentials in this artifact.
begin;
do $configure$ declare prior ambassadors_hosted.provision_commands;fp text;begin
 perform pg_advisory_xact_lock(hashtextextended('hosted-scheduler-artifact',0));
 fp:=encode(public.digest((${fingerprint})::text,'sha256'),'hex');
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key='${key}';
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return;end if;
 if not coalesce((public.ambassadors_hosted_readiness()->>'ready')::boolean,false) then raise exception 'Hosted compatibility is not ready';end if;
 if not exists(select 1 from public.organizations where id='northline' and name='Dew Edit (Fictional Demo)') or exists(select 1 from public.organizations where id<>'northline') then raise exception 'The fictional Dew Edit tenant is required';end if;
 ${action}
end $configure$;
commit;
select receipt from ambassadors_hosted.provision_commands where idempotency_key='${key}';
`;
  writeFileSync(target, sql, { flag: 'wx', mode: 0o600 });
  console.log(`Prepared owner-only HTTP scheduler SQL: ${target}`);
  process.exit(0);
}
if (args.filter(arg => arg === '--project-ref').length !== 1 || value('--project-ref') !== project
  || args.filter(arg => arg === '--output').length !== 1 || !value('--output')
  || Number(args.includes('--enable')) + Number(args.includes('--disable')) !== 1
  || args.filter(arg => arg === '--enable').length > 1 || args.filter(arg => arg === '--disable').length > 1
  || args.filter(arg => arg === '--execution-enabled').length > 1
  || args.includes('--disable') && args.includes('--execution-enabled')
  || args.some((arg, index) => arg.startsWith('--') && !known.has(arg) || !arg.startsWith('--') && !['--project-ref', '--output'].includes(args[index - 1]))) {
  throw new Error('Usage: node scripts/configure-hosted-scheduler.mjs --project-ref swvvnbnatmxuzfptufkc (--enable [--execution-enabled] | --disable) --output <new-owner-only-sql-file>');
}
const enabled = args.includes('--enable');
const execution = enabled && args.includes('--execution-enabled');
const target = resolve(value('--output'));
if (target.startsWith(`${root}/`) || target === root) throw new Error('Configuration artifacts must be outside the repository.');
const key = `scheduler-${randomUUID()}`;
const expectedFingerprint = `encode(public.digest(jsonb_build_array('relationship_scheduler',${enabled},${execution})::text,'sha256'),'hex')`;
const configure = enabled ? `
 execute 'create extension if not exists pg_cron';
 perform cron.schedule('ambassadors-relationship-observer','* * * * *',$job$select public.ambassadors_hosted_scheduler_tick('observer');$job$);
 perform cron.schedule('ambassadors-relationship-execution','* * * * *',$job$select public.ambassadors_hosted_scheduler_tick('execution');$job$);`
  : `
 if to_regclass('cron.job') is not null then
  execute $unschedule$select cron.unschedule(jobid) from cron.job where jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')$unschedule$;
 end if;`;
const sql = `-- Explicit configuration for confirmed project ${project}; no HTTP/provider/model work.
begin;
do $configure$ declare prior ambassadors_hosted.provision_commands;begin
 perform pg_advisory_xact_lock(hashtextextended('hosted-scheduler-artifact',0));
 perform pg_advisory_xact_lock(hashtextextended('hosted-scheduler-config:${key}',0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key='${key}';
 if found then if prior.fingerprint<>${expectedFingerprint} then raise exception 'CONFLICT';end if;return;end if;
 if not coalesce((public.ambassadors_hosted_readiness()->>'ready')::boolean,false) then raise exception 'Hosted compatibility is not ready';end if;
 if not exists(select 1 from public.organizations where id='northline' and name='Dew Edit (Fictional Demo)') or exists(select 1 from public.organizations where id<>'northline') then raise exception 'The fictional Dew Edit tenant is required';end if;
 ${enabled ? "if coalesce((select enabled from ambassadors_local_relationship_planning.config where id),true) then raise exception 'Disable global model planning in a separate committed action before enabling the database scheduler';end if;" : ''}
 ${configure}
 perform public.ambassadors_hosted_scheduler_configure(${enabled},${execution},'${key}');
end $configure$;
commit;
select jsonb_build_object('receipt',(select receipt from ambassadors_hosted.provision_commands where idempotency_key='${key}'),'status',public.ambassadors_hosted_scheduler_status());
`;
writeFileSync(target, sql, { flag: 'wx', mode: 0o600 });
console.log(`Prepared owner-only ${enabled ? 'enable' : 'disable'} scheduler SQL: ${target}`);
