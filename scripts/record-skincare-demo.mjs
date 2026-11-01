import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const resume = args.includes('--resume-human-review');
if (!args.includes('--confirm-recording-mutations') || args.some(arg => !['--confirm-recording-mutations', '--resume-human-review'].includes(arg))) throw new Error('Usage: node scripts/record-skincare-demo.mjs --confirm-recording-mutations [--resume-human-review]');
const timelineOffset = resume ? 55 : 0;
const origin = new URL(process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3016');
assert.ok(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
  && origin.pathname === '/' && !origin.username && !origin.password && !origin.search && !origin.hash, 'An exact HTTP loopback origin is required.');
const base = origin.origin;
const runtime = process.env.AMBASSADORS_PLAYWRIGHT_RUNTIME || '/private/tmp/ambassadors-recording-runtime';
const { chromium } = createRequire(join(resolve(runtime), 'package.json'))('playwright');
const output = resolve(process.env.AMBASSADORS_RECORDING_OUTPUT || 'output/dew-edit');
const historicalVideo = process.env.AMBASSADORS_TELEGRAM_PROOF_VIDEO;
mkdirSync(output, { recursive: true });
const scenes = [];
const notes = { format: 'Actual browser capture; no mocked API responses or manufactured outcomes.', viewport: { width: 1600, height: 900 },
  mode: resume ? 'Continuation of the pending purchase recorded in take1' : 'Complete three-minute flow',
  privacy: 'Only this isolated browser viewport is recorded. No personal desktop or credentials.',
  controls: ['Customer comparison', 'Explicit customer consent', 'Operator resolution', 'Manager playbook approval', 'Shipment delay and offer approval', 'Fresh second-customer purchase', 'Receipt-backed outcomes'],
  negativeChecks: ['Non-VIP drop remains unavailable', 'Confirmation remains disabled before explicit consent'], scenes };
notes.approvalReads = [];
notes.visibility = [];
writeFileSync(join(output, 'recording-inventory.json'), JSON.stringify(notes, null, 2) + '\n');

const browser = await chromium.launch({ headless: true });
let context;
let page;
let video;
let start;
let videoStart;
let cropStart = 0;
const elapsed = () => (Date.now() - start) / 1000 + timelineOffset;
async function at(second) {
  const remaining = (second - timelineOffset) * 1000 - (Date.now() - start);
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
}
function scene(name, caption) {
  const entry = { name, caption, atSeconds: Math.round((elapsed() - timelineOffset) * 1000) / 1000 };
  scenes.push(entry); console.log(JSON.stringify(entry));
}
async function go(path) {
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden);
  notes.visibility.push({ path, ...(await page.evaluate(() => ({ hidden: document.hidden, state: document.visibilityState }))) });
}
async function role(value) {
  await page.getByLabel('Role', { exact: true }).selectOption(value);
  await page.waitForURL('**/' + (value === 'manager' ? 'approvals' : 'agent-lab'));
  await page.waitForTimeout(500);
}
async function pause(milliseconds = 1500) { await page.waitForTimeout(milliseconds); }
async function customerPurchase(id, expected) {
  await go('/shop/' + encodeURIComponent(id));
  const product = page.locator('.shop-product').filter({ has: page.getByRole('heading', { name: 'Cushion Lip Veil', exact: true }) });
  await product.getByRole('button', { name: 'Choose this product', exact: true }).waitFor({ state: 'visible' });
  await pause(2000);
  await product.scrollIntoViewIfNeeded(); await pause(1200);
  await product.getByRole('button', { name: 'Choose this product', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm order', exact: true });
  assert.equal(await confirm.isDisabled(), true, 'A purchase must wait for explicit consent.');
  await pause(1200);
  await page.getByRole('checkbox', { name: /I approve this (?:simulated )?one-item order/ }).check();
  await pause(1000); await confirm.click();
  await page.getByRole('heading', { name: expected, exact: true }).waitFor();
  await pause(1500);
}
function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

try {
  // Prepare the campaign through the same controls a presenter uses, before capture.
  const prep = await browser.newContext({ viewport: notes.viewport });
  const prepPage = await prep.newPage();
  await prepPage.goto(base + '/growth');
  await prepPage.getByLabel('Role', { exact: true }).selectOption('operator');
  await prepPage.waitForURL('**/agent-lab');
  await prepPage.waitForTimeout(500);
  const healthy = await prep.request.get(base + '/api/workflows/health');
  const health = (await healthy.json()).data;
  assert.equal(health.enabled, false, 'Disable delivery workers before recording.');
  assert.equal(health.activeProcesses, 0, 'No workflow worker may be active.');
  const overview = (await (await prep.request.get(base + '/api/v1/demo/skincare/overview')).json()).data;
  assert.equal(overview.brand.name, 'Dew Edit');
  assert.equal(overview.outcomes.completedOrders, 0, 'A clean, explicitly reset skincare scenario is required.');
  assert.equal(overview.outcomes.seedHistoryOrders, 2);
  const cases = (await (await prep.request.get(base + '/api/v1/cases')).json()).data;
  assert.equal(cases.length, resume ? 1 : 0, 'Reset the isolated scenario after a failed take before recording another purchase.');
  if (resume) assert.ok(cases[0].customerId === 'maya' && cases[0].productId === 'dew-lip-drop' && cases[0].state === 'pending');
  await prepPage.goto(base + '/campaigns', { waitUntil: 'domcontentloaded' });
  await prepPage.getByRole('heading', { name: 'The Dew Drop', exact: true }).waitFor();
  const all = prepPage.getByRole('button', { name: 'Preview all customers', exact: true });
  if (await all.count() && await all.isEnabled()) {
    await all.click();
  } else if (!await all.count()) {
    const previews = prepPage.getByRole('button', { name: 'Preview recommendations', exact: true });
    while (await previews.count()) { await previews.first().click(); await prepPage.waitForTimeout(100); }
  }
  const launch = prepPage.getByRole('button', { name: /^(Record launch|Launch campaign|Launch simulated campaign)$/ });
  if (await launch.count()) {
    const saved = prepPage.waitForResponse(response => response.url() === base + '/api/v1/campaigns/launch' && response.request().method() === 'POST');
    await launch.click(); await prepPage.getByText('Launch recorded.', { exact: true }).waitFor();
    const receipt = await (await saved).json();
    assert.equal(receipt.ok, true); assert.equal(receipt.data.campaignId, 'dew-drop'); assert.ok(receipt.data.eventIds.length > 0);
    notes.launchReceipt = receipt.data;
  } else {
    await prepPage.getByText(/The Dew Drop has already been sent|This browser already received a simulated launch response/).waitFor();
    notes.launchAlreadyRecorded = true;
  }
  // Warm the actual routes without mutating commerce.
  for (const path of ['/growth', '/operator', '/approvals', '/workflows', '/shop/jordan']) await prepPage.goto(base + path);
  await prepPage.getByRole('button', { name: 'Explore the collection', exact: true }).click();
  const lockedDrop = prepPage.locator('.shop-product').filter({ has: prepPage.getByRole('heading', { name: 'Cushion Lip Veil', exact: true }) });
  assert.equal(await lockedDrop.getByRole('button', { name: 'Early access unavailable', exact: true }).isDisabled(), true);
  await prep.close();

  context = await browser.newContext({ viewport: notes.viewport, recordVideo: { dir: join(output, 'raw'), size: notes.viewport } });
  page = await context.newPage(); video = page.video(); videoStart = Date.now();
  page.on('response', async response => {
    if (!response.url().includes('/purchase-approval')) return;
    const body = await response.json().catch(() => null);
    notes.approvalReads.push({ at: new Date().toISOString(), status: response.status(), caseId: body?.data?.caseId,
      approvalStatus: body?.data?.approvalStatus, blockedReason: body?.data?.blockedReason, expiresAt: body?.data?.expiresAt });
  });
  page.setDefaultTimeout(20000);
  await go('/growth'); await role('operator'); await go('/growth');
  await page.getByRole('heading', { name: 'Customer previews', exact: true }).waitFor();
  start = Date.now(); cropStart = (start - videoStart) / 1000;
  if (!resume) {
  scene('growth', 'One launch. Twelve sample customers. A different next step for each.');
  await page.screenshot({ path: join(output, '01-growth.png'), scale: 'css' });
  await at(10);
  await page.getByRole('heading', { name: 'Customer previews', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, '02-personalization.png'), scale: 'css' });
  await at(18);
  await page.getByRole('heading', { name: 'Engage Maya', exact: true }).scrollIntoViewIfNeeded();
  scene(historicalVideo ? 'verified-engagement' : 'engagement', historicalVideo
    ? 'Live Telegram verification · earlier verification run. Delivery and reading are not confirmed.'
    : 'Send personal edits through verified contacts, respecting each customer’s messaging preference.');
  await page.screenshot({ path: join(output, '02b-verified-engagement.png'), scale: 'css' });

  await at(25);
  scene('customer-choice', 'Maya’s VIP access is checked. She explicitly approves one simulated purchase.');
  await customerPurchase('maya', 'Your request is with our team.');
  await page.screenshot({ path: join(output, '03-maya-handoff.png'), scale: 'css' });
  }

  await at(55);
  scene('human-review', 'An operator resolves the exception. A manager separately approves bounded reuse.');
  await go('/operator');
  await page.getByText(/^Active until /).waitFor();
  await page.getByRole('button', { name: 'Use resolution notes', exact: true }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('textarea')).every(input => input.value.length >= 10 && input.validity.valid));
  await pause(700);
  await page.getByRole('button', { name: 'Review resolution', exact: true }).click();
  await pause(1500);
  await page.getByRole('button', { name: 'Complete resolution and propose playbook', exact: true }).click();
  await page.getByText('Fulfillment completed.', { exact: true }).waitFor();
  await pause(2500);
  await role('manager');
  await page.getByLabel('Manager review notes', { exact: true }).fill('Reviewed reserve fulfillment under the existing policy limit. Fresh customer consent, current price and stock remain required.');
  await page.getByRole('checkbox', { name: /I reviewed the current scope/ }).check();
  await pause(1500);
  await page.getByRole('button', { name: 'Approve playbook', exact: true }).click();
  await page.getByText('Decision recorded: approved.', { exact: true }).waitFor();
  await page.screenshot({ path: join(output, '04-reviewed-playbook.png'), scale: 'css' });

  await at(92);
  scene('customer-care', 'Jordan’s saved order and preferences guide a human-approved goodwill offer.');
  await role('operator');
  await page.getByLabel('Customer', { exact: true }).selectOption('jordan');
  await go('/workflows#shipment-recovery-cases');
  const recovery = page.locator('section[aria-label="Shipment recovery cases"]');
  await recovery.getByLabel('Shipment delay evidence', { exact: true }).fill('Fictional parcel tracking shows a delivery delay. Jordan asked the team for an update.');
  await recovery.getByRole('button', { name: 'Report shipment delay', exact: true }).click();
  await recovery.getByRole('button', { name: 'Propose for manager review', exact: true }).first().click();
  await recovery.getByText('Offer proposed for manager review. It is not available to the customer yet.', { exact: true }).waitFor();
  await pause(1500);
  await role('manager');
  const reviews = page.locator('section[aria-label="Shipment recovery reviews"]');
  await reviews.getByLabel('Manager review notes', { exact: true }).fill('Approved the exact product, one-item quantity, fixed goodwill price and expiry for Jordan’s reported delivery delay.');
  await reviews.getByRole('checkbox', { name: /I reviewed this item, total, evidence, and expiry/ }).check();
  await pause(1000);
  await reviews.getByRole('button', { name: 'Approve offer', exact: true }).click();
  await reviews.getByText('Offer decision recorded: approved.', { exact: true }).waitFor();
  await go('/shop/jordan');
  await page.getByRole('heading', { name: 'Something to make the wait easier.', exact: true }).scrollIntoViewIfNeeded();
  await pause(1800);
  await page.getByRole('checkbox', { name: /I approve a new one-item purchase/ }).check();
  await page.getByRole('button', { name: 'Confirm new order', exact: true }).click();
  await page.getByText(/Offer redeemed\./).waitFor();
  await page.screenshot({ path: join(output, '05-recovery-purchase.png'), scale: 'css' });

  await at(135);
  scene('approved-reuse', 'Another eligible customer gives fresh consent. The approved procedure completes the purchase.');
  await customerPurchase('customer-00000000-0000-4000-8000-000000000004', 'Your order is confirmed.');
  await page.screenshot({ path: join(output, '06-automatic-reuse.png'), scale: 'css' });

  await at(160);
  scene('outcomes', 'Receipt-backed orders, a resolved case and approved reuse. Historical orders stay separate.');
  await go('/growth');
  await page.getByRole('heading', { name: 'Recorded outcomes', exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Refresh outcomes', exact: true }).click();
  await pause(1200);
  await page.locator('details').first().locator('summary').click();
  const outcome = (await (await context.request.get(base + '/api/v1/demo/skincare/overview')).json()).data;
  assert.equal(outcome.outcomes.completedOrders, 3);
  assert.equal(outcome.outcomes.resolvedCases, 1);
  assert.equal(outcome.outcomes.playbookReuses, 1);
  assert.equal(outcome.outcomes.seedHistoryOrders, 2);
  notes.outcomes = outcome.outcomes;
  assert.equal(outcome.outcomes.receipts.filter(receipt => receipt.productId === 'dew-lip-drop' && receipt.offer?.campaignId === 'dew-drop').length, 2);
  await page.screenshot({ path: join(output, '07-outcomes.png'), scale: 'css' });
  await at(180);
  notes.durationSeconds = elapsed() - timelineOffset; notes.cropStartSeconds = cropStart; notes.status = 'PASSED';
} catch (error) {
  notes.status = 'FAILED'; notes.error = error.message;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'recording-failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  if (context) await context.close();
  if (video) { notes.rawVideo = await video.path(); await video.saveAs(join(output, 'dew-edit-original.webm')); }
  writeFileSync(join(output, 'recording-evidence.json'), JSON.stringify(notes, null, 2) + '\n');
  await browser.close();
}

const captions = scenes.map((entry, index) => `${index + 1}\n${srtTime(entry.atSeconds)} --> ${srtTime(Math.min(entry.atSeconds + 7, scenes[index + 1]?.atSeconds ?? 180))}\n${entry.caption}\n`).join('\n');
writeFileSync(join(output, 'dew-edit-captions.srt'), captions);
const targetDuration = 180 - timelineOffset;
const duration = notes.durationSeconds < targetDuration + 3 ? targetDuration : Math.ceil(notes.durationSeconds);
const sharp = createRequire(join(process.cwd(), 'package.json'))('sharp');
let inputArgs = ['-ss', String(cropStart), '-i', join(output, 'dew-edit-original.webm')];
const filters = [];
let baseVideo = '[0:v]';
let nextInput = 1;
if (historicalVideo && !resume) {
  const banner = join(output, 'earlier-verification-label.png');
  await sharp(Buffer.from('<svg width="1600" height="58" xmlns="http://www.w3.org/2000/svg"><rect width="1600" height="58" fill="#282126"/><text x="26" y="38" fill="white" font-family="Arial,sans-serif" font-size="25">LIVE TELEGRAM VERIFICATION · EARLIER VERIFICATION RUN</text></svg>')).png().toFile(banner);
  inputArgs = ['-i', join(output, 'dew-edit-original.webm'), '-i', resolve(historicalVideo), '-i', banner];
  filters.push(`[0:v]split=2[v0][v1];[v0]trim=start=${cropStart}:end=${cropStart + 18},setpts=PTS-STARTPTS[a];[v1]trim=start=${cropStart + 25}:end=${cropStart + duration},setpts=PTS-STARTPTS[b];[1:v]trim=start=24:end=29,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=2,trim=duration=7[h];[h][2:v]overlay=0:0[hl];[a][hl][b]concat=n=3:v=1:a=0[history]`);
  baseVideo = '[history]'; nextInput = 3;
  notes.editorialHistory = { source: resolve(historicalVideo), sourceStartSeconds: 24, sourceDurationSeconds: 5, finalFrameHoldSeconds: 2,
    outputStartSeconds: 18, outputEndSeconds: 25, label: 'Live Telegram verification · earlier verification run' };
}
filters.push(`${baseVideo}pad=1600:1012:0:0:color=0x282126[caption0]`);
for (const [index, entry] of scenes.entries()) {
  const words = entry.caption.split(' '); const lines = [''];
  for (const word of words) { if ((lines.at(-1) + ' ' + word).length > 112) lines.push(word); else lines[lines.length - 1] += (lines.at(-1) ? ' ' : '') + word; }
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const image = join(output, `caption-${index + 1}.png`);
  await sharp(Buffer.from(`<svg width="1600" height="112" xmlns="http://www.w3.org/2000/svg"><rect width="1600" height="112" fill="#282126"/>${lines.map((line, lineIndex) => `<text x="26" y="${lines.length === 1 ? 43 : 31 + lineIndex * 30}" fill="white" font-family="Arial,sans-serif" font-size="25">${xml(line)}</text>`).join('')}<text x="26" y="96" fill="#cec5cb" font-family="Arial,sans-serif" font-size="17">Dew Edit sample workspace · Simulated commerce</text></svg>`)).png().toFile(image);
  inputArgs.push('-i', image);
  filters.push(`[caption${index}][${nextInput++}:v]overlay=0:900:enable='between(t,${entry.atSeconds},${scenes[index + 1]?.atSeconds ?? duration})'[caption${index + 1}]`);
}
notes.burnedCaptions = { bandHeight: 112, finalSize: { width: 1600, height: 1012 }, coversProductInterface: false, persistentDisclosure: 'Dew Edit sample workspace · Simulated commerce' };
writeFileSync(join(output, 'recording-evidence.json'), JSON.stringify(notes, null, 2) + '\n');
const conversion = spawnSync('ffmpeg', ['-y', ...inputArgs, '-filter_complex', filters.join(';'), '-map', `[caption${scenes.length}]`, '-t', String(duration),
  '-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(output, 'dew-edit-demo.mp4')], { encoding: 'utf8' });
if (conversion.status !== 0) throw new Error('Original recording saved; MP4 conversion failed: ' + conversion.stderr.slice(-1500));
console.log(JSON.stringify({ status: notes.status, durationSeconds: notes.durationSeconds, video: join(output, 'dew-edit-demo.mp4'), original: join(output, 'dew-edit-original.webm') }));
