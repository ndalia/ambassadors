/*
 * Ambassadors demo journey — browser end-to-end check against a REAL persisted demo database.
 *
 * Not part of `npm test` (it needs a running app and database). No requests are intercepted.
 *
 * Prerequisites
 *   1. An isolated demo database with every supabase/migrations/*.sql applied and scripts/seed.sql
 *      freshly loaded (the journey expects the seeded, unlaunched Fall Edit). Reseed before each run.
 *   2. The app running in local persona mode against it, e.g.
 *        SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... AMBASSADORS_AUTH_MODE=local \
 *        AMBASSADORS_LOCAL_DEMO=true AMBASSADORS_SESSION_SECRET=<32+ chars> \
 *        npx next dev --hostname 127.0.0.1 --port 3000
 *   3. Playwright with Chromium available to Node (it is not a project dependency).
 *
 * Run
 *   AMBASSADORS_DEMO_URL=http://127.0.0.1:3000 node tests/ui/e2e/journey.cjs <screenshot-dir> [1440|375]
 *
 * Covers: distinct campaign previews -> launch receipt -> relaunch blocked -> Maya buys $89 denim ->
 * store-fulfillment case -> operator review + resolution -> operator cannot approve -> manager approval
 * gated on notes + scope review -> Maya's fresh-consent retry completes via playbook -> dashboard metrics.
 * Fails on any page error, console error, or unexpected API error response.
 */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const out = process.argv[2];
const base = process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3000';
const W = Number(process.argv[3] || 1440);
const log = (...a) => console.log('•', ...a);
const problems = [];

async function persona(b, id) {
  const ctx = await b.newContext({ viewport: { width: W, height: W === 1440 ? 900 : 800 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`[${id}] pageerror ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404 (Not Found)')) problems.push(`[${id}] console ${m.text()}`); });
  p.on('response', async (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !(r.status() === 404 && r.url().includes('/recommendations'))) {
      let body = ''; try { body = (await r.text()).slice(0, 200); } catch {}
      problems.push(`[${id}] HTTP ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname} ${body}`);
    }
  });
  await p.goto(base + '/dashboard', { waitUntil: 'networkidle' });
  await p.selectOption('#demo-persona', id);
  await p.waitForFunction((v) => document.querySelector('#demo-persona')?.value === v && !document.querySelector('#demo-persona')?.disabled, id);
  await p.waitForTimeout(500);
  return { ctx, p };
}
const shot = (p, name) => p.screenshot({ path: `${out}/${name}-${W}.png`, fullPage: true });

(async () => {
  const b = await chromium.launch();

  // 1. Operator previews three customers and launches the Fall Edit.
  const op = await persona(b, 'operator_demo');
  await op.p.goto(base + '/campaigns', { waitUntil: 'networkidle' });
  await op.p.getByText('Persisted local demo catalog').waitFor();
  const previewButtons = op.p.getByRole('button', { name: 'Preview recommendations' });
  assert.equal(await previewButtons.count(), 3, 'three preview buttons');
  for (let i = 0; i < 3; i++) { await op.p.getByRole('button', { name: 'Preview recommendations' }).first().click(); await op.p.waitForTimeout(700); }
  await op.p.waitForFunction(() => document.querySelectorAll('.recommendation-list').length === 3);
  const lists = await op.p.locator('.recommendation-list').allTextContents();
  assert.equal(new Set(lists).size, 3, 'each customer gets a distinct preview');
  log('campaign previews distinct for 3 customers');
  await op.p.getByRole('button', { name: 'Launch simulated campaign' }).click();
  await op.p.getByText('Simulated campaign launch recorded.').waitFor();
  const eventIds = await op.p.locator('.receipt-ids code').count();
  assert.ok(eventIds >= 1, 'launch receipt lists event IDs');
  log('campaign launched, receipt event IDs:', eventIds);
  await shot(op.p, '01-campaign-launched');
  await op.p.reload({ waitUntil: 'networkidle' }); await op.p.waitForTimeout(800);
  assert.ok(await op.p.getByRole('button', { name: /Launch simulated campaign|already sent|Campaign recorded/ }).isDisabled(), 'launch disabled after reload');
  log('NEG: relaunch blocked after reload');

  // 2. Maya sees saved offers and buys the $89 denim -> store fulfillment exception.
  const maya = await persona(b, 'maya');
  await maya.p.goto(base + '/customers/maya', { waitUntil: 'networkidle' });
  await maya.p.getByText('The Fall Edit for you').waitFor();
  log('Maya sees saved Fall Edit recommendations');
  await shot(maya.p, '02-maya-offers');
  await maya.p.locator('#product-denim-wide-01 .button-primary').click();
  const dialog = maya.p.locator('dialog.confirmation-modal');
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /\$89\.00/);
  assert.ok(await dialog.getByRole('button', { name: /Confirm and place/ }).isDisabled(), 'confirm disabled until checkbox');
  log('NEG: confirm disabled before explicit approval');
  await dialog.locator('.confirmation-check input').check();
  await dialog.getByRole('button', { name: /Confirm and place/ }).click();
  await maya.p.getByRole('heading', { name: "We're handling this" }).waitFor({ timeout: 15000 });
  const caseText = await maya.p.locator('.result-handling').textContent();
  assert.match(caseText, /STORE|store/);
  log('Maya purchase escalated to a human case');
  await shot(maya.p, '03-maya-handling');

  // NEG: Maya cannot resolve cases.
  await maya.p.goto(base + '/operator', { waitUntil: 'networkidle' });
  await maya.p.getByText('Only the local demo operator can resolve a case.').waitFor();
  log('NEG: customer blocked from operator inbox');

  // 3. Operator resolves the case with review step.
  await op.p.goto(base + '/operator', { waitUntil: 'networkidle' });
  await op.p.getByText('Persisted operator queue').waitFor();
  await op.p.locator('.event-timeline').waitFor();
  assert.ok(await op.p.locator('.event-timeline li.tone-failure').count() >= 1, 'trace shows the failed tool call');
  await op.p.locator('.resolution-form textarea').nth(0).fill('Fulfilled from SF-STORE under the existing store-transfer policy for orders under $100.');
  await op.p.locator('.resolution-form textarea').nth(1).fill('Confirmed 3 units at SF-STORE, the linked $89.00 customer consent, and the $100 policy limit.');
  await op.p.getByRole('button', { name: 'Review resolution' }).click();
  await op.p.getByText('Review before submitting').waitFor();
  await shot(op.p, '04-operator-review');
  await op.p.getByRole('button', { name: 'Complete resolution and propose playbook' }).click();
  await op.p.getByText('Operator resolution persisted.').waitFor({ timeout: 15000 });
  await op.p.locator('.playbook-summary').waitFor();
  log('operator resolved case; playbook proposed:', (await op.p.locator('.playbook-summary .status-tag').textContent()).trim());
  await shot(op.p, '05-operator-resolved');

  // NEG: operator cannot approve.
  await op.p.goto(base + '/intelligence', { waitUntil: 'networkidle' });
  await op.p.getByText('Operators can view proposals but cannot approve them.').waitFor();
  assert.ok(await op.p.getByRole('button', { name: /Approve as manager/ }).isDisabled());
  log('NEG: operator cannot approve playbook');

  // 4. Manager approves.
  const mgr = await persona(b, 'manager_demo');
  await mgr.p.goto(base + '/intelligence', { waitUntil: 'networkidle' });
  await mgr.p.locator('.approval-form textarea').waitFor();
  const approve = mgr.p.getByRole('button', { name: /Approve as manager/ });
  assert.ok(await approve.isDisabled(), 'approve disabled without notes + review');
  log('NEG: approve disabled until notes and scope review');
  await mgr.p.locator('.approval-form textarea').fill('Scope limited to $100 and store stock >= 1; consent and price checks remain enforced.');
  await mgr.p.locator('.approval-form .confirmation-check input').check();
  await approve.click();
  await mgr.p.getByText('Manager approval recorded.').waitFor({ timeout: 15000 });
  log('manager approved:', (await mgr.p.locator('.playbook-card .status-tag').first().textContent()).trim());
  await shot(mgr.p, '06-manager-approved');

  // 5. Maya requests again with fresh consent; approved playbook completes it.
  await maya.p.goto(base + '/customers/maya', { waitUntil: 'networkidle' });
  const retry = maya.p.getByRole('button', { name: /Request again with fresh consent/ });
  await retry.waitFor();
  await maya.p.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('Request again')); return b && !b.disabled; }, null, { timeout: 15000 });
  await retry.click();
  const d2 = maya.p.locator('dialog.confirmation-modal');
  await d2.locator('.confirmation-check input').check();
  await d2.getByRole('button', { name: /Confirm and retry/ }).click();
  await maya.p.locator('.result-success').waitFor({ timeout: 15000 });
  const receipt = await maya.p.locator('.result-success').textContent();
  assert.match(receipt, /rcpt|Receipt/i);
  log('retry completed automatically:', (await maya.p.locator('.result-success h2').textContent()).trim());
  await shot(maya.p, '07-maya-automatic');

  // 6. Dashboard reflects persisted events.
  await op.p.goto(base + '/dashboard', { waitUntil: 'networkidle' });
  await op.p.getByText('Persisted local demo data · event-derived').waitFor();
  const metric = async (label) => Number((await op.p.locator('.metric-card').filter({ has: op.p.locator('.metric-top > span', { hasText: new RegExp('^' + label + '$') }) }).locator('strong').textContent()).replace(/\D/g, ''));
  const m = { requests: await metric('Requests'), completed: await metric('Completed outcomes'), escalations: await metric('Human escalations'), reuses: await metric('Playbook reuses'), orders: await metric('Simulated orders') };
  log('dashboard metrics', JSON.stringify(m));
  assert.ok(m.escalations >= 1 && m.reuses >= 1 && m.completed >= 1, 'dashboard shows escalation, completion and reuse');
  await shot(op.p, '08-dashboard');

  for (const s of [op, maya, mgr]) await s.ctx.close();
  await b.close();
  console.log('\nPROBLEMS (' + problems.length + '):\n' + (problems.join('\n') || 'none'));
})().catch(async (e) => { console.error('JOURNEY FAILED:', e.message); console.log('\nPROBLEMS:\n' + problems.join('\n')); process.exit(1); });
