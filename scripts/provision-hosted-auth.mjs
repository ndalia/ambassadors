#!/usr/bin/env node

import { randomBytes } from 'node:crypto';
import { open, realpath, mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const ORG_ID = 'northline';
const PROJECT_REF_ENV = 'AMBASSADORS_AUTH_ALLOWED_PROJECT_REF';
const CREDENTIALS_ENV = 'AMBASSADORS_AUTH_CREDENTIALS_FILE';
const DEMO_ACTORS = [
  { actor_id: 'maya', role: 'customer', customer_id: 'maya', email: 'maya@northline-ambassadors.example' },
  { actor_id: 'jordan', role: 'customer', customer_id: 'jordan', email: 'jordan@northline-ambassadors.example' },
  { actor_id: 'priya', role: 'customer', customer_id: 'priya', email: 'priya@northline-ambassadors.example' },
  { actor_id: 'operator_demo', role: 'operator', customer_id: null, email: 'operator@northline-ambassadors.example' },
  { actor_id: 'manager_demo', role: 'manager', customer_id: null, email: 'manager@northline-ambassadors.example' },
];

function fail(message) {
  throw new Error(message);
}

function confirmedProjectRef(args) {
  let confirmed;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--confirm-project-ref' && args[i + 1]) {
      confirmed = args[i + 1];
      i += 1;
    } else if (args[i].startsWith('--confirm-project-ref=')) {
      confirmed = args[i].slice('--confirm-project-ref='.length);
    } else {
      fail('Usage: node scripts/provision-hosted-auth.mjs --confirm-project-ref <project-ref>');
    }
  }
  if (!confirmed) fail('Pass --confirm-project-ref with the exact allowlisted project ref.');
  return confirmed;
}

function projectRefFromUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('SUPABASE_URL must be a valid HTTPS Supabase project URL.');
  }
  const match = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
  if (url.protocol !== 'https:' || !match || url.port || url.username || url.password
    || (url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) {
    fail('SUPABASE_URL must use the exact hosted <project-ref>.supabase.co origin.');
  }
  return match[1];
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function credentialFilePath(value, repoRoot) {
  if (!value || !path.isAbsolute(value)) fail(`${CREDENTIALS_ENV} must be an absolute path outside the repository.`);
  const filePath = path.resolve(value);
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const [realDirectory, realRepo] = await Promise.all([realpath(directory), realpath(repoRoot)]);
  if (isInside(realRepo, path.join(realDirectory, path.basename(filePath)))) {
    fail(`${CREDENTIALS_ENV} must resolve outside the repository.`);
  }
  try {
    await stat(filePath);
    fail('The credentials file already exists; refusing to overwrite it.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return path.join(realDirectory, path.basename(filePath));
}

async function saveCredentials(filePath, projectRef, users) {
  const file = await open(filePath, 'wx', 0o600);
  try {
    await file.writeFile(`${JSON.stringify({ projectRef, supabaseUrl: process.env.SUPABASE_URL, users }, null, 2)}\n`, 'utf8');
    await file.chmod(0o600);
    await file.sync();
    await file.close();
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(filePath).catch(() => {});
    throw error;
  }
}

async function rollbackUsers(supabase, created, credentialsPath) {
  if (created.length) {
    await supabase.from('auth_bindings').delete().eq('org_id', ORG_ID).in('auth_user_id', created.map(user => user.id));
    for (const user of created) {
      await supabase.auth.admin.deleteUser(user.id).catch(() => {});
    }
  }
  if (credentialsPath) await unlink(credentialsPath).catch(() => {});
}

async function main() {
  const confirmedRef = confirmedProjectRef(process.argv.slice(2));
  const allowedRef = process.env[PROJECT_REF_ENV];
  const projectUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!allowedRef || !/^[a-z0-9]{20}$/.test(allowedRef)) fail(`${PROJECT_REF_ENV} must contain the exact 20-character Ambassadors project ref.`);
  if (confirmedRef !== allowedRef) fail('The command-line project confirmation does not match the allowlisted ref.');
  if (!projectUrl || projectRefFromUrl(projectUrl) !== allowedRef) fail('SUPABASE_URL does not match the allowlisted Ambassadors project ref.');
  if (!serviceKey) fail('SUPABASE_SERVICE_ROLE_KEY is required.');

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const supabase = createClient(projectUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  const { data: bindings, error: bindingReadError } = await supabase
    .from('auth_bindings')
    .select('auth_user_id,org_id,actor_id,role,customer_id,enabled')
    .eq('org_id', ORG_ID)
    .in('actor_id', DEMO_ACTORS.map(actor => actor.actor_id));
  if (bindingReadError) fail('Could not read the existing demo auth bindings; no users were changed.');

  if (bindings?.length) {
    if (bindings.length !== DEMO_ACTORS.length) fail('Some demo actors are already bound; refusing a partial or reassigned provisioning run.');
    const byActor = new Map(bindings.map(binding => [binding.actor_id, binding]));
    for (const actor of DEMO_ACTORS) {
      const binding = byActor.get(actor.actor_id);
      if (!binding || binding.org_id !== ORG_ID || binding.role !== actor.role || binding.customer_id !== actor.customer_id || !binding.enabled) {
        fail('An existing demo binding differs from the fixed actor map; no bindings were changed.');
      }
      const { data, error } = await supabase.auth.admin.getUserById(binding.auth_user_id);
      if (error || data?.user?.email?.toLowerCase() !== actor.email) {
        fail('An existing demo binding does not match its fixed fictional account; no bindings were changed.');
      }
    }
    process.stdout.write(`The five fixed demo accounts are already bound to project ${allowedRef}; no credentials were regenerated.\n`);
    return;
  }

  const credentialsPath = await credentialFilePath(process.env[CREDENTIALS_ENV], repoRoot);
  const created = [];
  let credentialsWritten = false;
  try {
    const credentialUsers = {};
    const newBindings = [];
    for (const actor of DEMO_ACTORS) {
      const password = randomBytes(32).toString('base64url');
      const { data, error } = await supabase.auth.admin.createUser({
        email: actor.email,
        password,
        email_confirm: true,
      });
      if (error || !data?.user?.id) fail('Supabase Auth did not create all five fixed demo users.');
      created.push({ id: data.user.id });
      credentialUsers[actor.actor_id] = { email: actor.email, password };
      newBindings.push({
        auth_user_id: data.user.id,
        org_id: ORG_ID,
        actor_id: actor.actor_id,
        role: actor.role,
        customer_id: actor.customer_id,
        enabled: true,
      });
    }

    await saveCredentials(credentialsPath, allowedRef, credentialUsers);
    credentialsWritten = true;

    const { error: bindingInsertError } = await supabase.from('auth_bindings').insert(newBindings);
    if (bindingInsertError) fail('Supabase did not persist the five fixed demo bindings.');

    process.stdout.write(`Provisioned five fixed demo identities for project ${allowedRef}. Credentials are in the mode-600 file ${credentialsPath}.\n`);
  } catch {
    await rollbackUsers(supabase, created, credentialsWritten ? credentialsPath : null);
    fail('Hosted auth provisioning failed. Newly created users were rolled back when possible; no credentials were logged.');
  }
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Hosted auth provisioning failed.'}\n`);
  process.exitCode = 1;
});
