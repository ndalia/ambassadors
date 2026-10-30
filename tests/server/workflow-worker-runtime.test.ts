import { createServer, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';

it('heartbeats independently, sanitizes malformed 200, and joins an in-flight heartbeat before stopped', async () => {
  const observations: any[] = [];
  const queueCounts = new Map<string, number>();
  let dispatchResponse: ServerResponse | undefined;
  let periodicHeartbeat: ServerResponse | undefined;
  let authErrors = 0;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer isolated-heartbeat-test-token') authErrors++;
    if (req.url?.includes('/heartbeat')) {
      let text = '';
      req.on('data', chunk => { text += chunk; });
      req.on('end', () => {
        observations.push(JSON.parse(text));
        if (observations.length === 2) periodicHeartbeat = res;
        else res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"data":{"recorded":true}}');
      });
    } else {
      const queue = new URL(req.url!, 'http://127.0.0.1').searchParams.get('queue') || 'purchase_workflow';
      queueCounts.set(queue, (queueCounts.get(queue) || 0) + 1);
      if (queue === 'purchase_transactional' && queueCounts.get(queue) === 1) dispatchResponse = res;
      else if (queue !== 'purchase_transactional' && queueCounts.get(queue) === 1) res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"data":{"processed":false}}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const child = spawn(process.execPath, ['scripts/workflow-worker.mjs'], { cwd: process.cwd(), env: {
    PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${port}`,
    AMBASSADORS_WORKFLOW_WORKER_TOKEN: 'isolated-heartbeat-test-token', AMBASSADORS_AUTH_MODE: 'local',
    AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'true',
    AMBASSADORS_OPERATOR_REPLIES_ENABLED: 'true', AMBASSADORS_CUSTOMER_REPLIES_ENABLED: 'true',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout!.on('data', chunk => { output += chunk; });
  child.stderr!.on('data', chunk => { output += chunk; });
  const until = async (predicate: () => boolean, timeout: number) => {
    const deadline = Date.now() + timeout;
    while (!predicate() && Date.now() < deadline) await wait(10);
    expect(predicate(), output).toBe(true);
  };
  try {
    await until(() => Boolean(periodicHeartbeat), 18000);
    expect(dispatchResponse).toBeDefined();
    expect(authErrors).toBe(0);
    expect(child.exitCode, output).toBeNull();
    // Six other queues completed while purchase_transactional remained blocked.
    expect(observations[1]).toMatchObject({ sequence: 2, dispatchSequence: 6, stopped: false });
    expect(observations[1].lastDispatch).toMatchObject({ outcome: 'idle', errorCode: null });
    expect(observations[1].lastDispatch.queue).not.toBe('purchase_transactional');
    dispatchResponse!.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"data":{"processed":"private-invalid-value"}}');
    await until(() => queueCounts.get('purchase_transactional') === 2, 3500);
    child.kill('SIGTERM');
    await wait(100);
    // Final stopped must wait for the already-running periodic heartbeat.
    expect(child.exitCode, output).toBeNull();
    expect(observations).toHaveLength(2);
    periodicHeartbeat!.writeHead(200).end('{}');
    await until(() => child.exitCode !== null, 2500);
    await exited;
    expect(child.exitCode, output).toBe(0);
    const final = observations.at(-1);
    expect(final).toMatchObject({ sequence: 3, stopped: true, dispatchSequence: 7, lastDispatch: { queue: 'purchase_transactional', outcome: 'error', errorCode: 'INVALID_RESPONSE' } });
    expect(final.processId).toBe(observations[0].processId);
    expect(observations).toHaveLength(3);
    expect(JSON.stringify(observations)).not.toContain('private-invalid-value');
    expect(output).not.toContain('isolated-heartbeat-test-token');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    server.closeAllConnections();
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
}, 26000);
