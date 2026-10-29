import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { observeDispatch } from './workflow-worker-dispatch.mjs';

const origin = process.env.AMBASSADORS_APP_ORIGIN;
const token = process.env.AMBASSADORS_WORKFLOW_WORKER_TOKEN;
const enabled = process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true';
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const url = origin ? new URL('/api/internal/workflows/run', origin) : null;

if (!url || url.protocol !== 'http:' || !loopbackHosts.has(url.hostname) || !token || !enabled
  || process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true') {
  throw new Error('The durable workflow worker requires the configured local demo environment.');
}

const responseQueueEnabled = process.env.AMBASSADORS_OPERATOR_REPLIES_ENABLED === 'true' && process.env.AMBASSADORS_CUSTOMER_REPLIES_ENABLED === 'true';
const responseUrl = new URL(url);
responseUrl.searchParams.set('queue', 'customer_reply');
const refreshUrl = new URL(url);
refreshUrl.searchParams.set('queue', 'recommendation_refresh');
const merchantUrl = new URL(url);
merchantUrl.searchParams.set('queue', 'merchant_order');
const experienceUrl = new URL(url);
experienceUrl.searchParams.set('queue', 'manual_experience');
const queues = responseQueueEnabled ? [url, responseUrl, refreshUrl, merchantUrl, experienceUrl] : [url, refreshUrl, merchantUrl, experienceUrl];
const processId = randomUUID();
const heartbeatUrl = new URL('/api/internal/workflows/heartbeat', origin);
let sequence = 0;
let dispatchSequence = 0;
let lastDispatch = null;
async function heartbeat(isStopped = false) {
  const payload = { processId, sequence: ++sequence, stopped: isStopped, dispatchSequence, lastDispatch };
  try {
    await fetch(heartbeatUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(5_000) });
  } catch { /* Missing observations become stale; they never establish business success. */ }
}
await heartbeat();
const heartbeatTimer = setInterval(() => { void heartbeat(); }, 15_000);
let nextQueue = 0;
let stopped = false;
let activeController;
const stop = () => {
  stopped = true;
  clearInterval(heartbeatTimer);
  activeController?.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

while (!stopped) {
  const controller = new AbortController();
  activeController = controller;
  let processed = false;
  const selectedUrl = queues[nextQueue];
  nextQueue = (nextQueue + 1) % queues.length;
  const queue = selectedUrl.searchParams.get('queue') || 'purchase_workflow';
  const observation = await observeDispatch(selectedUrl, token, controller);
  if (activeController === controller) activeController = undefined;
  if (!stopped) {
    processed = observation.outcome === 'processed';
    lastDispatch = { queue, ...observation };
    dispatchSequence++;
  }
  if (!stopped && !processed) await wait(2_000);
}

clearInterval(heartbeatTimer);
await heartbeat(true);
