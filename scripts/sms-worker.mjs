import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const DEFAULT_ORIGIN = 'http://127.0.0.1:3008';
const DEFAULT_INTERVAL_MS = 1_000;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

export function localWorkerOrigin(value = process.env.AMBASSADORS_APP_ORIGIN || DEFAULT_ORIGIN) {
  let url;
  try { url = new URL(value); } catch { fail('EXACT_LOOPBACK_ORIGIN_REQUIRED'); }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) fail('EXACT_LOOPBACK_ORIGIN_REQUIRED');
  return url.origin;
}

function intervalMs(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 50 || parsed > 60_000) fail('INVALID_POLL_INTERVAL');
  return parsed;
}

export function parseArgs(args = process.argv.slice(2)) {
  let origin = localWorkerOrigin();
  let pollIntervalMs = DEFAULT_INTERVAL_MS;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--origin') {
      const value = args[++index];
      if (value === undefined) fail('ORIGIN_REQUIRED');
      origin = localWorkerOrigin(value);
      continue;
    }
    if (arg === '--interval-ms') { pollIntervalMs = intervalMs(args[++index]); continue; }
    if (arg === '--help') return { help: true, origin, pollIntervalMs };
    fail('UNKNOWN_ARGUMENT');
  }
  return { help: false, origin, pollIntervalMs };
}

function wait(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

function nextKey() { return `sms-worker-${randomUUID()}`; }

async function requestOnce({ origin, token, key, fetchImpl, signal }) {
  let response;
  try {
    response = await fetchImpl(`${origin}/api/internal/sms/run`, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
    });
  } catch {
    fail('WORKER_REQUEST_FAILED');
  }
  let payload;
  try { payload = await response.json(); } catch { fail('INVALID_WORKER_RESPONSE'); }
  if (!response.ok || payload?.ok !== true || typeof payload.data?.idle !== 'boolean' || typeof payload.data?.processed !== 'boolean'
    || !(payload.data.receipt === null || (typeof payload.data.receipt === 'object' && typeof payload.data.receipt.id === 'string'
      && typeof payload.data.receipt.taskId === 'string' && payload.data.receipt.channel === 'sms' && typeof payload.data.receipt.state === 'string'))) {
    fail(response.status === 401 || response.status === 403 ? 'WORKER_UNAUTHORIZED' : 'WORKER_REQUEST_REFUSED');
  }
  return { idle: payload.data.idle, processed: payload.data.processed };
}

/** Polls only the fixed local worker route, with at most one request in flight. */
/** @param {{ origin?: string, token?: string, intervalMs?: number, fetchImpl?: typeof fetch, signal?: AbortSignal, keyFactory?: (() => string) }} [options] */
export async function pollSmsWorker(options = {}) {
  const {
    origin = localWorkerOrigin(),
    token = process.env.AMBASSADORS_SMS_WORKER_TOKEN,
    intervalMs: pollMs = DEFAULT_INTERVAL_MS,
    fetchImpl = fetch,
    signal,
    keyFactory = nextKey,
  } = options;
  const safeOrigin = localWorkerOrigin(origin);
  if (typeof token !== 'string' || token.length < 16 || /[\r\n]/.test(token)) fail('WORKER_TOKEN_REQUIRED');
  const delayMs = intervalMs(pollMs);
  let key = keyFactory();
  if (typeof key !== 'string' || key.length < 8 || key.length > 160 || /[\r\n]/.test(key)) fail('INVALID_WORKER_KEY');
  let ticks = 0;
  let processed = 0;
  while (!signal?.aborted) {
    try {
      const result = await requestOnce({ origin: safeOrigin, token, key, fetchImpl, signal });
      ticks += 1;
      if (result.processed) processed += 1;
      key = keyFactory();
      if (typeof key !== 'string' || key.length < 8 || key.length > 160 || /[\r\n]/.test(key)) fail('INVALID_WORKER_KEY');
    } catch (error) {
      if (signal?.aborted) break;
      if (error?.code === 'WORKER_UNAUTHORIZED' || error?.code === 'WORKER_REQUEST_REFUSED') throw error;
      // A lost HTTP acknowledgement is retried with the same global key. The server-side
      // claim/reconcile receipts make that replay safe without a second provider send.
    }
    await wait(delayMs, signal);
  }
  return { status: 'STOPPED', ticks, processed };
}

export async function main(args = process.argv.slice(2)) {
  const parsed = parseArgs(args);
  if (parsed.help) return { status: 'HELP', usage: 'node scripts/sms-worker.mjs [--origin http://127.0.0.1:3008] [--interval-ms 1000]' };
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try { return await pollSmsWorker({ origin: parsed.origin, intervalMs: parsed.pollIntervalMs, signal: controller.signal }); }
  finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(result => process.stdout.write(`${JSON.stringify(result)}\n`)).catch(error => {
    process.stderr.write(`${JSON.stringify({ status: 'BLOCKED', code: /^[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'WORKER_FAILED' })}\n`);
    process.exitCode = 1;
  });
}
