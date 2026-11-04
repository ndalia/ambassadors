import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { approveInput, consentInput, id, idempotencyKey, orderInput, resolveInput } from '../../src/server/validation';
import { playbookRolloutInput } from '../../src/server/playbook-rollout';
import { recoveryConsentInput, recoveryDecisionInput, recoveryProposalInput, recoveryReportInput } from '../../src/server/agents/recovery-offers';

const script = fileURLToPath(new URL('../../scripts/hosted-compatibility-journey.mjs', import.meta.url));
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it('every journey request resolves to an implemented route and uses its current request fields', () => {
  const source = ts.createSourceFile(script, readFileSync(script, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const variables = new Map<string, ts.Expression>(); const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) variables.set(node.name.text, node.initializer);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['api', 'portal', 'request'].includes(node.expression.text)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  const routes = new Set<string>(); let validatedBodies = 0;
  const portalSource = readFileSync(new URL('../../src/server/hosted-portal.ts', import.meta.url), 'utf8');
  for (const call of calls) {
    const first = call.arguments[0]; if (!first) continue;
    const path = ts.isStringLiteral(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text + first.templateSpans.map(span => '[id]' + span.literal.text).join('') : null;
    if (!path) continue;
    const adapter = (call.expression as ts.Identifier).text;
    const fullPath = (adapter === 'api' ? '/api/v1' : adapter === 'portal' ? '/api/v1/portal' : '') + path;
    const body = call.arguments[2]; const mutation = body !== undefined && !(ts.isIdentifier(body) && body.text === 'undefined'); const method = mutation ? 'POST' : 'GET';
    const pathname = fullPath.split('?')[0];
    let route = 'src/app';
    if (adapter === 'portal') route = 'src/app/api/v1/portal/[...path]';
    else for (const segment of pathname.slice(1).split('/')) route += '/' + (existsSync(new URL(`../../${route}/${segment}`, import.meta.url)) ? segment : '[id]');
    const routeUrl = new URL(`../../${route}/route.ts`, import.meta.url);
    expect(existsSync(routeUrl), `${method} ${fullPath}`).toBe(true);
    expect(readFileSync(routeUrl, 'utf8'), `${method} ${fullPath}`).toMatch(new RegExp(`export (?:async function ${method}|const ${method})`));
    routes.add(`${method} ${pathname}`);
    if (adapter === 'portal') {
      if (path.startsWith('/recovery-offers/[id]/')) expect(portalSource).toContain("path[0] === 'recovery-offers' && path[2] === 'consents'");
      else expect(portalSource, path).toContain(`case '${path.slice(1).split('?')[0]}':`);
    }
    if (!mutation || pathname.startsWith('/api/v1/auth/')) continue;
    const object = ts.isIdentifier(body) ? variables.get(body.text) : body;
    expect(object && ts.isObjectLiteralExpression(object), fullPath).toBe(true);
    if (!object || !ts.isObjectLiteralExpression(object)) continue;
    const payload: Record<string, unknown> = {};
    for (const property of object.properties) {
      expect(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)).toBe(true);
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
      const name = property.name.getText(source); const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      const samples: Record<string, unknown> = { customerId: 'maya', productId: 'dew-lip-drop', campaignId: 'dew-drop', maxPriceCents: 2400, authorizationToken: 'x'.repeat(64), idempotencyKey: 'hosted-story-contract-key', orderId: randomUUID(), expectedVersion: 1, action: 'activate', expectedActorId: 'manager_demo', policyDigest: 'a'.repeat(64) };
      payload[name] = ts.isStringLiteral(value) ? value.text : ts.isNumericLiteral(value) ? Number(value.text) : samples[name];
    }
    const schema = adapter === 'portal' && path === '/consents' ? consentInput.extend({ customerId: id.optional() }).strict()
      : adapter === 'portal' && path === '/orders' ? orderInput.extend({ customerId: id.optional() }).strict()
      : path.endsWith('/resolve') ? resolveInput
      : path.endsWith('/rollout') ? playbookRolloutInput
      : path.startsWith('/playbooks/') ? approveInput
      : path === '/recovery-cases' ? recoveryReportInput
      : path.endsWith('/proposals') ? recoveryProposalInput
      : path.endsWith('/decision') ? recoveryDecisionInput
      : path.endsWith('/consents') ? recoveryConsentInput.extend({ customerId: id.optional() }).strict() : null;
    if (schema) {
      const parsed = schema.safeParse(payload);
      const deliberatelyForgedPrice = Object.hasOwn(payload, 'priceCents');
      expect(parsed.success, `${method} ${fullPath}: ${JSON.stringify(parsed.error?.issues)}`).toBe(!deliberatelyForgedPrice);
      validatedBodies++;
    } else {
      expect(['/campaigns/preview', '/campaigns/launch']).toContain(path);
      expect(Object.keys(payload).sort()).toEqual(path.endsWith('/preview') ? ['campaignId', 'customerId'] : ['campaignId', 'idempotencyKey']);
      expect(id.safeParse(payload.campaignId).success).toBe(true);
      if (path.endsWith('/launch')) expect(idempotencyKey.safeParse(payload.idempotencyKey).success).toBe(true);
    }
  }
  expect(routes.has('GET /api/v1/campaigns')).toBe(false);
  expect(routes.has('GET /api/v1/campaigns/dew-drop/recommendations')).toBe(true);
  expect(routes.size).toBeGreaterThanOrEqual(20); expect(validatedBodies).toBeGreaterThanOrEqual(15);
  expect(readFileSync(script, 'utf8')).toContain('for (const { customer: { id: customerId } } of before.customers)');
});
it.each([[], ['--confirm-simulated-story'], ['--origin', 'https://unselected.example', '--confirm-simulated-story']].map(args => ({ args })))
  ('hosted story requires an exact selected app/project/private manifest/new journal before any I/O: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/hosted-compatibility-journey/);
  });
it.each(['http://public.example', 'https://secret:private@selected.example', 'https://selected.example/path'])('refuses unsafe origin before any credentials or remote story actions: %s', origin => {
  expect(() => execFileSync(process.execPath, [script, '--origin', origin, '--project-ref', 'abcdefghijklmnopqrst', '--credentials', '/does-not-exist', '--journal', '/does-not-exist-story', '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 }))
    .toThrow(/Use an exact HTTPS app origin or loopback HTTP origin/);
});
it('refuses an existing private run journal before login or any repeated story mutation', () => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-story-guard-`);
  try {
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
    const manifest = `${temporary}/manifest.json`; const journal = `${temporary}/existing.json`;
    writeFileSync(manifest, JSON.stringify({ projectRef: 'abcdefghijklmnopqrst', supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', status: 'complete', accounts: actors.map(actorId => ({ actorId, status: 'bound', userId: randomUUID(), email: `${actorId}@fixture.example`, password: 'fake-password-never-transmitted' })) }), { mode: 0o600 });
    writeFileSync(journal, 'EXISTING_STORY_CANARY', { mode: 0o600 });
    expect(() => execFileSync(process.execPath, [script, '--origin', 'http://127.0.0.1:1', '--project-ref', 'abcdefghijklmnopqrst', '--credentials', manifest, '--journal', journal, '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 })).toThrow(/EEXIST/);
    expect(readFileSync(journal, 'utf8')).toBe('EXISTING_STORY_CANARY');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
it.each([
  { mode: 'transport', stage: 'transport_unknown', errorName: 'TypeError', causeCode: 'ECONNRESET' },
  { mode: 'html', stage: 'response_body_unknown', errorName: 'SyntaxError', status: 503, contentType: 'text/html' },
  { mode: 'malformed', stage: 'response_body_unknown', errorName: 'SyntaxError', status: 200, contentType: 'application/json' },
  { mode: 'envelope', stage: 'invalid_envelope', errorName: 'TypeError', status: 200, contentType: 'application/json' },
])('records safe $mode diagnostics before parsing and never retries business work', fixture => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-story-diagnostic-`);
  try {
    mkdirSync(`${temporary}/app/scripts`, { recursive: true }); const isolatedScript = `${temporary}/app/scripts/hosted-compatibility-journey.mjs`; copyFileSync(script, isolatedScript);
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
    const manifest = `${temporary}/manifest.json`; const journal = `${temporary}/story.json`; const preload = `${temporary}/transport.mjs`;
    writeFileSync(manifest, JSON.stringify({ projectRef: 'abcdefghijklmnopqrst', supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', status: 'complete', accounts: actors.map(actorId => ({ actorId, status: 'bound', userId: randomUUID(), email: `${actorId}@fixture.example`, password: 'SECRET_PASSWORD_CANARY' })) }), { mode: 0o600 });
    const failure = fixture.mode === 'transport'
      ? "throw new TypeError('SECRET_TRANSPORT_CANARY',{cause:{code:'ECONNRESET',message:'SECRET_TRANSPORT_CANARY'}});"
      : `return new Response(${JSON.stringify(fixture.mode === 'html' ? '<html>SECRET_RESPONSE_CANARY</html>' : fixture.mode === 'malformed' ? '{"secret":"SECRET_RESPONSE_CANARY",' : '{"secret":"SECRET_RESPONSE_CANARY"}')},{status:${fixture.status},headers:{'content-type':${JSON.stringify(fixture.contentType)}}});`;
    const transport = `globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;
      if(path==='/api/v1/auth/config'&&init.method==='GET')return Response.json({ok:true,data:{mode:'supabase',configured:true}});
      if(path==='/api/health'&&init.method==='GET')return Response.json({ok:true,data:{service:'ambassadors',mode:'hosted_simulated',ready:true}});
      if(path!=='/api/v1/auth/login'||init.method!=='POST')throw new Error('Unexpected request');
      ${failure}};`;
    writeFileSync(preload, transport); let output = '';
    try { execFileSync(process.execPath, ['--import', preload, isolatedScript, '--origin', 'http://127.0.0.1:1', '--project-ref', 'abcdefghijklmnopqrst', '--credentials', manifest, '--journal', journal, '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 }); throw new Error('Expected the unknown request to stop the script.'); }
    catch (error) { const result = error as { stdout?: Buffer; stderr?: Buffer; status?: number }; expect(result.status).toBe(1); output = (result.stdout?.toString() ?? '') + (result.stderr?.toString() ?? ''); }
    const saved = JSON.parse(readFileSync(journal, 'utf8')); expect(saved.status).toBe('needs_attention'); expect(saved.businessMutationsAttempted).toBe(0); expect(saved.requests).toHaveLength(3);
    expect(saved.requests.slice(0, 2)).toMatchObject([
      { path: '/api/v1/auth/config', method: 'GET', effect: 'read', status: 'received', httpStatus: 200 },
      { path: '/api/health', method: 'GET', effect: 'read', status: 'received', httpStatus: 200 },
    ]);
    expect(saved.unknownStage).toMatchObject({ path: '/api/v1/auth/login', method: 'POST', effect: 'authentication', stage: fixture.stage, errorName: fixture.errorName });
    if (fixture.mode === 'transport') expect(saved.unknownStage.causeCode).toBe('ECONNRESET');
    else { expect(saved.requests[2].httpStatus).toBe(fixture.status); expect(saved.requests[2].contentType).toBe(fixture.contentType); }
    const all = output + JSON.stringify(saved) + readFileSync(`${temporary}/app/output/hosted-compatibility/journey.json`, 'utf8');
    for (const secret of ['SECRET_PASSWORD_CANARY', 'SECRET_RESPONSE_CANARY', 'SECRET_TRANSPORT_CANARY']) expect(all).not.toContain(secret);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
it.each(['config', 'health'])('stops before credentials when the %s readiness preflight fails', failure => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-story-readiness-`);
  try {
    mkdirSync(`${temporary}/app/scripts`, { recursive: true }); const isolatedScript = `${temporary}/app/scripts/hosted-compatibility-journey.mjs`; copyFileSync(script, isolatedScript);
    const actors = ['maya', 'jordan', 'priya', ...Array.from({ length: 9 }, (_, index) => `customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`), 'operator_demo', 'manager_demo'];
    const manifest = `${temporary}/manifest.json`; const journal = `${temporary}/story.json`; const preload = `${temporary}/transport.mjs`;
    writeFileSync(manifest, JSON.stringify({ projectRef: 'abcdefghijklmnopqrst', supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', status: 'complete', accounts: actors.map(actorId => ({ actorId, status: 'bound', userId: randomUUID(), email: `${actorId}@fixture.example`, password: 'SECRET_PASSWORD_CANARY' })) }), { mode: 0o600 });
    writeFileSync(preload, `globalThis.fetch=async(url,init)=>{
      if(init.method!=='GET')throw new Error('Credentials must not be sent');
      if(new URL(url).pathname==='/api/v1/auth/config')return Response.json({ok:true,data:{mode:'supabase',configured:${failure !== 'config'}}});
      return Response.json({ok:true,data:{service:'ambassadors',mode:'hosted_simulated',ready:false}});
    };`);
    expect(() => execFileSync(process.execPath, ['--import', preload, isolatedScript, '--origin', 'http://127.0.0.1:1', '--project-ref', 'abcdefghijklmnopqrst', '--credentials', manifest, '--journal', journal, '--confirm-simulated-story'], { env, stdio: 'pipe', timeout: 5000 })).toThrow();
    const saved = JSON.parse(readFileSync(journal, 'utf8'));
    expect(saved.status).toBe('needs_attention'); expect(saved.businessMutationsAttempted).toBe(0); expect(saved.receipts).toEqual([]);
    expect(saved.requests).toHaveLength(failure === 'config' ? 1 : 2);
    expect(saved.requests.every((request: { method: string; effect: string; status: string }) => request.method === 'GET' && request.effect === 'read' && request.status === 'received')).toBe(true);
    expect(saved.failure).toContain(failure === 'config' ? 'hosted_auth_ready_before_credentials' : 'persisted_hosted_workspace_ready_before_credentials');
    expect(JSON.stringify(saved)).not.toContain('SECRET_PASSWORD_CANARY');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
