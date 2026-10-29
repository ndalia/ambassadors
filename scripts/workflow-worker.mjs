import { setTimeout as wait } from 'node:timers/promises';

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
let nextQueue = 0;
let stopped = false;
let activeController;
const stop = () => {
  stopped = true;
  activeController?.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

while (!stopped) {
  const controller = new AbortController();
  activeController = controller;
  let processed = false;
  try {
    const selectedUrl = queues[nextQueue];
    nextQueue = (nextQueue + 1) % queues.length;
    const response = await fetch(selectedUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(110_000)]),
    });
    if (!response.ok) throw new Error(`Workflow worker request failed with HTTP ${response.status}.`);
    const result = await response.json();
    processed = result?.ok === true && result?.data?.processed === true;
  } catch {
    // The queue lease and provider checkpoints determine whether the next invocation can continue.
  } finally {
    if (activeController === controller) activeController = undefined;
  }
  if (!stopped && !processed) await wait(2_000);
}
