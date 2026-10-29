// Bounded backend demo. No login, credential refresh, provider send, schema apply or server startup.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const fail = code => { throw Object.assign(new Error(code), { code }); };
const option = (args, key) => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
export function localOrigin(value = 'http://127.0.0.1:3008') {
  let url; try { url = new URL(value); } catch { fail('EXACT_LOOPBACK_ORIGIN_REQUIRED'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) fail('EXACT_LOOPBACK_ORIGIN_REQUIRED');
  return url.origin;
}
export async function main(args = process.argv.slice(2), fetchImpl = fetch) {
  if (!args.includes('--fixture') && !args.includes('--existing')) return { status: 'PLAN_ONLY', modes: ['--fixture', '--existing --task <owned UUID> --session-file <private existing cookie file>'], actualSms: 0 };
  if (args.includes('--fixture') && args.includes('--existing')) fail('CONFLICTING_MODES');
  if (args.includes('--fixture')) {
    const dir = mkdtempSync('/private/tmp/ambassadors-agent-demo-'); chmodSync(dir, 0o700);
    const evidence = resolve(dir, 'demo-outcome.json');
    const result = spawnSync(process.execPath, [resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/server/customer-task-notification-demo.test.ts'], {
      cwd: root, encoding: 'utf8', timeout: 30000,
      env: { PATH: '/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin', HOME: dir, TMPDIR: '/private/tmp', CI: 'true', NODE_ENV: 'test', AMBASSADORS_LOCAL_DEMO_EVIDENCE_FILE: evidence },
    });
    for (const [name, content] of [['test.stdout', result.stdout], ['test.stderr', result.stderr]]) writeFileSync(resolve(dir, name), content ?? '', { mode: 0o600 });
    if (result.status !== 0) fail('FIXTURE_DEMO_TEST_FAILED');
    const outcome = JSON.parse(readFileSync(evidence, 'utf8'));
    if (outcome.effects?.actualSms !== 0 || outcome.effects?.purchases !== 0 || outcome.notificationReceipt?.taskId !== outcome.taskId) fail('INVALID_FIXTURE_OUTCOME');
    const summary = `# Bounded backend contract demo\n\n**Fixture identity and RPC transport; mocked provider. Not customer-auth or SQL proof.**\n\nTask: ${outcome.taskId}, version ${outcome.taskVersion}, state ${outcome.taskState}.\n\nThe same first-party task produces the A2UI surface and notification receipt ${outcome.notificationReceipt.id} (${outcome.notificationReceipt.state}). Replay sends no second mock message. Actual SMS: 0. Purchases: 0. Credentials issued: 0.\n\nOpen demo-outcome.json for the versioned A2UI messages and sanitized receipts. Browser renderer interoperability remains separate. Trial-template delivery cannot carry this custom A2UI link.\n`;
    writeFileSync(resolve(dir, 'demo-summary.md'), summary, { mode: 0o600 });
    return { status: 'PASSED_FIXTURE_DEMO_ONLY', evidence, summary: resolve(dir, 'demo-summary.md'), sha256: createHash('sha256').update(readFileSync(evidence)).digest('hex'), actualSms: 0, purchases: 0, customerAuth: 'UNVERIFIED' };
  }
  // Only an explicitly supplied existing session is used. It is never logged, refreshed or issued here.
  const file = option(args, '--session-file'); if (!file) fail('EXISTING_CUSTOMER_SESSION_REQUIRED');
  const origin = localOrigin(option(args, '--origin')); const taskId = option(args, '--task');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(taskId ?? '')) fail('EXISTING_OWNED_TASK_REQUIRED');
  let stat; try { stat = lstatSync(file); } catch { fail('EXISTING_CUSTOMER_SESSION_REQUIRED'); }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 16384) fail('SESSION_FILE_NOT_PRIVATE');
  const cookie = readFileSync(file, 'utf8').trim(); if (!cookie || /[\r\n]/.test(cookie)) fail('INVALID_EXISTING_SESSION_FILE');
  async function call(path, input) {
    let response; try { response = await fetchImpl(origin + path, { method: input ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { cookie, ...(input ? { origin, 'content-type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) }); }
    catch { fail('LOCAL_APP_UNAVAILABLE'); }
    let result; try { result = await response.json(); } catch { fail('INVALID_APP_RESPONSE'); }
    if (!response.ok || result.ok !== true) fail(response.status === 401 || response.status === 403 ? 'EXISTING_CUSTOMER_SESSION_REJECTED' : response.status === 503 ? 'DEMO_BACKEND_NOT_CONFIGURED' : 'DEMO_REQUEST_REFUSED');
    return result.data;
  }
  const brain = await call('/api/v1/customer-agent/brain');
  const task = await call(`/api/v1/customer-agent/tasks/${taskId}`);
  if (!brain.agent?.customerId || task.customerId !== brain.agent.customerId || task.id !== taskId || task.kind !== 'prepare_recommendations') fail('OWNED_TASK_MISMATCH');
  const surface = await call(`/api/v1/customer-agent/tasks/${taskId}/surface`);
  const replay = await call(`/api/v1/customer-agent/tasks/${taskId}/surface`);
  if (surface.taskId !== taskId || surface.expectedVersion !== task.version || JSON.stringify(surface) !== JSON.stringify(replay)) fail('TASK_CHANGED_REFRESH_REQUIRED');
  let notification;
  if (args.includes('--enqueue')) {
    const key = option(args, '--key'); if (!key || key.length < 8 || key.length > 160) fail('EXPLICIT_NOTIFICATION_KEY_REQUIRED');
    notification = await call(`/api/v1/customer-agent/tasks/${taskId}/notifications/sms`, { idempotencyKey: key });
    if (notification.taskId !== taskId || notification.channel !== 'sms') fail('INVALID_NOTIFICATION_RECEIPT');
  }
  return { status: 'PASSED_EXISTING_APP_SESSION_READS', proof: 'SERVER_VALIDATED_EXISTING_CUSTOMER_COOKIE_NOT_NEW_LOGIN', taskId, version: task.version,
    surfaceSha256: createHash('sha256').update(JSON.stringify(surface)).digest('hex'), notification, writes: notification ? 'ONE_EXPLICIT_ENQUEUE_REQUEST' : 'NONE', actualSms: 0, providerAuth: 'UNVERIFIED' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(value => process.stdout.write(JSON.stringify(value) + '\n')).catch(error => { process.stderr.write(JSON.stringify({ status: 'BLOCKED', code: /^[A-Z_]+$/.test(error.code ?? '') ? error.code : 'DEMO_FAILED' }) + '\n'); process.exitCode = 1; });
}
