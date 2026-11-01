import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';

const token = 'isolated-relationship-worker-token-000';
async function until(predicate: () => boolean, timeout = 2500) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await wait(10);
  return predicate();
}
async function fixture(handle: (response: ServerResponse, count: number) => void, overrides: Record<string, string> = {}) {
  const requests: number[] = []; let authErrors = 0;
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/internal/relationship-agent/run' || req.headers.authorization !== `Bearer ${token}`) authErrors++;
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => { if (body) authErrors++; requests.push(Date.now()); handle(res, requests.length); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const child = spawn(process.execPath, ['scripts/relationship-agent-worker.mjs'], { env: {
    PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${port}`,
    AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: token, AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
    AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'true', ...overrides,
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout!.on('data', chunk => { output += chunk; }); child.stderr!.on('data', chunk => { output += chunk; });
  const exited = once(child, 'exit');
  return { requests, child, output: () => output,
    async stop() {
      child.kill('SIGTERM'); expect(await until(() => child.exitCode !== null || child.signalCode !== null), output).toBe(true);
      await exited; expect(child.exitCode, output).toBe(0); expect(authErrors).toBe(0); expect(output).not.toContain(token);
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited; server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
const respond = (res: ServerResponse, processed: boolean) => res.writeHead(200).end(JSON.stringify({ ok: true, data: { processed } }));

const invalidConfigurations: Record<string, string>[] = [
  { AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'false' }, { AMBASSADORS_AUTH_MODE: 'hosted' },
  { AMBASSADORS_LOCAL_DEMO: 'false' }, { AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: 'short' },
  { AMBASSADORS_APP_ORIGIN: 'https://127.0.0.1:1' }, { AMBASSADORS_APP_ORIGIN: 'http://example.com' },
  { AMBASSADORS_APP_ORIGIN: 'http://secret@127.0.0.1:1' }, { AMBASSADORS_APP_ORIGIN: 'http://127.0.0.1:1/path' },
  { AMBASSADORS_APP_ORIGIN: 'http://127.0.0.1:1?secret=value' }, { AMBASSADORS_APP_ORIGIN: 'not a URL' },
];
it.each(invalidConfigurations)('fails closed without requests for invalid configuration %j', async overrides => {
  const f = await fixture(res => respond(res, false), overrides);
  try {
    expect(await until(() => f.child.exitCode !== null)).toBe(true);
    expect(f.child.exitCode).not.toBe(0); expect(f.requests).toEqual([]);
    expect(f.output()).not.toContain(token); expect(f.output()).not.toContain('secret@');
  } finally { await f.close(); }
});

it('immediately continues processed work, backs off idle, and stops during cooldown', async () => {
  const f = await fixture((res, count) => respond(res, count === 1));
  try {
    expect(await until(() => f.requests.length >= 3, 3500)).toBe(true);
    expect(f.requests[1]! - f.requests[0]!).toBeLessThan(1000);
    expect(f.requests[2]! - f.requests[1]!).toBeGreaterThanOrEqual(1900);
    await f.stop(); const count = f.requests.length; await wait(100); expect(f.requests).toHaveLength(count);
  } finally { await f.close(); }
});

it.each(['http', 'json', 'shape', 'oversized'])('backs off %s failure without logging private payloads', async mode => {
  const secret = 'private-malformed-value';
  const f = await fixture(res => {
    if (mode === 'http') res.writeHead(503).end(secret);
    else if (mode === 'json') res.end(secret);
    else if (mode === 'shape') res.end(JSON.stringify({ ok: true, data: { processed: secret } }));
    else res.end(' '.repeat(66000) + secret);
  });
  try {
    expect(await until(() => f.requests.length >= 2, 3500)).toBe(true);
    expect(f.requests[1]! - f.requests[0]!).toBeGreaterThanOrEqual(1900);
    await f.stop(); expect(f.output()).not.toContain(secret);
    const code = mode === 'http' ? 'HTTP_503' : 'INVALID_RESPONSE';
    expect(f.output().trim().split('\n')).toEqual([`Relationship worker tick failed: ${code}.`]);
  } finally { await f.close(); }
});

it('aborts an in-flight tick and sends no new requests after shutdown', async () => {
  let closed = false;
  const f = await fixture(res => { res.on('close', () => { closed = true; }); });
  try {
    expect(await until(() => f.requests.length === 1)).toBe(true);
    await f.stop(); expect(await until(() => closed)).toBe(true);
    await wait(100); expect(f.requests).toHaveLength(1);
  } finally { await f.close(); }
});

it('times out a held tick before retrying and preserves one in-flight request', async () => {
  let active = 0; let peak = 0;
  const f = await fixture(res => { active++; peak = Math.max(peak, active); res.on('close', () => { active--; }); });
  try {
    expect(await until(() => f.requests.length === 2, 18500)).toBe(true);
    expect(f.requests[1]! - f.requests[0]!).toBeGreaterThanOrEqual(16500); expect(peak).toBe(1);
    await f.stop(); expect(f.output()).toContain('Relationship worker tick failed: TIMEOUT.');
  } finally { await f.close(); }
}, 21000);
