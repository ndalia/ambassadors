import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const expectedRef = 'swvvnbnatmxuzfptufkc';
function value(flag) { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; }
const project = value('--project-ref'); const backup = value('--backup-file'); const output = value('--output');
const known = new Set(['--project-ref', '--backup-file', '--output', '--confirm-replace-fictional-northline']);
if (['--project-ref', '--backup-file', '--output', '--confirm-replace-fictional-northline'].some(flag => args.filter(arg => arg === flag).length !== 1) || project !== expectedRef || !backup || !output || !args.includes('--confirm-replace-fictional-northline')
  || args.some((arg, index) => arg.startsWith('--') && !known.has(arg) || !arg.startsWith('--') && !['--project-ref', '--backup-file', '--output'].includes(args[index - 1]))) {
  throw new Error('Usage: node scripts/provision-hosted-skincare.mjs --project-ref swvvnbnatmxuzfptufkc --confirm-replace-fictional-northline --backup-file <owner-only-backup> --output <new-sql-file>');
}
const backupStat = statSync(backup);
if (!backupStat.isFile() || (backupStat.mode & 0o077) !== 0 || backupStat.size === 0) throw new Error('A nonempty owner-only backup is required.');
const target = resolve(output);
if (target.startsWith(`${root}/`) || target === root) throw new Error('Provisioning artifacts must be outside the repository.');
let base = readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;\s*$/m, '').replace(/^commit;\s*$/m, '');
base = base.replace('insert into public.auth_bindings select * from saved_auth_bindings;', '');
// External-agent transports are disabled in this hosted milestone. Their optional tables may be absent.
base = base.replace('a2a_task_messages, a2a_task_snapshots, ', '');
let skincare = readFileSync(`${root}/scripts/seed-skincare.sql`, 'utf8').replace(/^begin;\s*$/m, '').replace(/^commit;\s*$/m, '');
skincare = skincare.replace(/do \$\$ begin\s+if current_database\(\)[\s\S]*?end \$\$;/, '');
const canonicalCustomers = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`)];
const originalProducts = base.slice(base.indexOf('insert into products'), base.indexOf('insert into inventory'));
const canonicalProducts = [...new Set([...originalProducts.matchAll(/\('([^']+)'/g), ...skincare.matchAll(/\('(dew-[^']+)'/g)].map(match => match[1]))];
const quoted = items => items.map(item => `'${item.replaceAll("'", "''")}'`).join(',');
const intentKey = `data-${randomUUID()}`;
const seed = `${base}\n${skincare}\ninsert into public.auth_bindings select * from saved_auth_bindings;`;
const fingerprint = createHash('sha256').update(`${expectedRef}\n${seed}`).digest('hex');
const sql = `-- Explicit replacement of the approved fictional tenant in project ${expectedRef}.
-- Generated offline. Apply only to that confirmed project after its restricted backup.
begin;
do $provision$ declare prior ambassadors_hosted.provision_commands;receipt jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('hosted-fictional-data-provision',0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key='${intentKey}';
 if found then if prior.fingerprint<>'${fingerprint}' then raise exception 'CONFLICT';end if;return;end if;
 if not coalesce((public.ambassadors_hosted_readiness()->>'ready')::boolean,false) then raise exception 'Hosted compatibility is not ready';end if;
 if exists(select 1 from public.organizations where id<>'northline') or not exists(select 1 from public.organizations where id='northline' and name in ('Northline Apparel (Demo)','Dew Edit (Fictional Demo)')) then raise exception 'Refusing a non-fictional tenant';end if;
 if exists(select 1 from public.customers where org_id<>'northline' or id not in (${quoted(canonicalCustomers)})) then raise exception 'Refusing unknown customer records';end if;
 if exists(select 1 from public.products where org_id<>'northline' or id not in (${quoted(canonicalProducts)})) then raise exception 'Refusing unknown product records';end if;
 if exists(select 1 from ambassadors_local_relationship_planning.attempts where status in ('reserved','counting','generating')) or exists(select 1 from ambassadors_local_workflow_jobs.jobs where state='running') then raise exception 'Stop and reconcile active work before replacement';end if;
 if (select enabled from ambassadors_local_workflow_jobs.config where id) or (select enabled from ambassadors_local_relationship_planning.config where id) then raise exception 'Disable hosted provider workers before replacement';end if;
 execute $seed$${seed}$seed$;
 receipt:=jsonb_build_object('projectRef','${expectedRef}','idempotencyKey','${intentKey}','customers',(select count(*) from public.customers where org_id='northline'),'products',(select count(*) from public.products where org_id='northline'),'historyReceipts',(select count(*) from public.action_receipts where org_id='northline'),'bindingsPreserved',(select count(*) from public.auth_bindings));
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values('${intentKey}','${fingerprint}',receipt);
end $provision$;
commit;
select receipt from ambassadors_hosted.provision_commands where idempotency_key='${intentKey}';
`;
writeFileSync(target, sql, { flag: 'wx', mode: 0o600 });
console.log(`Prepared owner-only fictional provisioning SQL: ${target}`);
