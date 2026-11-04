import { beforeEach, describe, expect, it, vi } from 'vitest';
import { productVisuals } from '../../src/fixtures/product-visuals';
import { createHash } from 'node:crypto';
import { AppError } from '../../src/server/errors';
import { createLocalOutreachTelegramService, TelegramApiError } from '../../src/server/notifications/local-outreach-telegram';

const now = 1_798_000_000_000;
const taskId = '11111111-1111-4111-8111-111111111111';
const principal = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: now + 3_600_000 };
const task = {
  id: taskId, agentId: 'agent', customerId: 'maya', kind: 'prepare_recommendations' as const,
  state: 'input_required' as const, version: 2, brainRevision: 0, memoryConsentId: null,
  checkpoint: { step: 'proposals_ready' as const, brainRevision: 0, memoryConsentId: null,
    proposals: { proposals: [{ productId: 'denim', priceCents: 8900, rationale: 'Matches your preferences.' }], requiresCustomerApproval: true as const, simulated: true as const } },
  stale: false, receipt: { id: 'task-receipt', taskId, kind: 'customer_agent_task' as const, action: 'checkpoint_advanced' as const, status: 'persisted' as const, createdAt: new Date(now).toISOString() },
  createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
};
const draft = { taskId, version: 2, customerId: 'maya', channel: 'sms' as const, state: 'draft' as const,
  message: 'Hi Maya, we picked Wide Leg Denim ($89.00) for you. Matches your preferences. Review your picks in Ambassadors. Any purchase needs your approval.',
  analysis: { productId: 'denim', productName: 'Wide Leg Denim', priceCents: 8900, rationale: 'Matches your preferences.', preferredStyles: ['wide-leg'], preferredColors: ['cream'], budgetCents: 15000 },
  delivery: { state: 'not_configured' as const, reason: 'No SMS sender is configured.' } };
const env = {
  NODE_ENV: 'test' as const, AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'true', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
  AMBASSADORS_SESSION_SECRET: 's'.repeat(48), TELEGRAM_BOT_TOKEN: '123456789:' + 'A'.repeat(40), TELEGRAM_CHAT_ID: '987654321',
};
const request = (method = 'POST') => new Request(`http://127.0.0.1:3000/api/v1/customer-agent/tasks/${taskId}/outreach/telegram/send`, { method });
type Config = { token: string; chatId: string; recipientMasked: string; callbackKey: Buffer };
type Keyboard = { text: string; callback_data: string }[][];
type Callback = { handleHash: string; sourceComponentId: string; actionName: string; expiresAt: string; taskVersion: number; receiptId: string; key: string };

const shoppingCandidates = [
  { productId: 'denim-wide-01', priceCents: 8900, rationale: 'A wide leg that matches the styles you saved.' },
  { productId: 'cardigan-cream-01', priceCents: 6800, rationale: 'A soft layer in your preferred neutral color.' },
  { productId: 'denim-black-01', priceCents: 8800, rationale: 'A classic option that stays within your budget.' },
  { productId: 'hoodie-charcoal-01', priceCents: 7400, rationale: 'A relaxed everyday layer.' },
  { productId: 'jacket-navy-01', priceCents: 14900, rationale: 'A versatile outer layer near your budget.' },
];
const catalogNames: Record<string, string> = {
  'denim-wide-01': 'Wide Leg Denim', 'cardigan-cream-01': 'Soft Knit Cardigan', 'denim-black-01': 'Straight Black Jeans',
  'hoodie-charcoal-01': 'Heavyweight Hoodie', 'jacket-navy-01': 'Modern Bomber',
};

const fixtureContact = async (customer: string, purpose: 'transactional' | 'proactive') => ({
  id: '00000000-0000-4000-8000-000000000001', customerId: customer, mode: 'shared_demo' as const, status: 'active' as const,
  purpose: purpose === 'proactive' ? 'transactional_and_proactive' as const : 'transactional' as const, revision: 1,
  botDigest: createHash('sha256').update(env.TELEGRAM_BOT_TOKEN!).digest('hex'), chatId: env.TELEGRAM_CHAT_ID!, recipientLabel: '…4321',
});

async function pauseFixture(options: NonNullable<Parameters<typeof fixture>[5]> = {}) {
  const f = fixture(task, true, 'proactive', true, undefined, { linked: true, ...options });
  await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-pause-fixture' });
  const data = f.api.sendPhoto.mock.calls[0]![3].flat().find(button => button.text === 'Pause recommendations')!.callback_data;
  return { f, data };
}

async function freshFixture(options: NonNullable<Parameters<typeof fixture>[5]> = {}) {
  const value = await pauseFixture(options);
  return { f: value.f, data: value.f.api.sendPhoto.mock.calls[0]![3].flat().find(button => button.text === 'Get fresh recommendations')!.callback_data };
}

function pauseCallback(f: ReturnType<typeof fixture>, data: string, options: {
  callbackId?: string; updateId?: number; messageId?: number; chat?: number; sender?: number; isBot?: boolean; omitBot?: boolean; type?: string; omitType?: boolean;
} = {}) {
  f.api.getUpdates.mockResolvedValueOnce([{ update_id: options.updateId ?? 70, callback_query: {
    id: options.callbackId ?? 'pause-callback', data, from: { id: options.sender ?? options.chat ?? 987654321,
      ...(!options.omitBot ? { is_bot: options.isBot ?? false } : {}) },
    message: { message_id: options.messageId ?? 9002, chat: { id: options.chat ?? 987654321,
      ...(!options.omitType ? { type: options.type ?? 'private' } : {}) } },
  } }]);
  return f.service.pollCallbacks();
}

describe('Telegram customer recommendation pause', () => {
  it.each([1, 2, 3, 5])('renders one first-card pause for a verified linked contact with %s candidates', async candidateCount => {
    const f = fixture(task, true, 'proactive', true, undefined, { linked: true, candidateCount });
    const preview = await f.service.getPreview(request('GET'), taskId);
    const cards = preview.productCards!;
    expect(cards.flatMap(card => card.buttons).filter(button => button.actionName === 'pause_recommendations'))
      .toEqual([{ label: 'Pause recommendations', actionName: 'pause_recommendations', sourceComponentId: 'pause-recommendations-0' }]);
    expect(cards[0].keyboardRows!.at(-1)).toEqual(['pause_recommendations']);
    expect(cards.every(card => card.buttons.length <= 7 && card.keyboardRows!.length <= 4)).toBe(true);
    expect(preview.shoppingA2uiMessages![1].updateComponents.components.length).toBeLessThanOrEqual(48);
    expect(cards.slice(1).every(card => card.buttons.every(button => button.actionName !== 'pause_recommendations'))).toBe(true);
  });

  it.each([
    { linked: false }, { linked: true, verifiedAt: '' }, { linked: true, verifiedAt: 'invalid' },
    { linked: true, verifiedAt: new Date(now + 1000).toISOString() }, { linked: true, configured: false },
  ])('keeps unsupported or unverified previews usable without a pause: %j', async options => {
    const f = fixture(task, true, 'proactive', true, undefined, options);
    const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.productCards).toHaveLength(3);
    expect(preview.productCards!.flatMap(card => card.buttons).some(button => button.actionName === 'pause_recommendations')).toBe(false);
  });

  it('issues code10 for thirty days independently of a short session and keeps shopping callbacks session-bound', async () => {
    const { f, data } = await pauseFixture({ principalExpiresAt: now + 30_000 });
    const packet = Buffer.from(data.slice(3), 'base64url');
    expect(packet).toHaveLength(31); expect(packet[17]).toBe(10); expect(packet[18]).toBe(10);
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    const registered = [...f.productCallbacks.values()].map(row => row.binding);
    expect(registered.find(row => row.actionName === 'pause_recommendations')!.expiresAt).toBe(new Date(now + 30 * 86400000).toISOString());
    expect(registered.filter(row => !['pause_recommendations', 'request_fresh_recommendations'].includes(row.actionName as string)).every(row => Date.parse(row.expiresAt as string) <= now + 30_000)).toBe(true);
    expect(f.callbacks.every(row => Date.parse(row.expiresAt) <= now + 30_000)).toBe(true);
  });

  it.each(['proactive', 'transactional', 'none'] as const)('processes a day-two pause with current preference %s without generic authority or freshness', async preference => {
    const { f, data } = await pauseFixture();
    f.setTime(now + 2 * 86400000); f.setMessagePreference(preference);
    f.setTask({ ...task, version: 99, stale: true, state: 'canceled' });
    vi.clearAllMocks();
    f.resolvePrincipal.mockRejectedValue(new Error('No browser principal may be created.'));
    f.getTask.mockRejectedValue(new Error('No task freshness read may run.'));
    f.getReasoning.mockRejectedValue(new Error('No model read may run.'));
    f.getOptionalReasoning.mockRejectedValue(new Error('No model read may run.'));
    f.getCustomerContext.mockRejectedValue(new Error('No proactive gate may run.'));
    f.resolveContact.mockRejectedValue(new Error('No generic contact resolver may run.'));
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1);
    expect(f.applyPause).toHaveBeenCalledOnce();
    expect(f.resolvePrincipal).not.toHaveBeenCalled(); expect(f.getTask).not.toHaveBeenCalled(); expect(f.getReasoning).not.toHaveBeenCalled();
    expect(f.getCustomerContext).not.toHaveBeenCalled(); expect(f.resolveContact).not.toHaveBeenCalled();
    expect(f.store.resolveCallback).not.toHaveBeenCalled(); expect(f.store.resolveProductCallback).not.toHaveBeenCalled();
    expect(f.advanceTask).not.toHaveBeenCalled(); expect(f.cancelTask).not.toHaveBeenCalled(); expect(f.applyFeedback).not.toHaveBeenCalled();
    expect(f.api.sendMessage).not.toHaveBeenCalled(); expect(f.api.sendPhoto).not.toHaveBeenCalled();
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'pause-callback',
      expect.stringContaining(preference === 'none' ? 'messages remain off' : 'Recommendations paused'));
    expect([...f.pauseReceipts.values()][0]).toMatchObject({ previousPreference: preference,
      preference: preference === 'proactive' ? 'transactional' : preference, changed: preference === 'proactive' });
  });

  it.each([30 * 86400000, 30 * 86400000 + 1000])('rejects pause at or after its signed deadline: %s', async age => {
    const { f, data } = await pauseFixture(); f.setTime(now + age);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.applyPause).not.toHaveBeenCalled();
  });

  it('continues to reject expired ordinary callbacks on day two', async () => {
    const { f } = await pauseFixture();
    const data = f.api.sendPhoto.mock.calls[0]![3][0][0].callback_data;
    f.setTime(now + 2 * 86400000);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0);
    expect(f.applyPause).not.toHaveBeenCalled(); expect(f.resolvePause).not.toHaveBeenCalled();
  });

  it.each([
    { omitType: true }, { type: 'group' }, { omitBot: true }, { isBot: true }, { sender: 111 },
    { chat: Number.MAX_SAFE_INTEGER + 1 }, { chat: 0 }, { messageId: 0 }, { updateId: -1 },
  ])('rejects missing or unsafe private sender evidence before pause resolution: %j', async evidence => {
    const { f, data } = await pauseFixture();
    expect((await pauseCallback(f, data, evidence)).actionsProcessed).toBe(0);
    expect(f.resolvePause).not.toHaveBeenCalled(); expect(f.applyPause).not.toHaveBeenCalled();
  });

  it('rejects a changed MAC even if a transport mock returns the original registered binding', async () => {
    const { f, data } = await pauseFixture();
    const original = await f.resolvePause({ handleHash: createHash('sha256').update(data).digest('hex') });
    f.resolvePause.mockResolvedValue(original);
    const bytes = Buffer.from(data.slice(3), 'base64url'); bytes[30] ^= 1;
    expect((await pauseCallback(f, 'a2.' + bytes.toString('base64url'))).actionsProcessed).toBe(0);
    expect(f.applyPause).not.toHaveBeenCalled();
  });

  it.each(['message', 'contact revision', 'contact purpose', 'source', 'child', 'action', 'feedback revision'])('rejects a mismatched %s binding before apply', async field => {
    const { f, data } = await pauseFixture();
    const original = await f.resolvePause({ handleHash: createHash('sha256').update(data).digest('hex') });
    const binding = { ...original };
    if (field === 'message') binding.messageId = '9003';
    if (field === 'contact revision') binding.contactRevision = 2;
    if (field === 'contact purpose') binding.contactPurpose = 'transactional';
    if (field === 'source') binding.sourceComponentId = 'pause-recommendations-1';
    if (field === 'child') delete binding.childReceiptId;
    if (field === 'action') binding.actionName = 'choose_product';
    if (field === 'feedback revision') binding.expectedFeedbackRevision = 0;
    f.resolvePause.mockResolvedValue(binding);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.applyPause).not.toHaveBeenCalled();
  });

  it('uses the dedicated live-contact denial without falling through to generic resolution', async () => {
    const { f, data } = await pauseFixture(); f.setPauseAllowed(false);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0);
    expect(f.applyPause).not.toHaveBeenCalled(); expect(f.store.resolveCallback).not.toHaveBeenCalled(); expect(f.store.resolveProductCallback).not.toHaveBeenCalled();
  });

  it('acknowledges a historical handle replay without claiming a renewed pause or overwriting re-enable', async () => {
    const { f, data } = await pauseFixture();
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1);
    const original = structuredClone([...f.pauseReceipts.values()][0]);
    f.setMessagePreference('proactive');
    expect((await pauseCallback(f, data, { callbackId: 'later-callback', updateId: 71 })).actionsProcessed).toBe(1);
    expect([...f.pauseReceipts.values()][0]).toEqual(original);
    expect(await f.getCustomerContext()).toEqual({ messagePreference: 'proactive' });
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'later-callback',
      'This pause request was already processed. Check Ambassadors for your current preference.');
  });

  it('keeps a saved pause when acknowledgement fails and recovers its receipt on retry', async () => {
    const { f, data } = await pauseFixture();
    f.api.answerCallbackQuery.mockRejectedValueOnce(new Error('Acknowledgement lost.'));
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1);
    expect(await f.getCustomerContext()).toEqual({ messagePreference: 'transactional' });
    expect(f.pauseReceipts.size).toBe(1);
    expect((await pauseCallback(f, data, { callbackId: 'retry-after-lost-ack', updateId: 71 })).actionsProcessed).toBe(1);
    expect(f.pauseReceipts.size).toBe(1);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'retry-after-lost-ack', expect.stringContaining('already processed'));
  });
});

describe('Telegram explicit fresh recommendation requests', () => {
  it('issues only the first linked-card replacement as code11 without a feedback revision or shopping session expiry', async () => {
    const { f, data } = await freshFixture({ principalExpiresAt: now + 30_000 });
    const bytes = Buffer.from(data.slice(3), 'base64url'); expect(bytes[17]).toBe(11); expect(bytes[18]).toBe(11);
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    const entries = [...f.productCallbacks.values()].map(row => row.binding);
    const fresh = entries.filter(row => row.actionName === 'request_fresh_recommendations');
    expect(fresh).toHaveLength(1); expect(fresh[0]).toMatchObject({ sourceComponentId: 'fresh-recommendations-0', expiresAt: new Date(now + 30 * 86400000).toISOString() });
    expect(fresh[0]).not.toHaveProperty('expectedFeedbackRevision');
    expect(entries.filter(row => row.actionName === 'show_updated_picks')).toHaveLength(2);
    expect(f.api.sendPhoto.mock.calls.every(call => call[3].length <= 4 && call[3].flat().length <= 7)).toBe(true);
  });

  it('keeps shared-demo cards on the legacy one-hour refresh action', async () => {
    const f = fixture(task, true); const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.productCards!.flatMap(card => card.buttons).some(button => button.actionName === 'request_fresh_recommendations')).toBe(false);
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'fresh-shared-legacy' });
    expect([...f.productCallbacks.values()].filter(row => row.binding.actionName === 'show_updated_picks').every(row => Date.parse(row.binding.expiresAt as string) <= now + 3600000)).toBe(true);
  });

  it('queues a day-two request from exact source evidence without a shopping principal, task, model or immediate send', async () => {
    const { f, data } = await freshFixture(); f.setTime(now + 2 * 86400000); f.setTask({ ...task, stale: true, version: 99 });
    vi.clearAllMocks();
    f.resolvePrincipal.mockRejectedValue(new Error('No shopping principal.')); f.getTask.mockRejectedValue(new Error('No freshness read.'));
    f.getReasoning.mockRejectedValue(new Error('No model.')); f.getOptionalReasoning.mockRejectedValue(new Error('No model.'));
    f.getCustomerContext.mockRejectedValue(new Error('SQL owns current policy.')); f.resolveContact.mockRejectedValue(new Error('No generic contact resolver.'));
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1);
    expect(f.requestFresh).toHaveBeenCalledOnce(); expect(f.resolveFresh).toHaveBeenCalledOnce(); expect(f.resolvePause).not.toHaveBeenCalled();
    expect(f.resolvePrincipal).not.toHaveBeenCalled(); expect(f.getTask).not.toHaveBeenCalled(); expect(f.getReasoning).not.toHaveBeenCalled();
    expect(f.getCustomerContext).not.toHaveBeenCalled(); expect(f.resolveContact).not.toHaveBeenCalled();
    expect(f.store.resolveCallback).not.toHaveBeenCalled(); expect(f.store.resolveProductCallback).not.toHaveBeenCalled();
    expect(f.api.sendPhoto).not.toHaveBeenCalled(); expect(f.api.sendMessage).not.toHaveBeenCalled(); expect(f.applyFeedback).not.toHaveBeenCalled(); expect(f.applyPause).not.toHaveBeenCalled();
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'pause-callback', expect.stringContaining('Fresh recommendations requested'));
  });

  it.each([30 * 86400000, 30 * 86400000 + 1])('rejects request handles at or after the thirty-day deadline: %s', async age => {
    const { f, data } = await freshFixture(); f.setTime(now + age);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.requestFresh).not.toHaveBeenCalled();
  });

  it.each([{ omitType: true }, { type: 'group' }, { omitBot: true }, { isBot: true }, { sender: 111 }, { chat: Number.MAX_SAFE_INTEGER + 1 }])('requires exact safe private nonbot identity before resolving a fresh request: %j', async evidence => {
    const { f, data } = await freshFixture(); expect((await pauseCallback(f, data, evidence)).actionsProcessed).toBe(0);
    expect(f.resolveFresh).not.toHaveBeenCalled(); expect(f.requestFresh).not.toHaveBeenCalled();
  });

  it('verifies the signed packet before consumption even if a resolver mock returns the original binding for a tampered MAC', async () => {
    const { f, data } = await freshFixture();
    const original = await f.resolveFresh({ handleHash: createHash('sha256').update(data).digest('hex') });
    f.resolveFresh.mockResolvedValue(original); const bytes = Buffer.from(data.slice(3), 'base64url'); bytes[30] ^= 1;
    expect((await pauseCallback(f, 'a2.' + bytes.toString('base64url'))).actionsProcessed).toBe(0); expect(f.requestFresh).not.toHaveBeenCalled();
  });

  it.each(['message', 'source', 'feedback revision', 'child', 'contact', 'purpose'])('rejects a mismatched fresh %s binding', async field => {
    const { f, data } = await freshFixture();
    const original = await f.resolveFresh({ handleHash: createHash('sha256').update(data).digest('hex') }); const binding = { ...original };
    if (field === 'message') binding.messageId = '9999';
    if (field === 'source') binding.sourceComponentId = 'fresh-recommendations-1';
    if (field === 'feedback revision') binding.expectedFeedbackRevision = 8;
    if (field === 'child') delete binding.childReceiptId;
    if (field === 'contact') binding.contactRevision = 2;
    if (field === 'purpose') binding.contactPurpose = 'transactional';
    f.resolveFresh.mockResolvedValue(binding);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.requestFresh).not.toHaveBeenCalled();
  });

  it('recovers the original command status on handle replay without queueing or sending another request', async () => {
    const { f, data } = await freshFixture(); await pauseCallback(f, data);
    const command = [...f.freshCommands.values()][0]; command.state = 'needs_attention'; command.reasonCode = 'PROVIDER_OUTCOME_UNKNOWN';
    expect((await pauseCallback(f, data, { callbackId: 'repeat-fresh', updateId: 71 })).actionsProcessed).toBe(1);
    expect(f.freshCommands.size).toBe(1);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'repeat-fresh', expect.stringContaining('status: needs_attention'));
    expect(f.api.sendMessage).toHaveBeenCalledOnce(); expect(f.api.sendPhoto).toHaveBeenCalledTimes(3);
  });

  it('explains the saved empty result on a new press without renewing the handle, command or sending a message',async()=>{
    const {f,data}=await freshFixture();await pauseCallback(f,data);
    const command=[...f.freshCommands.values()][0];command.state='skipped';command.reasonCode='NO_RECOMMENDATIONS';
    vi.clearAllMocks();
    expect((await pauseCallback(f,data,{callbackId:'fresh-empty-saved',updateId:71})).actionsProcessed).toBe(1);
    expect(f.freshCommands.size).toBe(1);expect(f.requestFresh).toHaveBeenCalledOnce();
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(),'fresh-empty-saved','No eligible picks in this saved edit. Open Ambassadors on the web to review or edit your saved choices.');
    for(const mock of [f.api.sendMessage,f.api.sendPhoto,f.getTask,f.resolvePrincipal,f.getReasoning,f.getOptionalReasoning])expect(mock).not.toHaveBeenCalled();
  });
  it.each([['skipped','POLICY_BLOCKED'],['needs_attention','NO_RECOMMENDATIONS'],['accepted','NO_RECOMMENDATIONS'],['failed','NO_RECOMMENDATIONS']])('keeps existing acknowledgment for status %s / reason %s',async(state,reason)=>{
    const {f,data}=await freshFixture();await pauseCallback(f,data);const command=[...f.freshCommands.values()][0];command.state=state;command.reasonCode=reason;
    vi.clearAllMocks();await pauseCallback(f,data,{callbackId:'fresh-other-saved',updateId:71});
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(),'fresh-other-saved',`This request was already recorded (status: ${state}). It will not create another request.`);
    expect(f.freshCommands.size).toBe(1);expect(f.api.sendMessage).not.toHaveBeenCalled();expect(f.api.sendPhoto).not.toHaveBeenCalled();
  });
  it('preserves original stored callback replay before a distinct new press explains the saved empty outcome',async()=>{
    const {f,data}=await freshFixture();await pauseCallback(f,data);
    const stored=structuredClone(await f.requestFresh.mock.results[0]!.value);
    const command=[...f.freshCommands.values()][0];command.state='skipped';command.reasonCode='NO_RECOMMENDATIONS';
    f.requestFresh.mockResolvedValueOnce(stored);vi.clearAllMocks();
    await pauseCallback(f,data);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(),'pause-callback','Fresh recommendations requested. Delivery follows your current preferences.');
    await pauseCallback(f,data,{callbackId:'fresh-empty-after-replay',updateId:71});
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(),'fresh-empty-after-replay',expect.stringContaining('No eligible picks in this saved edit.'));
    expect(f.freshCommands.size).toBe(1);expect(f.api.sendMessage).not.toHaveBeenCalled();expect(f.api.sendPhoto).not.toHaveBeenCalled();
  });
  it('acknowledges another unresolved request without consuming this handle or doing provider work', async () => {
    const { f, data } = await freshFixture(); f.setFreshInProgress(true); vi.clearAllMocks();
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1); expect(f.freshCommands.size).toBe(0);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'pause-callback', expect.stringContaining('already in progress'));
    expect(f.api.sendMessage).not.toHaveBeenCalled(); expect(f.api.sendPhoto).not.toHaveBeenCalled();
  });

  it('does not undo a saved request when its acknowledgement is lost', async () => {
    const { f, data } = await freshFixture(); f.api.answerCallbackQuery.mockRejectedValueOnce(new Error('Lost ack.'));
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(1); expect(f.freshCommands.size).toBe(1);
    expect((await pauseCallback(f, data, { callbackId: 'fresh-after-lost-ack', updateId: 71 })).actionsProcessed).toBe(1);
    expect(f.freshCommands.size).toBe(1);
  });

  it('uses the dedicated live policy/contact denial without falling through to shopping', async () => {
    const { f, data } = await freshFixture(); f.setPauseAllowed(false);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.requestFresh).not.toHaveBeenCalled();
    expect(f.store.resolveCallback).not.toHaveBeenCalled(); expect(f.store.resolveProductCallback).not.toHaveBeenCalled();
  });

  it('guides an expired legacy refresh to the new action without claiming a specific stale cause', async () => {
    const f = fixture(task, true); await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'legacy-expired-guide' });
    const data = f.api.sendPhoto.mock.calls[0]![3][2][1].callback_data; f.setTime(now + 2 * 86400000);
    expect((await pauseCallback(f, data)).actionsProcessed).toBe(0); expect(f.requestFresh).not.toHaveBeenCalled(); expect(f.applyFeedback).not.toHaveBeenCalled();
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'pause-callback',
      'This button is unavailable. Use Get fresh recommendations on a supported card, or open Ambassadors.');
  });
});

function fixture(startTask: any = task, withShopping = false, initialMessagePreference: 'proactive' | 'transactional' | 'none' = 'proactive', modelKey = true, afterEffect?: () => Promise<void>,
  pauseOptions: { linked?: boolean; verifiedAt?: string; candidateCount?: number; principalExpiresAt?: number; configured?: boolean } = {}) {
  let activeTask: any = startTask;
  let messagePreference = initialMessagePreference;
  let clock = now;
  let pauseAllowed = true;
  const rows = new Map<string, Record<string, unknown>>();
  const childRows = new Map<string, Record<string, unknown>>();
  const callbacks: Callback[] = [];
  const productCallbacks = new Map<string, { binding: Record<string, unknown>; childId: string }>();
  let receiptCount = 0;
  let messageCount = 9000;
  const applyFeedback = vi.fn(async (_input: unknown, _refresh: boolean) => undefined);
  const store = {
    dispatchGuard: vi.fn(async () => true),
    noteIntro: vi.fn(async (input: { idempotencyKey: string; messageId: string | null }) => {
      const old = rows.get(input.idempotencyKey)!;
      rows.set(input.idempotencyKey, { ...old, messageId: input.messageId, providerStatus: 'intro_accepted' });
    }),
    reserve: vi.fn(async (input: { taskId: string; taskVersion: number; idempotencyKey: string; callbacks: Array<{ handleHash: string; sourceComponentId: string; actionName: string; expiresAt: string }> }) => {
      const previous = rows.get(input.idempotencyKey);
      if (previous) return { ...previous, newlyReserved: false };
      receiptCount++;
      const id = `22222222-2222-4222-8222-${String(receiptCount).padStart(12, '0')}`;
      const row = { id, taskId: input.taskId, customerId: 'maya', taskVersion: input.taskVersion, status: 'sending',
        messageId: null, providerStatus: null, errorCode: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), newlyReserved: true };
      rows.set(input.idempotencyKey, row);
      for (const callback of input.callbacks) callbacks.push({ ...callback, taskVersion: input.taskVersion, receiptId: id, key: input.idempotencyKey });
      return row;
    }),
    settle: vi.fn(async (input: { idempotencyKey: string; status: string; messageId: string | null; errorCode: string | null }) => {
      const old = rows.get(input.idempotencyKey)!;
      const row = { ...old, status: input.status, messageId: input.messageId ?? old.messageId, providerStatus: input.status, errorCode: input.errorCode, newlyReserved: false };
      rows.set(input.idempotencyKey, row);
      return row;
    }),
    get: vi.fn(async (input: { id: string }) => [...rows.values()].find(row => row.id === input.id)),
    resolveCallback: vi.fn(async (input: { handleHash: string }) => {
      const callback = callbacks.find(item => item.handleHash === input.handleHash);
      const row = callback && rows.get(callback.key);
      if (!callback || !row || row.status !== 'accepted' || !row.messageId) throw new AppError('NOT_FOUND', 'Missing callback.');
      return { taskId, customerId: 'maya', taskVersion: callback.taskVersion, sourceComponentId: callback.sourceComponentId,
        actionName: callback.actionName, receiptId: callback.receiptId, expiresAt: callback.expiresAt, messageId: row.messageId };
    }),
    childReserve: vi.fn(async (input: any) => {
      if (!withShopping) throw new Error('product reservation was not expected in this test');
      const previous = [...childRows.values()].find(row => row.idempotencyKey === input.idempotencyKey);
      if (previous) { const { idempotencyKey: _, ...receipt } = previous; return { ...receipt, newlyReserved: false }; }
      receiptCount++;
      const id = `33333333-3333-4333-8333-${String(receiptCount).padStart(12, '0')}`;
      const row = { id, idempotencyKey: input.idempotencyKey, parentReceiptId: input.parentId, taskId: input.taskId,
        customerId: 'maya', taskVersion: input.taskVersion, productId: input.productId, status: 'sending', messageId: null,
        providerStatus: null, errorCode: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), newlyReserved: true };
      childRows.set(id, row);
      for (const callback of input.callbacks) {
        const { handleHash: _, ...bindingCallback } = callback;
        productCallbacks.set(callback.handleHash, { childId: id,
        binding: { ...bindingCallback, taskId: input.taskId, customerId: 'maya', taskVersion: input.taskVersion,
          productId: input.productId, childReceiptId: id, receiptId: input.parentId } });
      }
      const { idempotencyKey: _, ...receipt } = row as any;
      return receipt;
    }),
    childSettle: vi.fn(async (input: any) => {
      const old = childRows.get(input.id)!;
      const row = { ...old, status: input.status, messageId: input.messageId, providerStatus: input.status,
        errorCode: input.errorCode, newlyReserved: false };
      childRows.set(input.id, row);
      const { idempotencyKey: _, ...receipt } = row as any;
      return receipt;
    }),
    resolveProductCallback: vi.fn(async (input: { handleHash: string }) => {
      const item = productCallbacks.get(input.handleHash);
      const row = item && childRows.get(item.childId);
      if (!item || !row || row.status !== 'accepted' || !row.messageId) throw new AppError('NOT_FOUND', 'Missing product callback.');
      return { ...item.binding, expiresAt: item.binding.expiresAt, messageId: row.messageId };
    }),
    getOffset: vi.fn(async () => 0),
    setOffset: vi.fn(async (_digest: string, offset: number) => offset),
  };
  const resolvePause = vi.fn(async (input: { handleHash: string }): Promise<Record<string, unknown>> => {
    const item = productCallbacks.get(input.handleHash);
    const row = item && childRows.get(item.childId);
    if (!pauseAllowed || !item || !row || row.status !== 'accepted' || !row.messageId) throw new AppError('NOT_FOUND', 'Pause source is unavailable.');
    return { ...item.binding, messageId: row.messageId };
  });
  const pauseReceipts = new Map<string, Record<string, unknown>>();
  const applyPause = vi.fn(async (input: { handleHash: string }) => {
    const old = pauseReceipts.get(input.handleHash);
    if (old) return { ...old, replayed: true };
    const source = productCallbacks.get(input.handleHash)!;
    const previousPreference = messagePreference;
    if (messagePreference === 'proactive') messagePreference = 'transactional';
    const changed = previousPreference !== messagePreference;
    const receipt = { id: '44444444-4444-4444-8444-444444444444', customerId: 'maya', childReceiptId: source.childId,
      previousPreference, preference: messagePreference, changed, replayed: false,
      previousContextRevision: 3, contextRevision: changed ? 4 : 3, appliedAt: new Date(clock).toISOString() };
    pauseReceipts.set(input.handleHash, receipt);
    return receipt;
  });
  const resolveFresh = vi.fn(async (input: { handleHash: string }) => resolvePause.getMockImplementation()!(input));
  let freshInProgress = false;
  const freshCommands = new Map<string, Record<string, unknown>>();
  const requestFresh = vi.fn(async (input: { handleHash: string }) => {
    const source = productCallbacks.get(input.handleHash)!;
    const previous = freshCommands.get(input.handleHash);
    if (previous) return { outcome: 'already_requested', customerId: 'maya', childReceiptId: source.childId, command: previous };
    if (freshInProgress) return { outcome: 'request_in_progress', customerId: 'maya', childReceiptId: source.childId, command: null };
    const command = { id: '55555555-5555-4555-8555-555555555555', customerId: 'maya', sourceTaskId: taskId,
      sourceProductId: source.binding.productId, sourceReceiptId: source.childId, feedbackRevision: 8, brainRevision: 12,
      state: 'queued', step: 'queued', version: 0, reasonCode: null, taskId: null, taskVersion: null,
      reasoningReceiptId: null, deliveryReceiptId: null, createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(),
      origin: 'fresh_request', expiresAt: new Date(clock + 15 * 60 * 1000).toISOString(), disposition: null };
    freshCommands.set(input.handleHash, command);
    return { outcome: 'requested', customerId: 'maya', childReceiptId: source.childId, command };
  });
  const api = {
    sendMessage: vi.fn(async (_config: Config, _text: string, _keyboard: Keyboard) => ({ messageId: String(++messageCount) })),
    sendPhoto: vi.fn(async (_config: Config, _photoUrl: string, _caption: string, _keyboard: Keyboard) => ({ messageId: String(++messageCount) })),
    editMessageCaption: vi.fn(async (_config: Config, _messageId: string, _caption: string) => undefined),
    getUpdates: vi.fn(async (_config: Config, _offset: number) => [] as Array<{ update_id: number; callback_query?: { id: string; data?: string; from: { id: number; is_bot?: boolean }; message?: { message_id: number; chat: { id: number; type?: string } } } }>),
    answerCallbackQuery: vi.fn(async (_config: Config, _id: string, _text: string) => undefined),
  };
  const advanceTask = vi.fn(async (_principal: unknown, _id: string, _input: unknown) => {
    activeTask = activeTask.state === 'queued'
      ? { ...task, state: 'running', version: activeTask.version + 1, checkpoint: { ...task.checkpoint, step: 'profile_loaded' as const } }
      : { ...task, state: 'input_required', version: activeTask.version + 1 };
    return activeTask;
  });
  const cancelTask = vi.fn(async (_principal: unknown, _id: string, _input: unknown) => {
    activeTask = { ...activeTask, state: 'canceled' };
    return activeTask;
  });
  const catalog = shoppingCandidates.map(candidate => ({ product: { id: candidate.productId, name: catalogNames[candidate.productId],
    priceCents: candidate.priceCents }, onlineQty: 5, storeQty: 0 }));
  const candidates = shoppingCandidates.slice(0, pauseOptions.candidateCount ?? shoppingCandidates.length);
  const reasoning = { status: 'ready', taskVersion: startTask.version,
    result: { summary: 'These match the customer profile.', topProductId: shoppingCandidates[0]!.productId,
      message: 'Maya, these five picks match the styles and colors you saved.', candidateRationales: candidates,
      metadata: { model: 'gpt-5.4-mini', responseId: 'resp_mock', inputTokens: 100, outputTokens: 80 } } };
  const getCustomerContext = vi.fn(async () => ({ messagePreference }));
  const getCustomer = vi.fn(async () => ({ id: 'maya', name: 'Maya', consented: true, budgetCents: 15000 }));
  const getInventoryByIds = vi.fn(async (ids: string[]) => catalog.filter(item => ids.includes(item.product.id)));
  const getTask = vi.fn(async () => activeTask);
  const resolvePrincipal = vi.fn(async () => ({ ...principal, expiresAt: pauseOptions.principalExpiresAt ?? principal.expiresAt }));
  const getOptionalReasoning = vi.fn(async () => withShopping ? reasoning : null);
  const getReasoning = vi.fn(async () => reasoning);
  const resolveContact = vi.fn(async (customer: string, purpose: 'transactional' | 'proactive') => ({ ...await fixtureContact(customer, purpose),
    ...(pauseOptions.linked ? { mode: 'customer_linked' as const, verifiedAt: pauseOptions.verifiedAt ?? new Date(now).toISOString() } : {}) }));
  const service = createLocalOutreachTelegramService({
    env: () => ({ ...env, ...(pauseOptions.configured === false ? { TELEGRAM_BOT_TOKEN: '' } : {}), ...(withShopping && modelKey ? { OPENAI_API_KEY: 'test-key-present' } : {}) }), now: () => clock, assertLocalRequest: vi.fn(), assertSameOrigin: vi.fn(),
    resolvePrincipal, getTask, getDraft: async () => draft,
    getOptionalReasoning: getOptionalReasoning as never,
    getReasoning: getReasoning as never,
    getCustomerContext: getCustomerContext as never,
    getRecommendationFeedback: (async () => ({ customerId: 'maya', revision: 0, feedback: [] })) as never,
    getCustomer: getCustomer as never,
    getInventoryByIds: getInventoryByIds as never,
    resolveContact,
    recordSelection: (async (_principal: unknown, id: string, input: { expectedVersion: number; productId: string }) => ({ id: 'selection-1',
      taskId: id, taskVersion: input.expectedVersion, customerId: 'maya', productId: input.productId,
      priceCents: shoppingCandidates.find(item => item.productId === input.productId)!.priceCents,
      state: 'selected' as const, purchaseApprovalRequired: true as const, createdAt: new Date(now).toISOString() })) as never,
    advanceTask: advanceTask as never, cancelTask: cancelTask as never, store, api, afterEffect, applyFeedback,
    resolvePause, applyPause: applyPause as never,
    resolveFresh, requestFresh: requestFresh as never,
  });
  return { service, store, api, getCustomer, getInventoryByIds, catalog, advanceTask, cancelTask, callbacks, productCallbacks, childRows, applyFeedback,
    resolvePause, applyPause, pauseReceipts, resolvePrincipal, getTask, getOptionalReasoning, getReasoning, resolveContact,
    resolveFresh, requestFresh, freshCommands, setFreshInProgress(value: boolean) { freshInProgress = value; },
    setTime(value: number) { clock = value; }, setPauseAllowed(value: boolean) { pauseAllowed = value; },
    get rows() { return rows; }, setTask(value: any) { activeTask = value; },
    setMessagePreference(value: 'proactive' | 'transactional' | 'none') { messagePreference = value; }, getCustomerContext };
}

describe('local Telegram outreach', () => {
  beforeEach(() => vi.clearAllMocks());

  it('stops a stale intro before contacting Telegram', async () => {
    const f = fixture();
    f.store.dispatchGuard.mockResolvedValueOnce(false);
    await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-stale-intro' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.api.sendMessage).not.toHaveBeenCalled();
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorCode: 'STALE_RECOMMENDATION' }));
  });
  it.each(['rotate', 'disable'] as const)('does not send an intro when transport changes during final guard: %s', async change => {
    const f = fixture(); const oldToken = env.TELEGRAM_BOT_TOKEN; const oldEnabled = env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED;
    f.store.dispatchGuard.mockImplementationOnce(async () => { await Promise.resolve(); if (change === 'rotate') env.TELEGRAM_BOT_TOKEN = '999999999:' + 'B'.repeat(40); else env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED = 'false'; return true; });
    try {
      await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: `telegram-intro-transport-${change}` })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(f.api.sendMessage).not.toHaveBeenCalled();
    } finally { env.TELEGRAM_BOT_TOKEN = oldToken; env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED = oldEnabled; }
  });
  it.each(['rotate', 'disable'] as const)('does not send cards when transport changes during their final guard: %s', async change => {
    const f = fixture(task, true); const oldToken = env.TELEGRAM_BOT_TOKEN; const oldEnabled = env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED;
    f.store.dispatchGuard.mockResolvedValueOnce(true).mockImplementation(async () => { await Promise.resolve(); if (change === 'rotate') env.TELEGRAM_BOT_TOKEN = '999999999:' + 'B'.repeat(40); else env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED = 'false'; return true; });
    try {
      await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: `telegram-card-transport-${change}` }).catch(() => undefined);
      expect(f.api.sendMessage).toHaveBeenCalledOnce(); expect(f.api.sendPhoto).not.toHaveBeenCalled();
    } finally { env.TELEGRAM_BOT_TOKEN = oldToken; env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED = oldEnabled; }
  });

  it('checks each card again after an accepted intro', async () => {
    const f = fixture(task, true);
    f.store.dispatchGuard.mockResolvedValueOnce(true).mockResolvedValue(false);
    const result = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-stale-card' });
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
    expect(f.api.sendPhoto).not.toHaveBeenCalled();
    expect(result.status).toBe('failed');
    expect(f.store.dispatchGuard.mock.calls).toHaveLength(4);
  });

  it('does not classify a post-send conflict as a stale precondition', async () => {
    let calls = 0;
    const f = fixture(task, false, 'proactive', true, async () => { if (++calls === 1) throw new AppError('CONFLICT', 'lease lost'); });
    const result = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-post-conflict' });
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
    expect(result.status).toBe('unknown');
    expect(f.rows.get('telegram-post-conflict')).toMatchObject({ messageId: '9001', status: 'unknown' });
  });

  it('does not overwrite a card outcome when settlement fails after sending', async () => {
    const f = fixture(task, true);
    f.store.childSettle.mockRejectedValueOnce(new AppError('CONFLICT', 'lease lost'));
    await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-card-conflict' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.api.sendPhoto).toHaveBeenCalledOnce();
    expect(f.store.childSettle).toHaveBeenCalledTimes(1);
    expect(f.store.settle).not.toHaveBeenCalled();
  });

  it('persists a manual intro before a stale card reservation and never resends it', async () => {
    const f = fixture(task, true);
    f.store.childReserve.mockRejectedValueOnce(new AppError('CONFLICT', 'feedback changed'));
    const input = { expectedVersion: 2, idempotencyKey: 'telegram-stale-after-intro' };
    await expect(f.service.send(request(), taskId, input)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.store.noteIntro).toHaveBeenCalledOnce();
    expect(f.rows.get(input.idempotencyKey)).toMatchObject({ status: 'sending', messageId: '9001', providerStatus: 'intro_accepted' });
    expect(f.api.sendPhoto).not.toHaveBeenCalled();
    await f.service.send(request(), taskId, input);
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
  });

  it('uses settlement to retain the known intro ID when recording it fails', async () => {
    const f = fixture();
    f.store.noteIntro.mockRejectedValueOnce(new Error('storage failed'));
    const result = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-intro-proof-failure' });
    expect(result.status).toBe('unknown');
    expect(f.rows.get('telegram-intro-proof-failure')).toMatchObject({ status: 'unknown', messageId: '9001' });
  });

  it('renders canonical A2UI and sends only the exact server draft to the configured chat', async () => {
    const f = fixture();
    const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.message).toBe(draft.message);
    expect(preview.buttons).toEqual([{ label: 'Cancel task', actionName: 'cancel_task', sourceComponentId: 'cancel-task' }]);
    expect(preview.a2uiMessages[0].createSurface.surfaceId).toBe(`task-${taskId}-v2`);

    const receipt = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-send-001' });
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
    expect(f.api.sendMessage.mock.calls[0]?.[1]).toBe(draft.message);
    const keyboard = f.api.sendMessage.mock.calls[0]?.[2];
    expect(keyboard).toEqual([[{ text: 'Cancel task', callback_data: expect.any(String) }]]);
    expect(Buffer.byteLength(keyboard![0]![0]!.callback_data)).toBeLessThanOrEqual(64);
    expect(keyboard![0]![0]!.callback_data).not.toContain(taskId);
    expect(receipt).toMatchObject({ status: 'accepted', recipientMasked: '…4321', provider: 'telegram' });
    expect(receipt).not.toHaveProperty('messageId');
    expect(f.store.reserve).toHaveBeenCalledWith(expect.objectContaining({ chatHash: expect.stringMatching(/^[a-f0-9]{64}$/), callbacks: expect.any(Array) }));
    expect(f.rows.get('telegram-send-001')).not.toHaveProperty('recipientMasked');
  });

  it('shows a useful A2UI preview for a running task without generating an outreach draft', async () => {
    const running = { ...task, state: 'running' as const, checkpoint: { ...task.checkpoint, step: 'profile_loaded' as const } };
    const f = fixture(running);
    const service = createLocalOutreachTelegramService({ env: () => ({ ...env }), now: () => now, assertLocalRequest: vi.fn(),
      resolvePrincipal: async () => principal, getTask: async () => running,
      getDraft: vi.fn(async () => { throw new Error('draft should not be requested'); }), store: f.store, api: f.api });
    const preview = await service.getPreview(request('GET'), taskId);
    expect(preview.message).toContain('Continue preparing your personalized recommendations.');
    expect(preview.buttons.map(button => button.actionName)).toEqual(['resume_task', 'cancel_task']);
  });

  it('replays an existing idempotency reservation without another Bot API send', async () => {
    const f = fixture();
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-send-002' });
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-send-002' });
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
  });

  it('processes signed callbacks through two canonical checkpoints and sends each next-version card', async () => {
    const queued = { ...task, state: 'queued' as const, version: 0, checkpoint: { ...task.checkpoint, step: 'profile_loaded' as const } };
    const f = fixture(queued);
    await f.service.send(request(), taskId, { expectedVersion: 0, idempotencyKey: 'telegram-flow-start' });
    const firstKeyboard = f.api.sendMessage.mock.calls[0]?.[2];
    const firstCallback = firstKeyboard?.[0]?.[0]?.callback_data;
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 10, callback_query: { id: 'continue-0', data: firstCallback,
      from: { id: 987654321 }, message: { message_id: 9001, chat: { id: 987654321 } } } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 1, offset: 11 });
    expect(f.api.sendMessage).toHaveBeenCalledTimes(2);
    expect(f.api.sendMessage.mock.calls[1]?.[1]).toContain('Continue preparing your personalized recommendations.');
    expect(f.advanceTask).toHaveBeenCalledTimes(1);

    const secondKeyboard = f.api.sendMessage.mock.calls[1]?.[2];
    const secondCallback = secondKeyboard?.[0]?.[0]?.callback_data;
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 11, callback_query: { id: 'continue-1', data: secondCallback,
      from: { id: 987654321 }, message: { message_id: 9002, chat: { id: 987654321 } } } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 1, offset: 12 });
    expect(f.advanceTask).toHaveBeenCalledTimes(2);
    expect(f.api.sendMessage).toHaveBeenCalledTimes(3);
    expect(f.api.sendMessage.mock.calls[2]?.[1]).toBe(draft.message);
    expect(f.store.reserve).toHaveBeenCalledTimes(3);
    expect(f.store.reserve.mock.calls[1]?.[0].idempotencyKey).toMatch(/^telegram-a2ui-next-[a-f0-9]{64}$/);
    expect(f.store.reserve.mock.calls[2]?.[0].idempotencyKey).toMatch(/^telegram-a2ui-next-[a-f0-9]{64}$/);
  });

  it('consumes unknown callbacks without wedging the durable update cursor', async () => {
    const f = fixture();
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 22, callback_query: { id: 'forged', data: 'a2.invalid',
      from: { id: 987654321 }, message: { message_id: 9001, chat: { id: 987654321 } } } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 0, offset: 23 });
    expect(f.api.answerCallbackQuery).toHaveBeenCalledWith(expect.anything(), 'forged', 'This button is unavailable or has expired. Open Ambassadors for a fresh recommendation.');
    expect(f.applyFeedback).not.toHaveBeenCalled();
    expect(f.advanceTask).not.toHaveBeenCalled();
    expect(f.cancelTask).not.toHaveBeenCalled();
  });

  it('explains expired product buttons without refreshing, sending, or recording feedback', async () => {
    const f = fixture(task, true);
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'expired-product-send' });
    const callbackData = f.api.sendPhoto.mock.calls[0]![3][0]![0]!.callback_data;
    f.store.resolveProductCallback.mockRejectedValueOnce(new AppError('NOT_FOUND', 'Missing product callback.'));
    vi.clearAllMocks();
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 24, callback_query: { id: 'expired-product', data: callbackData,
      from: { id: 987654321 }, message: { message_id: 9002, chat: { id: 987654321 } } } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 0, offset: 25 });
    expect(f.api.answerCallbackQuery).toHaveBeenCalledWith(expect.anything(), 'expired-product', 'This button is unavailable or has expired. Open Ambassadors for a fresh recommendation.');
    expect(f.applyFeedback).not.toHaveBeenCalled();
    expect(f.advanceTask).not.toHaveBeenCalled();
    expect(f.cancelTask).not.toHaveBeenCalled();
    expect(f.api.sendMessage).not.toHaveBeenCalled();
    expect(f.api.sendPhoto).not.toHaveBeenCalled();
    expect(f.api.editMessageCaption).not.toHaveBeenCalled();
    expect(f.store.reserve).not.toHaveBeenCalled();
    expect(f.store.childReserve).not.toHaveBeenCalled();
  });

  it('applies a signed callback only through the current version-checked A2UI action', async () => {
    const f = fixture();
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-send-003' });
    const callbackData = f.api.sendMessage.mock.calls[0]?.[2]?.[0]?.[0]?.callback_data;
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 10, callback_query: {
      id: 'callback-1', data: callbackData, from: { id: 987654321 }, message: { message_id: 9001, chat: { id: 987654321 } },
    } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 1, offset: 11 });
    expect(f.cancelTask).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'maya', actorId: 'maya' }), taskId,
      expect.objectContaining({ expectedVersion: 2, idempotencyKey: expect.stringMatching(/^telegram-a2ui-[a-f0-9]{64}$/) }));
    expect(f.api.answerCallbackQuery).toHaveBeenCalledWith(expect.anything(), 'callback-1', 'Task action completed.');
  });

  it('reports names-only configuration and a masked chat', () => {
    const f = fixture();
    const status = f.service.getStatus(request('GET'));
    expect(status).toMatchObject({ configured: true, enabled: true, recipientMasked: '…4321', provider: 'telegram', mode: 'local_only' });
    expect(JSON.stringify(status)).not.toContain(env.TELEGRAM_BOT_TOKEN);
    const missing = createLocalOutreachTelegramService({ env: () => ({ ...env, TELEGRAM_BOT_TOKEN: '' }), assertLocalRequest: vi.fn() });
    expect(missing.getStatus(request('GET')).missing).toContain('TELEGRAM_BOT_TOKEN');
  });

  it('uses persisted ready reasoning and original product cards after the model key is removed', async () => {
    const f = fixture(task, true, 'proactive', false);
    const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.message).toBe('Maya, these five picks match the styles and colors you saved.');
    expect(preview.productCards).toHaveLength(3);
    expect((await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-ready-no-key' })).status).toBe('accepted');
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(3);
  });
  it('adds VIP launch copy only from current canonical customer and product access', async () => {
    const f = fixture(task, true);
    const launch = { campaignId: 'dew-drop', earlyAccessAt: new Date(Date.now() - 60000).toISOString(), publicReleaseAt: new Date(Date.now() + 60000).toISOString() };
    Object.assign(f.catalog[0].product, { beauty: { routineStep: 'lip', benefits: ['hydration'], features: ['glossy'], launch } });
    f.getCustomer.mockResolvedValue({ id: 'maya', name: 'Maya', consented: true, budgetCents: 15000,
      beauty: { vipEarlyAccess: true, routineInterests: ['hydration'], productPreferences: ['glossy'], source: 'customer_confirmation', updatedAt: new Date().toISOString() } } as never);
    const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.productCards?.[0]?.rationale).toContain('Your VIP early access is active for this new drop.');
    expect(preview.productCards?.[1]?.rationale).not.toContain('VIP');
    expect((await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-vip-copy' })).status).toBe('accepted');
    expect(f.api.sendPhoto.mock.calls[0]?.[2]).toContain('Your VIP early access is active for this new drop.');
    expect(Buffer.byteLength(f.api.sendPhoto.mock.calls[0]![2], 'utf8')).toBeLessThanOrEqual(1000);
  });

  it('does not claim VIP access after public release and rejects a withdrawn entitlement before sending', async () => {
    const f = fixture(task, true);
    const launch = { campaignId: 'dew-drop', earlyAccessAt: new Date(Date.now() - 120000).toISOString(), publicReleaseAt: new Date(Date.now() - 60000).toISOString() };
    Object.assign(f.catalog[0].product, { beauty: { routineStep: 'lip', benefits: [], features: [], launch } });
    expect((await f.service.getPreview(request('GET'), taskId)).productCards?.[0]?.rationale).not.toContain('VIP');
    launch.publicReleaseAt = new Date(Date.now() + 60000).toISOString();
    await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-vip-denied' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.api.sendMessage).not.toHaveBeenCalled(); expect(f.api.sendPhoto).not.toHaveBeenCalled();
  });

  it('previews and reserves an allowlisted repo-local product photo without requiring a public URL', async () => {
    const visual = productVisuals['denim-wide-01'];
    const original = visual.imageUrl;
    try {
      visual.imageUrl = '/ui/dew-edit/dew-lip-drop.png';
      const f = fixture(task, true);
      expect((await f.service.getPreview(request('GET'), taskId)).productCards?.[0]?.imageUrl).toBe(visual.imageUrl);
      expect((await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-local-asset' })).status).toBe('accepted');
      expect(f.api.sendPhoto.mock.calls[0]?.[1]).toBe(visual.imageUrl);
      expect(f.store.childReserve).toHaveBeenCalledTimes(3);
    } finally { visual.imageUrl = original; }
  });

  it('previews and sends three personalized photo cards with signed per-item actions', async () => {
    const f = fixture(task, true);
    const preview = await f.service.getPreview(request('GET'), taskId);
    expect(preview.message).toBe('Maya, these five picks match the styles and colors you saved.');
    expect(preview.productCards).toHaveLength(3);
    expect(preview.productCards?.map(card => card.productId)).toEqual(shoppingCandidates.slice(0, 3).map(item => item.productId));
    expect(f.getInventoryByIds).toHaveBeenCalledOnce();
    expect(f.getInventoryByIds).toHaveBeenCalledWith(shoppingCandidates.slice(0, 3).map(item => item.productId));
    expect(preview.productCards?.[0]?.buttons.map(button => button.label)).toEqual(['Why this', 'Choose this', 'More like this', 'Not for me', 'Clear feedback', 'Show updated picks']);
    expect(preview.productCards?.[2]?.buttons.map(button => button.label)).toEqual(['Why this', 'Choose this', 'More like this', 'Not for me', 'Clear feedback', 'Show updated picks', 'More options']);
    const shopping = (preview as any).shoppingA2uiMessages;
    expect(shopping[0].createSurface.surfaceId).toBe(`shopping-${taskId}-v2`);
    expect(shopping[1].updateComponents.components).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'choose-2', component: 'Button', action: expect.objectContaining({ event: expect.objectContaining({ name: 'choose_product', context: { taskId, expectedVersion: 2, productId: 'denim-black-01' } }) }) }),
      expect.objectContaining({ id: 'more-options', component: 'Button', action: expect.objectContaining({ event: expect.objectContaining({ name: 'more_options' }) }) }),
    ]));

    const receipt = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-cards-001' });
    expect(receipt.status).toBe('accepted');
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(3);
    expect(f.api.sendPhoto.mock.calls.map(call => call[2])).toEqual([
      'Wide Leg Denim — $89.00\nA wide leg that matches the styles you saved.',
      'Soft Knit Cardigan — $68.00\nA soft layer in your preferred neutral color.',
      'Straight Black Jeans — $88.00\nA classic option that stays within your budget.',
    ]);
    expect(f.store.childReserve).toHaveBeenCalledTimes(3);
    expect([...f.childRows.values()].every(row => row.status === 'accepted')).toBe(true);
    expect(f.api.sendPhoto.mock.calls[0]?.[3]?.[0]?.[0]?.callback_data).not.toContain('denim-wide-01');
  });

  it('explains, records a non-purchase selection, and loads more cards through validated signed callbacks', async () => {
    const f = fixture(task, true);
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-cards-002' });
    const firstCardKeyboard = f.api.sendPhoto.mock.calls[0]?.[3];
    const chooseKeyboard = f.api.sendPhoto.mock.calls[1]?.[3];
    const moreKeyboard = f.api.sendPhoto.mock.calls[2]?.[3];
    const runCallback = async (callbackData: string | undefined, messageId: number, updateId: number, callbackId: string) => {
      f.api.getUpdates.mockResolvedValueOnce([{ update_id: updateId, callback_query: { id: callbackId, data: callbackData,
        from: { id: 987654321 }, message: { message_id: messageId, chat: { id: 987654321 } } } }]);
      return f.service.pollCallbacks();
    };

    f.getInventoryByIds.mockClear();
    await expect(runCallback(firstCardKeyboard?.[0]?.[0]?.callback_data, 9002, 20, 'why-1')).resolves.toEqual({ actionsProcessed: 1, offset: 21 });
    expect(f.getInventoryByIds).toHaveBeenCalledOnce();
    expect(f.getInventoryByIds).toHaveBeenCalledWith(['denim-wide-01']);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'why-1', expect.stringContaining('Why this: A wide leg'));

    await expect(runCallback(chooseKeyboard?.[0]?.[1]?.callback_data, 9003, 21, 'choose-1')).resolves.toEqual({ actionsProcessed: 1, offset: 22 });
    expect(f.api.editMessageCaption).toHaveBeenCalledWith(expect.anything(), '9003', expect.stringContaining('Nothing has been purchased'));

    await expect(runCallback(moreKeyboard?.[3]?.[0]?.callback_data, 9004, 22, 'more-1')).resolves.toEqual({ actionsProcessed: 1, offset: 23 });
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(5);
    expect(f.store.childReserve).toHaveBeenCalledTimes(5);
    expect(f.store.childReserve.mock.calls[3]?.[0].parentId).toBe(f.store.childReserve.mock.calls[0]?.[0].parentId);
    expect(f.store.childReserve.mock.calls[4]?.[0].parentId).toBe(f.store.childReserve.mock.calls[0]?.[0].parentId);
    expect(f.store.childReserve.mock.calls.map(call => call[0].productId)).toEqual(shoppingCandidates.map(item => item.productId));
  });

  it('saves feedback or requests a refresh without sending another message', async () => {
    const f = fixture(task, true);
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-feedback-cards' });
    const keyboard = f.api.sendPhoto.mock.calls[0]![3];
    for (const [index, data] of [keyboard[1]![0]!.callback_data, keyboard[2]![0]!.callback_data, keyboard[2]![1]!.callback_data].entries()) {
      f.api.getUpdates.mockResolvedValueOnce([{ update_id: 40 + index, callback_query: { id: `feedback-${index}`, data,
        from: { id: 987654321, is_bot: false }, message: { message_id: 9002, chat: { id: 987654321, type: 'private' } } } }]);
      await f.service.pollCallbacks();
    }
    expect(f.applyFeedback).toHaveBeenCalledTimes(3);
    expect(f.applyFeedback.mock.calls.map(call => call[1])).toEqual([false, false, true]);
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(3);
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
  });

  it('does not report the card bundle accepted when a product image is rejected', async () => {
    const f = fixture(task, true);
    f.api.sendPhoto.mockRejectedValueOnce(new TelegramApiError(400, true));
    const receipt = await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-cards-fail' });
    expect(receipt.status).toBe('failed');
    expect(f.rows.get('telegram-cards-fail')).toMatchObject({ status: 'failed', errorCode: 'TELEGRAM_CARD_FAILED' });
    expect([...f.childRows.values()][0]).toMatchObject({ status: 'failed', errorCode: 'TELEGRAM_400' });
  });

  it.each(['transactional', 'none'] as const)('blocks recommendation sends when preference is %s before reserving or calling Telegram', async preference => {
    const f = fixture(task, false, preference);
    await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: `telegram-preference-${preference}` }))
      .rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(f.store.reserve).not.toHaveBeenCalled();
    expect(f.api.sendMessage).not.toHaveBeenCalled();
  });

  it('rechecks preference after reservation and closes the receipt without calling Telegram', async () => {
    const f = fixture();
    f.getCustomerContext.mockResolvedValueOnce({ messagePreference: 'proactive' }).mockResolvedValueOnce({ messagePreference: 'none' });
    await expect(f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-preference-race' }))
      .rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(f.store.reserve).toHaveBeenCalledOnce();
    expect(f.rows.get('telegram-preference-race')).toMatchObject({ status: 'failed', errorCode: 'CONSENT_REQUIRED' });
    expect(f.api.sendMessage).not.toHaveBeenCalled();
  });

  it('blocks a product callback when proactive messaging is disabled after delivery', async () => {
    const f = fixture(task, true);
    await f.service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-preference-after-send' });
    f.setMessagePreference('none');
    const more = f.api.sendPhoto.mock.calls[2]?.[3]?.[3]?.[0]?.callback_data;
    f.api.getUpdates.mockResolvedValueOnce([{ update_id: 33, callback_query: { id: 'more-disabled', data: more,
      from: { id: 987654321 }, message: { message_id: 9004, chat: { id: 987654321 } } } }]);
    await expect(f.service.pollCallbacks()).resolves.toEqual({ actionsProcessed: 0, offset: 34 });
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(3);
    expect(f.store.childReserve).toHaveBeenCalledTimes(3);
    expect(f.api.answerCallbackQuery).toHaveBeenLastCalledWith(expect.anything(), 'more-disabled', expect.stringContaining('proactive messages'));
  });

  it('keeps an unmapped recommendation as a correctly priced text card with actions', async () => {
    const candidate = { productId: 'catalog-product-without-photo', priceCents: 5100, rationale: 'A grounded reason.' };
    const f = fixture(task, true);
    const service = createLocalOutreachTelegramService({ env: () => ({ ...env, OPENAI_API_KEY: 'test-key-present' }), now: () => now,
      assertLocalRequest: vi.fn(), assertSameOrigin: vi.fn(), resolvePrincipal: async () => principal, getTask: async () => task,
      getOptionalReasoning: (async () => ({ status: 'ready', taskVersion: 2, result: { summary: 'A match.', topProductId: candidate.productId,
        candidateRationales: [candidate], message: 'A match for you.', metadata: { model: 'gpt-5.4-mini', responseId: 'resp_mock', inputTokens: 10, outputTokens: 5 } } })) as never,
      getCustomerContext: (async () => ({ messagePreference: 'proactive' })) as never,
      getRecommendationFeedback: (async () => ({ customerId: 'maya', revision: 0, feedback: [] })) as never,
      getCustomer: (async () => ({ id: 'maya', name: 'Maya', consented: true, budgetCents: 15000 })) as never,
      getInventoryByIds: (async (ids: string[]) => ids.includes(candidate.productId)
        ? [{ product: { id: candidate.productId, name: 'Unmapped but valid product', priceCents: candidate.priceCents }, onlineQty: 2, storeQty: 0 }]
        : []) as never,
      store: f.store, api: f.api, resolveContact: fixtureContact,
    });
    const preview = await service.getPreview(request('GET'), taskId);
    expect(preview.productCards).toMatchObject([{ productId: candidate.productId, imageUrl: '', priceCents: 5100 }]);
    expect((preview as any).shoppingA2uiMessages[1].updateComponents.components).toContainEqual(
      expect.objectContaining({ component: 'Text', text: 'Unmapped but valid product — $51.00' }));
    const receipt = await service.send(request(), taskId, { expectedVersion: 2, idempotencyKey: 'telegram-unmapped-card' });
    expect(receipt.status).toBe('accepted');
    expect(f.api.sendPhoto).not.toHaveBeenCalled();
    expect(f.api.sendMessage).toHaveBeenCalledTimes(2);
    expect(f.api.sendMessage.mock.calls[1]?.[1]).toBe('Unmapped but valid product — $51.00\nA grounded reason.');
    expect(f.api.sendMessage.mock.calls[1]?.[2]?.[0]?.[0]?.text).toBe('Why this');
  });

  it('accepts a database-backed customer UUID instead of only the three demo personas', async () => {
    const dynamicId = 'customer-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const dynamicPrincipal = { ...principal, actorId: dynamicId, customerId: dynamicId };
    const dynamicTask = { ...task, customerId: dynamicId };
    const service = createLocalOutreachTelegramService({ env: () => ({ ...env }), now: () => now,
      assertLocalRequest: vi.fn(), resolvePrincipal: async () => dynamicPrincipal, getTask: async () => dynamicTask, getOptionalReasoning: async () => null,
      getCustomerContext: (async () => ({ messagePreference: 'proactive' })) as never,
      getDraft: async () => ({ ...draft, customerId: dynamicId }) });
    const preview = await service.getPreview(request('GET'), taskId);
    expect(preview.customerId).toBe(dynamicId);
  });
});
