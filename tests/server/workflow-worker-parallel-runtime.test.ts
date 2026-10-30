import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';

const queueNames = ['purchase_workflow', 'customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience'];
type Request = { queue: string; response: ServerResponse; at: number };
async function until(predicate: () => boolean, timeout = 2500) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await wait(10);
  return predicate();
}
async function fixture(handle: (request: Request) => void, flags: Record<string, string> = {}, onHeartbeat?: (response: ServerResponse, stopped: boolean) => void) {
  const requests: Request[] = [];
  const heartbeats: any[] = [];
  let authErrors = 0;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer isolated-worker-test-token') authErrors++;
    if (req.url?.includes('/heartbeat')) {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const heartbeat = JSON.parse(body);
        heartbeats.push(heartbeat);
        if (onHeartbeat) onHeartbeat(res, heartbeat.stopped);
        else res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"data":{"recorded":true}}');
      });
    } else {
      const request = { queue: new URL(req.url!, 'http://127.0.0.1').searchParams.get('queue') || 'purchase_workflow', response: res, at: Date.now() };
      requests.push(request);
      handle(request);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const child = spawn(process.execPath, ['scripts/workflow-worker.mjs'], {
    cwd: process.cwd(), env: {
      PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${port}`,
      AMBASSADORS_WORKFLOW_WORKER_TOKEN: 'isolated-worker-test-token', AMBASSADORS_AUTH_MODE: 'local',
      AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'true',
      AMBASSADORS_OPERATOR_REPLIES_ENABLED: 'true', AMBASSADORS_CUSTOMER_REPLIES_ENABLED: 'true', ...flags,
    }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', chunk => { output += chunk; });
  child.stderr!.on('data', chunk => { output += chunk; });
  const exited = once(child, 'exit');
  return {
    requests, heartbeats, child,
    assertHealthy() { expect(child.exitCode, output).toBeNull(); expect(child.signalCode, output).toBeNull(); expect(authErrors).toBe(0); },
    async stop() {
      child.kill('SIGTERM');
      expect(await until(() => child.exitCode !== null || child.signalCode !== null), output).toBe(true);
      await exited;
      expect(child.exitCode, output).toBe(0);
      expect(output).not.toContain('isolated-worker-test-token');
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    },
  };
}
function respond(request: Request, processed: boolean) {
  request.response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: { processed } }));
}

it('dispatches replies and merchant work while a recommendation request remains blocked', async () => {
  const counts = new Map<string, number>();
  const f = await fixture(request => {
    counts.set(request.queue, (counts.get(request.queue) || 0) + 1);
    if (request.queue !== 'recommendation_refresh' && counts.get(request.queue) === 1) respond(request, true);
  });
  try {
    expect(await until(() => f.requests.some(request => request.queue === 'recommendation_refresh'))).toBe(true);
    const heldIndex = f.requests.findIndex(request => request.queue === 'recommendation_refresh');
    const progressed = await until(() => ['customer_reply', 'merchant_order'].every(queue => f.requests.some((request, index) => index > heldIndex && request.queue === queue)), 800);
    f.assertHealthy();
    expect(f.requests.find(request => request.queue === 'recommendation_refresh')!.response.writableEnded).toBe(false);
    expect(progressed, 'reply and merchant queues must progress before the held recommendation response is released').toBe(true);
    await f.stop();
  } finally { await f.close(); }
}, 6000);

it.each([
  ['true', 'true', 5], ['false', 'true', 4], ['true', 'false', 4], ['false', 'false', 4],
] as const)('runs one observed request per queue with reply flags %s/%s', async (operator, customer, expected) => {
  const active = new Map<string, number>();
  const peaks = new Map<string, number>();
  let peakTotal = 0;
  const f = await fixture(request => {
    const count = (active.get(request.queue) || 0) + 1;
    active.set(request.queue, count);
    peaks.set(request.queue, Math.max(peaks.get(request.queue) || 0, count));
    peakTotal = Math.max(peakTotal, [...active.values()].reduce((sum, value) => sum + value, 0));
    request.response.once('close', () => active.set(request.queue, active.get(request.queue)! - 1));
  }, { AMBASSADORS_OPERATOR_REPLIES_ENABLED: operator, AMBASSADORS_CUSTOMER_REPLIES_ENABLED: customer });
  try {
    expect(await until(() => f.requests.length === expected)).toBe(true);
    await wait(100);
    f.assertHealthy();
    expect(new Set(f.requests.map(request => request.queue))).toEqual(new Set(queueNames.filter(queue => expected === 5 || queue !== 'customer_reply')));
    expect([...peaks.values()]).toEqual(Array(expected).fill(1));
    expect(peakTotal).toBe(expected);
    expect(f.requests).toHaveLength(expected);
    await f.stop();
  } finally { await f.close(); }
}, 6000);

it('cools down idle and failed queues for two seconds while processed work continues immediately', async () => {
  const purchase: Request[] = [];
  const f = await fixture(request => {
    if (request.queue !== 'purchase_workflow') return;
    purchase.push(request);
    if (purchase.length === 1) respond(request, false);
    if (purchase.length === 2) request.response.writeHead(503).end('private provider detail must not cross heartbeat');
    if (purchase.length === 3) respond(request, true);
  });
  try {
    expect(await until(() => purchase.length === 4, 6500)).toBe(true);
    f.assertHealthy();
    expect(purchase[1].at - purchase[0].at).toBeGreaterThanOrEqual(1850);
    expect(purchase[2].at - purchase[1].at).toBeGreaterThanOrEqual(1850);
    expect(purchase[3].at - purchase[2].at).toBeLessThan(800);
    expect(f.requests.filter(request => request.queue !== 'purchase_workflow')).toHaveLength(4);
    expect(f.requests.filter(request => request.queue !== 'purchase_workflow').every(request => request.at < purchase[1].at)).toBe(true);
    await f.stop();
    expect(f.heartbeats.at(-1)).toMatchObject({ stopped: true, dispatchSequence: 3, lastDispatch: { queue: 'purchase_workflow', outcome: 'processed', errorCode: null } });
    expect(JSON.stringify(f.heartbeats)).not.toContain('private provider');
  } finally { await f.close(); }
}, 9000);

it('records dispatch completion order coherently and aborts every held queue on stop', async () => {
  let closed = 0;
  const f = await fixture(request => { request.response.once('close', () => { closed++; }); });
  try {
    expect(await until(() => f.requests.length === 5)).toBe(true);
    for (const queue of ['merchant_order', 'customer_reply', 'manual_experience']) {
      respond(f.requests.find(request => request.queue === queue)!, true);
      expect(await until(() => f.requests.filter(request => request.queue === queue).length === 2)).toBe(true);
    }
    const countAtStop = f.requests.length;
    await f.stop();
    expect(await until(() => closed === countAtStop)).toBe(true);
    const stopped = f.heartbeats.at(-1);
    expect(stopped).toMatchObject({ stopped: true, dispatchSequence: 3, lastDispatch: { queue: 'manual_experience', outcome: 'processed', errorCode: null } });
    expect(stopped.processId).toBe(f.heartbeats[0].processId);
    expect(stopped.sequence).toBe(f.heartbeats[0].sequence + 1);
    await wait(100);
    expect(f.requests).toHaveLength(countAtStop);
    expect(f.heartbeats.filter(heartbeat => heartbeat.stopped)).toHaveLength(1);
  } finally { await f.close(); }
}, 6000);

it('interrupts idle cooldowns promptly and does not dispatch again after SIGTERM', async () => {
  const f = await fixture(request => { respond(request, false); });
  try {
    expect(await until(() => f.requests.length === 5)).toBe(true);
    await wait(100);
    const stoppedAt = Date.now();
    await f.stop();
    expect(Date.now() - stoppedAt).toBeLessThan(1200);
    expect(f.requests).toHaveLength(5);
    expect(f.heartbeats.at(-1)).toMatchObject({ stopped: true, dispatchSequence: 5 });
    await wait(100);
    expect(f.requests).toHaveLength(5);
  } finally { await f.close(); }
}, 6000);

it('joins an initial heartbeat on stop without starting any business queue', async () => {
  let initial: ServerResponse | undefined;
  const f = await fixture(() => {}, {}, (response, stopped) => {
    if (!stopped) initial = response;
    else response.writeHead(200).end('{}');
  });
  try {
    expect(await until(() => Boolean(initial))).toBe(true);
    f.child.kill('SIGTERM');
    await wait(100);
    f.assertHealthy();
    expect(f.requests).toHaveLength(0);
    expect(f.heartbeats).toHaveLength(1);
    initial!.writeHead(200).end('{}');
    expect(await until(() => f.child.exitCode === 0)).toBe(true);
    expect(f.requests).toHaveLength(0);
    expect(f.heartbeats).toHaveLength(2);
    expect(f.heartbeats[1]).toMatchObject({ stopped: true, sequence: 2, dispatchSequence: 0, lastDispatch: null });
  } finally { await f.close(); }
}, 6000);
