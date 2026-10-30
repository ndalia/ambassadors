import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';

const queueNames = ['purchase_transactional', 'purchase_recommendation', 'customer_reply', 'recommendation_refresh', 'merchant_transactional', 'merchant_recommendation', 'manual_experience'];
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

it('starts new transactional work while both recommendation lanes remain blocked', async () => {
  const heldLanes = ['purchase_recommendation', 'merchant_recommendation'];
  const transactionLanes = ['purchase_transactional', 'merchant_transactional'];
  const counts = new Map<string, number>();
  const held = new Set<string>();
  const firstTransactions: Request[] = [];
  const f = await fixture(request => {
    counts.set(request.queue, (counts.get(request.queue) || 0) + 1);
    if (heldLanes.includes(request.queue)) held.add(request.queue);
    else if (counts.get(request.queue) === 1) {
      if (transactionLanes.includes(request.queue)) firstTransactions.push(request);
      else respond(request, true);
    }
    if (held.size === 2) for (const transaction of firstTransactions) {
      if (!transaction.response.writableEnded) respond(transaction, true);
    }
  });
  try {
    expect(await until(() => held.size === 2)).toBe(true);
    const heldIndex = Math.max(...heldLanes.map(queue => f.requests.findIndex(request => request.queue === queue)));
    const progressed = await until(() => transactionLanes.every(queue => f.requests.some((request, index) => index > heldIndex && request.queue === queue)), 800);
    f.assertHealthy();
    for (const queue of heldLanes) expect(f.requests.find(request => request.queue === queue)!.response.writableEnded).toBe(false);
    expect(progressed, 'both transactional lanes must start new calls before either held recommendation is released').toBe(true);
    expect(f.requests.every(request => queueNames.includes(request.queue))).toBe(true);
    await f.stop();
  } finally { await f.close(); }
}, 6000);

it.each([
  ['true', 'true', 7], ['false', 'true', 6], ['true', 'false', 6], ['false', 'false', 6],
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
    expect(new Set(f.requests.map(request => request.queue))).toEqual(new Set(queueNames.filter(queue => expected === 7 || queue !== 'customer_reply')));
    expect([...peaks.values()]).toEqual(Array(expected).fill(1));
    expect(peakTotal).toBe(expected);
    expect(f.requests).toHaveLength(expected);
    await f.stop();
  } finally { await f.close(); }
}, 6000);

it('cools down idle and failed queues for two seconds while processed work continues immediately', async () => {
  const purchase: Request[] = [];
  const f = await fixture(request => {
    if (request.queue !== 'purchase_transactional') return;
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
    expect(f.requests.filter(request => request.queue !== 'purchase_transactional')).toHaveLength(6);
    expect(f.requests.filter(request => request.queue !== 'purchase_transactional').every(request => request.at < purchase[1].at)).toBe(true);
    await f.stop();
    expect(f.heartbeats.at(-1)).toMatchObject({ stopped: true, dispatchSequence: 3, lastDispatch: { queue: 'purchase_transactional', outcome: 'processed', errorCode: null } });
    expect(JSON.stringify(f.heartbeats)).not.toContain('private provider');
  } finally { await f.close(); }
}, 9000);

it('records dispatch completion order coherently and aborts every held queue on stop', async () => {
  let closed = 0;
  const f = await fixture(request => { request.response.once('close', () => { closed++; }); });
  try {
    expect(await until(() => f.requests.length === 7)).toBe(true);
    for (const queue of ['merchant_transactional', 'customer_reply', 'manual_experience']) {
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
    expect(await until(() => f.requests.length === 7)).toBe(true);
    await wait(100);
    const stoppedAt = Date.now();
    await f.stop();
    expect(Date.now() - stoppedAt).toBeLessThan(1200);
    expect(f.requests).toHaveLength(7);
    expect(f.heartbeats.at(-1)).toMatchObject({ stopped: true, dispatchSequence: 7 });
    await wait(100);
    expect(f.requests).toHaveLength(7);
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

it('retains an error beside later idle, snapshots completions immutably, and starts a new process empty', async () => {
  const f = await fixture(() => {});
  let previousProcessId: string;
  try {
    expect(await until(() => f.requests.length === 7)).toBe(true);
    expect(f.heartbeats[0]).toMatchObject({dispatchSequence:0,lastDispatch:null,observations:[]});
    const failed = f.requests.find(request => request.queue === 'purchase_recommendation')!;
    failed.response.writeHead(503).end('private transport response must never enter observations');
    expect(await until(() => f.requests.filter(request => request.queue === 'purchase_recommendation').length === 2)).toBe(true);
    respond(f.requests.find(request => request.queue === 'merchant_transactional')!, false);
    expect(await until(() => f.requests.filter(request => request.queue === 'merchant_transactional').length === 2)).toBe(true);
    expect(await until(() => f.heartbeats.length === 2, 18000)).toBe(true);
    f.assertHealthy();
    const periodic = f.heartbeats[1];
    const expected = [
      {queue:'merchant_transactional',sequence:2,outcome:'idle',errorCode:null},
      {queue:'purchase_recommendation',sequence:1,outcome:'error',errorCode:'HTTP_ERROR'},
    ];
    expect(periodic).toMatchObject({dispatchSequence:2,lastDispatch:{queue:'merchant_transactional',outcome:'idle',errorCode:null},observations:expected});
    expect(periodic.observations).toEqual(expected);
    expect(periodic.observations.some((entry:any) => entry.queue === 'manual_experience')).toBe(false);
    expect(f.requests.find(request => request.queue === 'manual_experience')!.response.writableEnded).toBe(false);
    const savedSnapshot = JSON.stringify(periodic);
    previousProcessId = periodic.processId;
    await f.stop();
    const stopped = f.heartbeats.at(-1);
    expect(stopped).toMatchObject({stopped:true,dispatchSequence:2,observations:expected});
    expect(stopped.lastDispatch).toEqual(periodic.lastDispatch);
    expect(stopped.sequence).toBe(periodic.sequence + 1);
    expect(JSON.stringify(periodic)).toBe(savedSnapshot);
    expect(JSON.stringify(f.heartbeats)).not.toContain('private transport response');
    expect(f.heartbeats).toHaveLength(3);
  } finally { await f.close(); }
  const restarted = await fixture(() => {});
  try {
    expect(await until(() => restarted.requests.length === 7)).toBe(true);
    expect(restarted.heartbeats[0]).toMatchObject({sequence:1,dispatchSequence:0,lastDispatch:null,observations:[]});
    expect(restarted.heartbeats[0].processId).not.toBe(previousProcessId!);
    await restarted.stop();
    expect(restarted.heartbeats.at(-1)).toMatchObject({stopped:true,dispatchSequence:0,lastDispatch:null,observations:[]});
  } finally { await restarted.close(); }
}, 26000);
