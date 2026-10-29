import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
import { intakeCustomerReply, listCustomerReplies, reviewCustomerReply } from '../../src/server/agents/customer-replies';
import { createLocalOutreachTelegramService } from '../../src/server/notifications/local-outreach-telegram';
import { issueSession } from '../../src/server/auth';
import { GET } from '../../src/app/api/v1/customer-replies/route';
import { POST } from '../../src/app/api/v1/customer-replies/[id]/review/route';
import { AppError } from '../../src/server/errors';
const id = '11111111-1111-4111-8111-111111111111';
const origin = 'http://127.0.0.1:3000';
const operator = { actorId: 'operator_demo', orgId: 'northline' as const, role: 'operator' as const, expiresAt: Date.now() + 60000 };
const reply = { id, customerId: 'maya', customerName: 'Maya', text: '<script>do not execute</script>', source: { kind: 'product_card', id, referenceId: 'task-id', chatId: 'private' },
  status: 'open', version: 1, receivedAt: '2026-10-28T00:00:00Z', reviewNotes: null, reviewedBy: null, reviewedAt: null, chat_id: 'private', bot_digest: 'secret' };
const input = { botDigest: 'a'.repeat(64), updateId: 12, chatId: '987654321', senderId: '987654321', messageId: '601', replyMessageId: '501', replyFromBot: true, isPrivate: true, text: '  I would prefer this in blue.  \n' };
const env = { NODE_ENV: 'test' as const, AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CUSTOMER_REPLIES_ENABLED: 'true',
  AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'true', AMBASSADORS_SESSION_SECRET: 's'.repeat(48), TELEGRAM_BOT_TOKEN: '123456789:'+'A'.repeat(40), TELEGRAM_BOT_ID: '123456789', TELEGRAM_CHAT_ID: '987654321' };
const message = { message_id: 601, text: input.text, from: { id: 987654321, is_bot: false }, chat: { id: 987654321, type: 'private' },
  reply_to_message: { message_id: 501, from: { id: 123456789, is_bot: true } } };
function fixture(feature = true, defaultApi = false) {
  const store = { getOffset: vi.fn(async () => 0), setOffset: vi.fn(async (_bot: string, offset: number) => offset) };
  const intake = vi.fn(async () => ({ disposition: 'accepted' as const, replyId: id }));
  const api = { getUpdates: vi.fn(async () => [{ update_id: 12, message }]), sendMessage: vi.fn(), sendPhoto: vi.fn(), editMessageCaption: vi.fn(), answerCallbackQuery: vi.fn() };
  const service = createLocalOutreachTelegramService({ env: () => ({ ...env, AMBASSADORS_CUSTOMER_REPLIES_ENABLED: String(feature) }), store: store as never,
    ...(defaultApi ? {} : { api: api as never }), intakeReply: intake });
  return { service, store, intake, api };
}
function request(path: string, payload?: unknown, persona: 'operator_demo' | 'manager_demo' | 'maya' = 'operator_demo') {
  return new Request(origin+path, { method: payload ? 'POST' : 'GET', headers: { origin, cookie: issueSession(persona).cookie.split(';')[0]!, ...(payload ? { 'content-type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}) });
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [name,value] of Object.entries(env)) vi.stubEnv(name,value);
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_list') ? { replies: [reply] } : name.endsWith('_intake') ? { disposition: 'accepted', replyId: id } : reply);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('private customer reply intake and staff review', () => {
  it('forwards only bounded correlated proof fields and never derives identity from caller input', async () => {
    expect(await intakeCustomerReply(input)).toEqual({ disposition: 'accepted', replyId: id });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_reply_intake', { p_bot_digest: input.botDigest, p_update_id: 12, p_chat_id: input.chatId,
      p_sender_id: input.senderId, p_message_id: '601', p_reply_message_id: '501', p_reply_from_bot: true, p_private: true, p_text: input.text });
    for (const bad of [{ ...input, chatId: '123' }, { ...input, isPrivate: false }, { ...input, replyFromBot: false }, { ...input, text: 'x'.repeat(4097) }, { ...input, text: '   ' }]) {
      expect((await intakeCustomerReply(bad)).disposition).toBe('ignored');
    }
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it('requires the feature flag for review/intake writes and keeps managers read-only', async () => {
    const review = { status: 'reviewed' as const, expectedVersion: 1, notes: 'Reviewed the request carefully.', idempotencyKey: 'reply-review-001' };
    await expect(reviewCustomerReply({ ...operator, role: 'manager', actorId: 'manager_demo' }, id, review)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED', 'false');
    await expect(reviewCustomerReply(operator, id, review)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect((await POST(request(`/api/v1/customer-replies/${id}/review`, review), { params: Promise.resolve({ id }) })).status).toBe(503);
    expect((await intakeCustomerReply(input)).disposition).toBe('ignored');
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('keeps saved inbox history available to both staff roles when intake and transport are disabled', async () => {
    vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED', 'false');
    vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'false');
    for (const persona of ['operator_demo', 'manager_demo'] as const) {
      const response = await GET(request('/api/v1/customer-replies?customerId=maya', undefined, persona));
      expect(response.status).toBe(200);
      const data = (await response.json()).data;
      expect(data.replies[0]).toMatchObject({ id, customerId: 'maya', text: reply.text });
      expect(JSON.stringify(data)).not.toMatch(/chat_id|chatId|bot_digest|secret|private/);
      expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_customer_replies_list', { p_org: 'northline', p_actor: persona, p_customer: 'maya' });
    }
    await expect(listCustomerReplies(operator)).resolves.toMatchObject({ replies: [{ id }] });
  });
  it('retains local staff authorization and strict list filters while intake is disabled', async () => {
    vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED', 'false');
    expect((await GET(request('/api/v1/customer-replies', undefined, 'maya'))).status).toBe(403);
    const base = request('/api/v1/customer-replies');
    for (const changed of [{ cookie: '' }, { authorization: 'Bearer external' }, { host: 'remote.invalid' }]) {
      const headers = new Headers(base.headers);
      for (const [key, value] of Object.entries(changed)) headers.set(key, value);
      expect((await GET(new Request(base, { headers }))).status).toBe(403);
    }
    expect((await GET(request('/api/v1/customer-replies?customerId=maya&customerId=jordan'))).status).toBe(400);
    await expect(listCustomerReplies({ ...operator, orgId: 'other' as 'northline' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    await expect(listCustomerReplies(operator)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('projects staff DTOs without private provider identifiers while preserving text as untrusted data', async () => {
    const result = await listCustomerReplies(operator, 'maya');
    expect(result.replies[0]!.text).toBe(reply.text);
    expect(JSON.stringify(result)).not.toMatch(/chat_id|chatId|bot_digest|secret|private/);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_replies_list', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya' });
  });
  it('forwards review CAS/idempotency and surfaces stale or changed-payload conflicts', async () => {
    const review = { status: 'resolved' as const, notes: 'Reviewed without changing preferences.', expectedVersion: 1, idempotencyKey: 'reply-review-001' };
    await reviewCustomerReply(operator,id,review);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_reply_review', { p_org: 'northline', p_actor: 'operator_demo', p_reply: id, p_status: 'resolved', p_notes: review.notes, p_expected_version: 1, p_key: review.idempotencyKey });
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','Stale reply version.'));
    await expect(reviewCustomerReply(operator,id,review)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('enforces API role/origin/body/query boundaries before private RPCs', async () => {
    const review = { status: 'reviewed', notes: 'Operator reviewed this reply.', expectedVersion: 1, idempotencyKey: 'reply-review-001' };
    const context = { params: Promise.resolve({ id }) };
    expect((await GET(request('/api/v1/customer-replies?customerId=maya&customerId=jordan'))).status).toBe(400);
    expect((await GET(request('/api/v1/customer-replies',undefined,'maya'))).status).toBe(403);
    expect((await POST(request(`/api/v1/customer-replies/${id}/review`,review,'manager_demo'),context)).status).toBe(403);
    expect((await POST(request(`/api/v1/customer-replies/${id}/review`,{...review,customerId:'jordan'}),context)).status).toBe(400);
    const req=request(`/api/v1/customer-replies/${id}/review`,review);const headers=new Headers(req.headers);headers.set('origin','https://evil.invalid');
    expect((await POST(new Request(req,{headers}),context)).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
    expect((await GET(request('/api/v1/customer-replies?customerId=maya',undefined,'manager_demo'))).status).toBe(200);
    expect((await POST(request(`/api/v1/customer-replies/${id}/review`,review),context)).status).toBe(200);
  });
});
describe('single Telegram cursor reply composition', () => {
  it('correlates private replies to a verified bot message before cursor advancement without any reply send', async () => {
    const f=fixture();
    expect(await f.service.pollCallbacks()).toEqual({actionsProcessed:1,offset:13});
    expect(f.intake).toHaveBeenCalledWith(expect.objectContaining({messageId:'601',replyMessageId:'501',text:input.text,replyFromBot:true,isPrivate:true}));
    expect(f.intake.mock.invocationCallOrder[0]).toBeLessThan(f.store.setOffset.mock.invocationCallOrder[0]!);
    expect(f.api.sendMessage).not.toHaveBeenCalled();expect(f.api.sendPhoto).not.toHaveBeenCalled();expect(f.api.answerCallbackQuery).not.toHaveBeenCalled();
  });
  it('rejects group, sender mismatch, unbound, oversized and foreign-bot replies without guessing an owner', async () => {
    const f=fixture();
    const bad=[{...message,chat:{...message.chat,type:'group'}},{...message,from:{id:42,is_bot:false}},{...message,reply_to_message:undefined},
      {...message,text:'x'.repeat(4097)},{...message,reply_to_message:{...message.reply_to_message,from:{id:42,is_bot:true}}}];
    f.api.getUpdates.mockResolvedValue(bad.map((message,update_id)=>({message,update_id})) as never);
    const outcome=await f.service.pollCallbacks();
    expect(outcome).toMatchObject({actionsProcessed:0,messageOutcomes:{private_sender_required:2,unthreaded:1,invalid_text:1,bot_reply_required:1}});
    expect(JSON.stringify(outcome)).not.toContain(input.text);expect(f.intake).not.toHaveBeenCalled();
  });
  it('does not advance the cursor on database failure, and retries intake through its durable dedup key', async () => {
    const f=fixture();f.intake.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(f.service.pollCallbacks()).rejects.toThrow('database unavailable');expect(f.store.setOffset).not.toHaveBeenCalled();
    f.intake.mockResolvedValueOnce({disposition:'duplicate',replyId:id} as never);
    expect(await f.service.pollCallbacks()).toEqual({actionsProcessed:0,offset:13});
    expect(f.intake.mock.calls[0]).toEqual(f.intake.mock.calls[1]);expect(f.api.sendMessage).not.toHaveBeenCalled();
  });
  it('parses reply message identity through the actual Bot API parser with mocked transport', async () => {
    const transport=vi.fn(async(_url: string | URL | Request, _init?: RequestInit)=>new Response(JSON.stringify({ok:true,result:[{update_id:12,message}]}),{status:200}));vi.stubGlobal('fetch',transport);
    const f=fixture(true,true);
    expect((await f.service.pollCallbacks()).actionsProcessed).toBe(1);expect(f.intake).toHaveBeenCalledWith(expect.objectContaining({messageId:'601',replyMessageId:'501'}));
    expect(JSON.parse(transport.mock.calls[0]![1]?.body as string).allowed_updates).toEqual(['message','callback_query']);
  });
  it('reports only fixed reasons for parser-visible unthreaded messages and SQL intake rejection', async () => {
    const transport=vi.fn(async()=>new Response(JSON.stringify({ok:true,result:[{update_id:12,message:{...message,reply_to_message:undefined}}]}),{status:200}));
    vi.stubGlobal('fetch',transport);const parsed=fixture(true,true);
    expect(await parsed.service.pollCallbacks()).toEqual({actionsProcessed:0,offset:13,messageOutcomes:{unthreaded:1}});
    const rejected=fixture();rejected.intake.mockResolvedValueOnce({disposition:'ignored',reason:'SOURCE_NOT_FOUND'} as never);
    expect((await rejected.service.pollCallbacks()).messageOutcomes).toEqual({source_not_found:1});
    rejected.intake.mockResolvedValueOnce({disposition:'ignored',reason:'untrusted reason with private payload'} as never);
    const safe=await rejected.service.pollCallbacks();
    expect(safe.messageOutcomes).toEqual({intake_ignored:1});expect(JSON.stringify(safe)).not.toContain('private payload');
  });
  it('does not persist inbox data when the feature is disabled', async () => {
    const f=fixture(false);expect((await f.service.pollCallbacks()).actionsProcessed).toBe(0);expect(f.intake).not.toHaveBeenCalled();
  });
});
