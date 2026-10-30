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
const queues = ['purchase_transactional', 'purchase_recommendation', ...(responseQueueEnabled ? ['customer_reply'] : []),
  'recommendation_refresh', 'merchant_transactional', 'merchant_recommendation', 'manual_experience'].map(queue => {
  const selectedUrl = new URL(url);
  selectedUrl.searchParams.set('queue', queue);
  return selectedUrl;
});
const processId = randomUUID();
const heartbeatUrl = new URL('/api/internal/workflows/heartbeat', origin);
let sequence = 0;
let dispatchSequence = 0;
let lastDispatch = null;
const completedObservations = new Map();
async function heartbeat(isStopped = false) {
  const observations = [...completedObservations.values()].sort((a, b) => a.queue.localeCompare(b.queue)).map(entry => ({ ...entry }));
  const payload = { processId, sequence: ++sequence, stopped: isStopped, dispatchSequence, lastDispatch, observations };
  try {
    await fetch(heartbeatUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(5_000) });
  } catch { /* Missing observations become stale; they never establish business success. */ }
}
let stopped = false;
let heartbeatTimer;
let heartbeatInFlight;
const activeControllers = new Set();
const stop = () => {
  stopped = true;
  clearInterval(heartbeatTimer);
  for (const controller of activeControllers) controller.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

function reportHeartbeat(isStopped = false) {
  if (heartbeatInFlight || (stopped && !isStopped)) return heartbeatInFlight;
  heartbeatInFlight = heartbeat(isStopped).finally(() => { heartbeatInFlight = undefined; });
  return heartbeatInFlight;
}

async function runQueue(selectedUrl) {
  const queue = selectedUrl.searchParams.get('queue') || 'purchase_workflow';
  while (!stopped) {
    const controller = new AbortController();
    activeControllers.add(controller);
    try {
      const observation = await observeDispatch(selectedUrl, token, controller);
      if (stopped) break;
      lastDispatch = { queue, ...observation };
      dispatchSequence++;
      completedObservations.set(queue, { ...lastDispatch, sequence: dispatchSequence });
      if (observation.outcome !== 'processed') {
        try { await wait(2_000, undefined, { signal: controller.signal }); }
        catch (error) { if (!stopped) throw error; }
      }
    } finally {
      activeControllers.delete(controller);
    }
  }
}

try {
  await reportHeartbeat();
  if (!stopped) {
    heartbeatTimer = setInterval(() => { void reportHeartbeat(); }, 15_000);
    await Promise.all(queues.map(selectedUrl => runQueue(selectedUrl).catch(() => {
      process.exitCode = 1;
      console.error('Workflow worker dispatch loop failed.');
      stop();
    })));
  }
} finally {
  stop();
  await heartbeatInFlight;
  await reportHeartbeat(true);
}
