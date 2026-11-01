import { setTimeout as wait } from 'node:timers/promises';

const token = process.env.AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN;
let origin;
try { origin = new URL(process.env.AMBASSADORS_APP_ORIGIN); } catch { /* Fail below without printing configuration. */ }
if (!origin || origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
  || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
  || !token || token.length < 32 || process.env.AMBASSADORS_AUTH_MODE !== 'local'
  || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED !== 'true') {
  throw new Error('Relationship worker requires its explicitly enabled local demo configuration.');
}
const url = new URL('/api/internal/relationship-agent/run', origin);
let stopped = false;
let active;
let lastFailure = null;
function stop() { stopped = true; active?.abort(); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

while (!stopped) {
  const controller = new AbortController(); active = controller;
  const timeout = AbortSignal.timeout(15_000);
  let processed = false;
  let failure = 'TRANSPORT_ERROR';
  try {
    const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.any([controller.signal, timeout]), redirect: 'error' });
    if (response.status === 200) {
      failure = 'INVALID_RESPONSE';
      const reader = response.body?.getReader();
      if (reader) {
        const chunks = []; let size = 0;
        try {
          while (true) {
            const chunk = await reader.read(); if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 65536) { await reader.cancel(); throw new Error('Invalid response.'); }
            chunks.push(chunk.value);
          }
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (result?.ok === true && typeof result?.data?.processed === 'boolean') {
            processed = result.data.processed; failure = null;
          }
        } finally { reader.releaseLock(); }
      }
    } else { failure = `HTTP_${response.status}`; await response.body?.cancel(); }
  } catch { if (timeout.aborted) failure = 'TIMEOUT'; }
  if (!stopped && failure && failure !== lastFailure) console.error(`Relationship worker tick failed: ${failure}.`);
  if (!stopped) lastFailure = failure;
  if (!stopped && !processed) {
    try { await wait(2000, undefined, { signal: controller.signal }); } catch { /* Shutdown interrupts cooldown. */ }
  }
  if (active === controller) active = undefined;
}
