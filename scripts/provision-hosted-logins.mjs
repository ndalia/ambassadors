import { createClient } from '@supabase/supabase-js';
import { randomBytes, randomUUID } from 'node:crypto';
import { statSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const project = 'swvvnbnatmxuzfptufkc';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function value(flag) { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; }
const output = value('--credentials-file'); const backup = value('--backup-file');
const known = new Set(['--project-ref', '--credentials-file', '--backup-file', '--confirm-create-pilot-logins']);
if (['--project-ref', '--backup-file', '--credentials-file', '--confirm-create-pilot-logins'].some(flag => args.filter(arg => arg === flag).length !== 1) || value('--project-ref') !== project || !output || !backup || !args.includes('--confirm-create-pilot-logins')
  || args.some((arg, index) => arg.startsWith('--') && !known.has(arg) || !arg.startsWith('--') && !['--project-ref', '--credentials-file', '--backup-file'].includes(args[index - 1]))) {
  throw new Error('Usage: node scripts/provision-hosted-logins.mjs --project-ref swvvnbnatmxuzfptufkc --confirm-create-pilot-logins --backup-file <owner-only-backup> --credentials-file <new-private-file>');
}
const backupStat = statSync(backup);
if (!backupStat.isFile() || (backupStat.mode & 0o077) !== 0 || !backupStat.size) throw new Error('An owner-only backup is required.');
const target = resolve(output);
if (target.startsWith(`${root}/`) || target === root) throw new Error('Credentials must be saved outside the repository.');
if (process.env.SUPABASE_URL !== `https://${project}.supabase.co` || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('The exact confirmed project service configuration is required.');
const run = randomUUID();
const customersToProvision = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`)];
const accounts = [...customersToProvision, 'operator_demo', 'manager_demo'].map(actorId => ({ actorId,
  role: actorId === 'operator_demo' ? 'operator' : actorId === 'manager_demo' ? 'manager' : 'customer',
  email: `${actorId}.${run.slice(0, 8)}@ambassadors-pilot.example`, password: randomBytes(24).toString('base64url'), userId: null, status: 'prepared' }));
const manifest = { projectRef: project, supabaseUrl: `https://${project}.supabase.co`, runId: run, createdAt: new Date().toISOString(), status: 'prepared', accounts };
writeFileSync(target, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
function save() { const temp = `${target}.${run}.tmp`; writeFileSync(temp, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 }); renameSync(temp, target); }
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (new URL(url).origin !== process.env.SUPABASE_URL) throw new Error('Unexpected administrative endpoint.');
  const timeout = AbortSignal.timeout(15000);
  return fetch(input, { ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
} } });
try {
  const ready = await db.rpc('ambassadors_hosted_readiness');
  if (ready.error || ready.data?.ready !== true) throw new Error('readiness');
  const customers = await db.from('customers').select('id').eq('org_id', 'northline').in('id', customersToProvision).eq('consented', true);
  if (customers.error || customers.data?.length !== customersToProvision.length) throw new Error('customers');
  manifest.status = 'creating'; save();
  for (const account of accounts) {
    account.status = 'creation_started'; save();
    const result = await db.auth.admin.createUser({ email: account.email, password: account.password, email_confirm: true });
    if (result.error || !result.data.user?.id) throw new Error('user_creation');
    account.userId = result.data.user.id; account.status = 'created'; save();
  }
  manifest.status = 'binding_started'; save();
  const result = await db.rpc('ambassadors_hosted_bind_pilot_logins', { p_key: run, p_bindings: accounts.map(account => ({ userId: account.userId, actorId: account.actorId, role: account.role })) });
  if (result.error || result.data?.bound !== accounts.length) throw new Error('binding');
  manifest.status = 'complete'; for (const account of accounts) account.status = 'bound'; save();
  console.log(`Created ${accounts.length} pilot logins. Owner-only credentials saved: ${target}`);
} catch {
  manifest.status = 'needs_attention'; save();
  console.error('Pilot login provisioning stopped. Inspect the owner-only manifest; do not repeat with a new file until the saved intent is reconciled. No emails were sent.');
  process.exitCode = 1;
}
