import { createServer, type Server } from 'node:http';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const proxyScript = join(root, 'scripts', 'local-postgrest-proxy.mjs');
type ProxyChild = ChildProcessByStdio<null, Readable, Readable>;
const children: ProxyChild[] = [];
const servers: Server[] = [];

function delay(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback fixture did not expose a port.');
  servers.push(server);
  return address.port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>(resolve => server.close(() => resolve()));
  servers.splice(servers.indexOf(server), 1);
  return port;
}

async function stop(child: ProxyChild) {
  const index = children.indexOf(child);
  if (index >= 0) children.splice(index, 1);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(2_000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

async function launch(upstreamPort: number, diagnostics: boolean) {
  const proxyPort = await freePort();
  const proxy = spawn(process.execPath, [proxyScript], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      AMBASSADORS_PROXY_PORT: String(proxyPort),
      AMBASSADORS_POSTGREST_PORT: String(upstreamPort),
      AMBASSADORS_POSTGREST_DIAGNOSTICS: diagnostics ? 'true' : 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(proxy);
  let stdout = '';
  let stderr = '';
  proxy.stdout.setEncoding('utf8');
  proxy.stderr.setEncoding('utf8');
  proxy.stdout.on('data', chunk => { stdout += chunk; });
  proxy.stderr.on('data', chunk => { stderr += chunk; });
  const deadline = Date.now() + 3_000;
  while (!stdout.includes('Local PostgREST prefix adapter listening')) {
    if (proxy.exitCode !== null || proxy.signalCode !== null) throw new Error(`Proxy exited before startup: ${stderr}`);
    if (Date.now() >= deadline) throw new Error(`Proxy did not start: ${stderr}`);
    await delay(10);
  }
  return { proxy, proxyPort, getStderr: () => stderr };
}

async function waitForDiagnostic(getStderr: () => string) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const line = getStderr().trim().split(/\r?\n/).filter(Boolean).at(-1);
    if (line) return JSON.parse(line) as Record<string, unknown>;
    await delay(10);
  }
  throw new Error(`No proxy diagnostic was emitted: ${getStderr()}`);
}

afterEach(async () => {
  for (const child of children.splice(0)) await stop(child);
  for (const server of servers.splice(0)) {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

describe('local PostgREST proxy diagnostics', () => {
  it('preserves failing RPC responses while retaining only a sanitized PGRST code', async () => {
    const body = JSON.stringify({ code: 'PGRST116', message: 'private error +12025550123 token=secret-token error.message', details: 'private details '.repeat(20) });
    const upstreamPort = await listen(createServer((_, response) => {
      response.writeHead(500, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      response.end(body);
    }));
    const { proxy, proxyPort, getStderr } = await launch(upstreamPort, true);
    const response = await fetch(`http://127.0.0.1:${proxyPort}/rest/v1/rpc/private_function?select=phone%2Ctoken&rawQuery=secret-query`, {
      method: 'POST', headers: { authorization: 'Bearer private-token', 'x-private-header': 'private-header' }, body: JSON.stringify({ phone: '+12025550123', token: 'secret-token' }),
    });
    expect(response.status).toBe(500);
    expect(await response.text()).toBe(body);
    const diagnostic = await waitForDiagnostic(getStderr);
    expect(Object.keys(diagnostic).sort()).toEqual(['code', 'method', 'routeClass', 'status', 'timestamp']);
    expect(diagnostic).toMatchObject({ method: 'POST', routeClass: 'rpc', status: 500, code: 'PGRST116' });
    expect(Number.isNaN(Date.parse(String(diagnostic.timestamp)))).toBe(false);
    expect(getStderr()).not.toMatch(/12025550123|private-token|secret-query|private-header|error\.message|private details/i);
    await stop(proxy);
  });

  it('retains a valid SQLSTATE for table errors and reports transport failures safely', async () => {
    const body = JSON.stringify({ code: '23505', message: 'private duplicate +12025550124' });
    const upstream = createServer((_, response) => {
      response.writeHead(409, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      response.end(body);
    });
    const upstreamPort = await listen(upstream);
    const tableProxy = await launch(upstreamPort, true);
    const tableResponse = await fetch(`http://127.0.0.1:${tableProxy.proxyPort}/rest/v1/customers?select=phone&query=private-query`);
    expect(tableResponse.status).toBe(409);
    expect(await tableResponse.text()).toBe(body);
    const tableDiagnostic = await waitForDiagnostic(tableProxy.getStderr);
    expect(tableDiagnostic).toMatchObject({ method: 'GET', routeClass: 'table', status: 409, code: '23505' });
    expect(tableProxy.getStderr()).not.toMatch(/12025550124|private-query|private duplicate/i);
    await stop(tableProxy.proxy);
    await new Promise<void>(resolve => upstream.close(() => resolve()));

    const closedPort = await listen(createServer());
    const transportProxy = await launch(closedPort, true);
    for (const server of servers.splice(-1)) if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    const transportResponse = await fetch(`http://127.0.0.1:${transportProxy.proxyPort}/rest/v1/rpc/missing?query=secret-query`);
    expect(transportResponse.status).toBe(502);
    const transportDiagnostic = await waitForDiagnostic(transportProxy.getStderr);
    expect(Object.keys(transportDiagnostic).sort()).toEqual(['code', 'method', 'routeClass', 'status', 'timestamp']);
    expect(transportDiagnostic).toMatchObject({ method: 'GET', routeClass: 'rpc', status: 502, code: 'UPSTREAM_TRANSPORT' });
    expect(transportProxy.getStderr()).not.toMatch(/secret-query|ECONNREFUSED|127\.0\.0\.1/);
    await stop(transportProxy.proxy);
  });

  it('does not emit diagnostics when the opt-in flag is disabled', async () => {
    const body = JSON.stringify({ code: 'PGRST204', message: 'private error' });
    const upstreamPort = await listen(createServer((_, response) => {
      response.writeHead(404, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      response.end(body);
    }));
    const { proxy, proxyPort, getStderr } = await launch(upstreamPort, false);
    const response = await fetch(`http://127.0.0.1:${proxyPort}/rest/v1/customers?query=secret-query`);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(body);
    await delay(50);
    expect(getStderr()).toBe('');
    await stop(proxy);
  });

  it('does not infer a code from untrusted message or details text', async () => {
    const body = JSON.stringify({ message: 'PGRST999 23505', details: 'private details' });
    const upstreamPort = await listen(createServer((_, response) => {
      response.writeHead(500, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      response.end(body);
    }));
    const { proxy, proxyPort, getStderr } = await launch(upstreamPort, true);
    const response = await fetch(`http://127.0.0.1:${proxyPort}/rest/v1/rpc/private_function`);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe(body);
    const diagnostic = await waitForDiagnostic(getStderr);
    expect(diagnostic.code).toBe('UNKNOWN');
    await stop(proxy);
  });
});
