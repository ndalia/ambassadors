import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import http, { type Server } from 'node:http';
import { userInfo } from 'node:os';
import { Role, TaskState, type Task } from '@a2a-js/sdk';
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory, ServiceParameters, withA2AExtensions } from '@a2a-js/sdk/client';

// Opt-in: creates and drops only a new random database, never the running demo.
describe.runIf(process.env.AMBASSADORS_A2A_FEEDBACK_LIVE === 'true')('A2A feedback over real HTTP and PostgreSQL', () => {
  const database = `ambassadors_c29_http_${process.pid}_${randomBytes(4).toString('hex')}`;
  const token = randomBytes(32).toString('hex');
  const pgUser = userInfo().username;
  const pgEnv = { ...process.env };
  for (const key of Object.keys(pgEnv)) if (key.startsWith('PG')) delete pgEnv[key];
  Object.assign(pgEnv, { PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: pgUser,
    PGDATABASE: database, PGGSSENCMODE: 'disable', PGCONNECT_TIMEOUT: '3' });
  let owned = false;
  let postgrest: ChildProcess | undefined;
  let postgrestDone: Promise<void> | undefined;
  let postgrestStopped = false;
  let postgrestFailed = false;
  let proxy: Server | undefined;
  let app: Server | undefined;
  let origin = '';
  let cookie = '';
  let revision = 0;
  let makeClient: () => Promise<Awaited<ReturnType<ClientFactory['createFromUrl']>>>;
  const extension = 'urn:northline:a2a:checkpoint-control:v1';
  const sql = (input: string, target = database) => execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: `set statement_timeout='15s';\n${input}`, env: { ...pgEnv, PGDATABASE: target }, encoding: 'utf8', timeout: 20000,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
  const listen = (server: Server) => new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
  const close = (server?: Server) => new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());

  beforeAll(async () => {
    expect(database).toMatch(/^ambassadors_c29_http_[0-9]+_[a-f0-9]{8}$/);
    expect(sql("select inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
    expect(sql(`select exists(select 1 from pg_database where datname='${database}');`, 'postgres')).toBe('f');
    sql(`create database "${database}";`, 'postgres'); owned = true;
    const migrations = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort();
    sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));\n'
      + migrations.map(name => readFileSync(`supabase/migrations/${name}`, 'utf8')).join('\n'));
    sql(readFileSync('scripts/seed.sql', 'utf8'));
    sql(readFileSync('scripts/local-recommendation-feedback.sql', 'utf8')
      .replace("current_database()<>'ambassadors_demo_20261028'", `current_database()<>'${database}'`));
    const portProbe = http.createServer();
    const port = await listen(portProbe); await close(portProbe);
    const secret = randomBytes(48).toString('base64url');
    const unsigned = [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),
      Buffer.from(JSON.stringify({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url')].join('.');
    const serviceToken = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
    postgrest = spawn(process.env.AMBASSADORS_POSTGREST_BIN || '/private/tmp/ambassadors-postgrest/postgrest', [], {
      env: { ...pgEnv, PGRST_DB_URI: `postgresql://${encodeURIComponent(pgUser)}@127.0.0.1:54329/${database}`,
        PGRST_DB_SCHEMAS: 'public', PGRST_JWT_SECRET: secret, PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(port) },
      stdio: 'ignore',
    });
    postgrestDone = new Promise(resolve => {
      postgrest!.once('error', () => { postgrestFailed = true; postgrestStopped = true; resolve(); });
      postgrest!.once('close', () => { postgrestStopped = true; resolve(); });
    });
    for (let attempt = 0; ; attempt++) {
      if (postgrestFailed || postgrestStopped) throw new Error('Disposable PostgREST did not start.');
      try { if ((await fetch(`http://127.0.0.1:${port}/organizations?select=id`, { headers: { Authorization: `Bearer ${serviceToken}` } })).ok) break; } catch { /* startup */ }
      if (attempt === 79) throw new Error('Disposable PostgREST did not start.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    proxy = http.createServer((request, response) => {
      if (!request.url?.startsWith('/rest/v1/')) { response.writeHead(404).end(); return; }
      const upstream = http.request({ hostname: '127.0.0.1', port, path: request.url.slice('/rest/v1'.length), method: request.method, headers: request.headers }, result => {
        response.writeHead(result.statusCode || 502, result.headers); result.pipe(response);
      });
      upstream.on('error', () => response.writeHead(502).end()); request.pipe(upstream);
    });
    const proxyPort = await listen(proxy);
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
    vi.stubEnv('AMBASSADORS_SESSION_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('SUPABASE_URL', `http://127.0.0.1:${proxyPort}`); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', serviceToken);
    vi.stubEnv('AMBASSADORS_AGENT_TOKEN', token); vi.stubEnv('AMBASSADORS_AGENT_CUSTOMER_ID', 'maya');
    vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() + 600000).toISOString());
    vi.stubEnv('AMBASSADORS_AGENT_ALLOW_PURCHASES', 'false');
    const [{ GET: card }, { POST: a2a }, feedback, { issuePortalSession }] = await Promise.all([
      import('../../src/app/api/a2a/agent-card/route'), import('../../src/app/api/a2a/route'),
      import('../../src/app/api/portal/recommendation-feedback/route'), import('../../src/server/portal'),
    ]);
    cookie = (await issuePortalSession('maya')).cookie.split(';')[0];
    app = http.createServer(async (incoming, outgoing) => {
      try {
        const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const request = new Request(`${origin}${incoming.url}`, { method: incoming.method,
          headers: incoming.headers as Record<string, string>,
          ...(['GET', 'HEAD'].includes(incoming.method || 'GET') ? {} : { body: Buffer.concat(chunks) }) });
        const path = new URL(request.url).pathname;
        const response = path === '/api/a2a/agent-card' ? await card(request)
          : path === '/api/a2a' ? await a2a(request)
            : path === '/api/portal/recommendation-feedback' ? await (request.method === 'GET' ? feedback.GET(request) : feedback.POST(request))
              : new Response(null, { status: 404 });
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch { outgoing.writeHead(500).end(); }
    });
    origin = `http://127.0.0.1:${await listen(app)}`;
    makeClient = async () => {
      const fetchImpl: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers); headers.set('Authorization', `Bearer ${token}`);
        return fetch(input, { ...init, headers });
      };
      return new ClientFactory({ cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
        transports: [new JsonRpcTransportFactory({ fetchImpl })] }).createFromUrl(origin, '/api/a2a/agent-card');
    };
  }, 30000);

  afterAll(async () => {
    try {
      await close(app); await close(proxy);
      if (postgrest && !postgrestStopped) {
        const waitForStop = async () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([postgrestDone, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
          finally { clearTimeout(timer); }
        };
        postgrest.kill('SIGTERM'); await waitForStop();
        if (!postgrestStopped) { postgrest.kill('SIGKILL'); await waitForStop(); }
      }
    } finally {
      try { if (owned) sql(`drop database "${database}";`, 'postgres'); }
      finally { vi.unstubAllEnvs(); }
    }
  });

  const request = (task?: Task, checkpointed = false) => ({ tenant: 'northline', message: {
    messageId: randomUUID(), taskId: task?.id || '', contextId: task?.contextId || '', role: Role.ROLE_USER,
    parts: [{ content: { $case: 'data' as const, value: { customerId: 'maya', budgetCents: 15000, preferredStyles: ['minimal'],
      intent: 'recommend_and_prepare_cart', customerApprovalRequired: true } }, mediaType: 'application/json', filename: '', metadata: undefined }],
    metadata: checkpointed ? { [extension]: { executionMode: 'checkpointed', ...(task ? { expectedVersion: Number((task.metadata?.[extension] as { checkpointVersion: number }).checkpointVersion) } : {}) } } : undefined,
    extensions: checkpointed ? [extension] : [], referenceTaskIds: [],
  }, configuration: undefined, metadata: undefined });
  async function vote(productId: string, value: 'more_like_this' | 'not_for_me' | 'clear') {
    const response = await fetch(`${origin}/api/portal/recommendation-feedback`, { method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'maya', productId, value, expectedFeedbackRevision: revision, idempotencyKey: randomUUID() }) });
    expect(response.status).toBe(200);
    const body = await response.json(); revision = body.data.revision;
  }
  function proposals(task: Task): { productId: string; rationale: string }[] {
    const part = task.artifacts?.[0]?.parts?.[0];
    if (part?.content?.$case !== 'data') throw new Error('Expected saved proposals.');
    return (part.content.value as { proposals: { productId: string; rationale: string }[] }).proposals;
  }

  it('persists a customer dislike, applies it on resume, and replays the original result after later changes', async () => {
    const client = await makeClient();
    const options = { serviceParameters: ServiceParameters.create(withA2AExtensions(extension)) };
    const paused = await client.sendMessage(request(undefined, true), options) as Task;
    expect(paused.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    await vote('tee-black-01', 'not_for_me');
    const resume = request(paused, true);
    const completed = await client.sendMessage(resume, options) as Task;
    expect(completed.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(proposals(completed).some(item => item.productId === 'tee-black-01')).toBe(false);
    expect(proposals(completed).length).toBeGreaterThan(0);
    const snapshot = sql(`select snapshot::text from public.a2a_task_snapshots where task_id='${completed.id}';`);
    for (const proposal of proposals(completed)) await vote(proposal.productId, 'not_for_me');
    expect(await client.sendMessage(resume, options)).toEqual(completed);
    expect(await client.getTask({ tenant: 'northline', id: completed.id }, options)).toEqual(completed);
    expect(sql(`select snapshot::text from public.a2a_task_snapshots where task_id='${completed.id}';`)).toBe(snapshot);
    const eligible = sql("select distinct p.id from public.products p join public.inventory i on i.product_id=p.id and i.org_id=p.org_id where p.org_id='northline' and p.price_cents<=15000 and i.qty>0 order by p.id;").split('\n');
    for (const productId of eligible) await vote(productId, 'not_for_me');
    const empty = await client.sendMessage(request()) as Task;
    expect(empty.status?.state).toBe(TaskState.TASK_STATE_COMPLETED); expect(proposals(empty)).toEqual([]);
    for (const text of [JSON.stringify(completed), snapshot, JSON.stringify(empty)]) {
      expect(text).not.toMatch(/more_like_this|not_for_me|feedbackRevision|productName|PRIVATE_ANCHOR|"score"/);
    }
    expect(sql('select count(*) from public.orders;')).toBe('0');
    expect(sql('select count(*) from public.demo_consents;')).toBe('0');
  }, 30000);
});
