import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { terminateOwnedChild } from './owned-process.mjs';

// Provider-free Auth fixture: the app still verifies through the official SDK
// and resolves live database bindings. This is not a real Supabase Auth trial.
export async function verifyTeamAccessHttp({ sql, quoteLiteral, sharedEnv, launch, freePort, waitFor, jsonRequest, dataOf, jwtSecret, proxyOrigin, ownedDatabase, postgresPort }) {
  const proxy = new URL(proxyOrigin);
  assert(proxy.protocol === 'http:' && proxy.hostname === '127.0.0.1' && !proxy.username && !proxy.password && proxy.pathname === '/' && !proxy.search && !proxy.hash, 'Team Auth fixture requires an owned loopback proxy.');
  assert(/^ambassadors_roadmap_http_[0-9]+_[0-9]+_[0-9a-f]{6}$/.test(ownedDatabase) && Number.isInteger(postgresPort) && postgresPort > 0 && postgresPort <= 65535, 'Invalid owned team fixture database.');
  assert.equal(sql(`select current_database()=${quoteLiteral(ownedDatabase)} and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=${postgresPort};`), 't', 'Team Auth fixture requires the exact caller-owned disposable database and port.');
  const fixture = ['manager_demo', 'operator_demo', 'maya'].map(actor => ({ actor, userId: randomUUID(), sessionId: randomUUID() }));
  assert.equal(sql("select count(*) from public.auth_bindings;"), '0', 'Team HTTP fixture requires an empty owned binding set.');
  for (const user of fixture) {
    const role = user.actor === 'manager_demo' ? 'manager' : user.actor === 'operator_demo' ? 'operator' : 'customer';
    sql(`insert into auth.users(id,email) values (${quoteLiteral(user.userId)}::uuid,${quoteLiteral(`${user.actor}.team@ambassadors-pilot.example`)});
      insert into auth.sessions(id,user_id,not_after) values (${quoteLiteral(user.sessionId)}::uuid,${quoteLiteral(user.userId)}::uuid,clock_timestamp()+interval '1 hour');
      insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values
      (${quoteLiteral(user.userId)}::uuid,'northline',${quoteLiteral(user.actor)},${quoteLiteral(role)},${role === 'customer' ? "'maya'" : 'null'});`);
  }
  const tokenUsers = new Map();
  for (const user of fixture) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: user.userId, session_id: user.sessionId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    user.token = `${unsigned}.${createHmac('sha256', jwtSecret).update(unsigned).digest('base64url')}`;
    tokenUsers.set(user.token, user);
  }
  let authChecks = 0;
  const provider = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://127.0.0.1').pathname;
      if (path === '/auth/v1/user') {
        const user = tokenUsers.get(request.headers.authorization?.replace(/^Bearer /, ''));
        authChecks += 1;
        response.writeHead(user ? 200 : 401, { 'content-type': 'application/json' });
        response.end(JSON.stringify(user ? { id: user.userId, aud: 'authenticated', role: 'authenticated', email: `${user.actor}.team@ambassadors-pilot.example`, app_metadata: {}, user_metadata: {}, created_at: '2026-11-04T00:00:00Z' } : { message: 'Unknown fixture token' }));
        return;
      }
      if (!path.startsWith('/rest/v1/')) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'Fixture endpoint unavailable' }));
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        assert(size <= 2 * 1024 * 1024, 'Fixture proxy body exceeded its bound.');
        chunks.push(chunk);
      }
      const headers = Object.fromEntries(['authorization', 'apikey', 'content-type', 'prefer'].filter(name => typeof request.headers[name] === 'string').map(name => [name, request.headers[name]]));
      const upstream = await fetch(proxyOrigin + request.url, { method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, signal: AbortSignal.timeout(10000) });
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
      response.end(await upstream.text());
    } catch {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'Owned fixture proxy failed' }));
    }
  });
  let app;
  try {
    await new Promise((resolve, reject) => { provider.once('error', reject); provider.listen(0, '127.0.0.1', resolve); });
    const providerOrigin = `http://127.0.0.1:${provider.address().port}`;
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    app = launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
      ...sharedEnv, AMBASSADORS_AUTH_MODE: 'supabase', AMBASSADORS_LOCAL_DEMO: 'false', AMBASSADORS_HOSTED_PILOT_ENABLED: 'true', AMBASSADORS_APP_ORIGIN: origin,
      SUPABASE_URL: providerOrigin, SUPABASE_ANON_KEY: 'provider-free-fixture-public-key',
    }, 'team hosted-mode next');
    await waitFor(`${origin}/api/health`);
    const headersFor = actor => ({ cookie: `ambassadors_auth_access=${fixture.find(user => user.actor === actor).token}` });
    const manager = headersFor('manager_demo');
    const operator = headersFor('operator_demo');
    const customer = headersFor('maya');
    const path = `${origin}/api/v1/team/access`;
    const session = await jsonRequest(`${origin}/api/v1/auth/session`, { headers: operator });
    assert.equal(dataOf(session, 'operator hosted fixture session').actorId, 'operator_demo');
    for (const headers of [operator, customer, {}]) {
      const denied = await jsonRequest(path, { headers });
      assert.equal(denied.response.status, 403, 'Non-Manager read a team roster.');
    }
    const read = await jsonRequest(path, { headers: manager });
    assert.equal(read.response.status, 200);
    assert(read.response.headers.get('cache-control')?.includes('no-store'));
    const roster = dataOf(read, 'team access roster');
    assert.equal(roster.scope, 'single_workspace');
    assert.equal(roster.mode, 'hosted');
    assert.equal(roster.items.length, 2);
    assert.deepEqual(roster.items.map(item => item.actorId).sort(), ['manager_demo', 'operator_demo']);
    const target = roster.items.find(item => item.actorId === 'operator_demo');
    assert(target.enabled && Number.isSafeInteger(target.version));
    assert(!fixture.some(user => JSON.stringify(roster).includes(user.userId)), 'Roster exposed an Auth user ID.');
    const command = { actorId: 'operator_demo', expectedVersion: target.version, idempotencyKey: `team-http-${randomUUID()}` };
    const mutation = (body, headers = manager) => jsonRequest(path + '/disable', { method: 'POST', headers: { origin, ...headers }, json: body });
    assert.equal((await mutation(command, operator)).response.status, 403);
    assert.equal((await mutation(command, customer)).response.status, 403);
    assert.equal((await mutation(command, { ...manager, origin: 'https://foreign.example' })).response.status, 403);
    assert.equal((await mutation({ ...command, expectedVersion: target.version + 1 })).response.status, 409);
    assert.equal((await mutation({ ...command, actorId: 'manager_demo' })).response.status, 403);
    const disabled = dataOf(await mutation(command), 'disable workspace access');
    assert.equal(disabled.actorId, 'operator_demo');
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.version, target.version + 1);
    assert.equal(disabled.disabledBy, 'manager_demo');
    assert.equal(disabled.replayed, false);
    const replayed = dataOf(await mutation(command), 'disable access replay');
    assert.deepEqual(replayed, { ...disabled, replayed: true });
    assert.equal((await mutation({ ...command, expectedVersion: command.expectedVersion + 1 })).response.status, 409);
    const offboarded = await jsonRequest(`${origin}/api/v1/auth/session`, { headers: operator });
    assert.equal(offboarded.response.status, 403, 'Disabled Operator still resolved a hosted session.');
    assert.equal((await jsonRequest(`${origin}/api/v1/customers/page?limit=1`, { headers: operator })).response.status, 403);
    const after = dataOf(await jsonRequest(path, { headers: manager }), 'team access after disable');
    assert.equal(after.items.find(item => item.actorId === 'operator_demo').enabled, false);
    assert(authChecks > 0, 'The official Auth SDK did not contact the owned provider fixture.');
    return { status: 'PASS_TEAM_ACCESS_HTTP', provider: 'loopback_auth_fixture', realSupabaseAuth: false, hostedMode: true, managerOnly: true, sameOrigin: true, exactVersion: true, exactReplay: true, conflictingReplayDenied: true, selfDisableDenied: true, authUserIdsRedacted: true, nextAuthorizationDenied: true, providerSessionsDeleted: false, fixtureUsers: fixture.length };
  } finally {
    if (app && app.exitCode === null && app.signalCode === null) {
      const closed = new Promise(resolve => app.once('close', resolve));
      terminateOwnedChild(app);
      const force = setTimeout(() => terminateOwnedChild(app, 'SIGKILL'), 1000);
      await closed;
      clearTimeout(force);
    }
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
  }
}
