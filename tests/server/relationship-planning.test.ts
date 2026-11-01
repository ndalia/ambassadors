import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), prepare: vi.fn(), count: vi.fn(), generate: vi.fn(), validate: vi.fn(), events: [] as string[] }));
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
vi.mock('node:crypto', async importOriginal => ({ ...await importOriginal<typeof import('node:crypto')>(), randomUUID: () => owner }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc }));
vi.mock('../../src/server/agents/relationship-planning-model', () => ({ prepareRelationshipPlanningRequest: mocks.prepare,
  countRelationshipPlanningInput: mocks.count, generateRelationshipPlan: mocks.generate, validateRelationshipPlanningChoice: mocks.validate }));
import { processNextRelationshipPlanningAttempt } from '../../src/server/agents/relationship-planning';
const objectiveId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const attemptId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const input = { allowWait: false, candidates: [{ ref: 'candidate_1', kind: 'fulfillment_review', evidenceRefs: ['source_1'] }], evidence: [{ ref: 'source_1', kind: 'fulfillment_case', facts: { state: 'pending' } }] };
const envelope = { providerResponseId: 'response_fictional_test', model: 'gpt-5.4-mini-2026-03-17', inputTokensKnown: 200, outputTokensKnown: 50,
  rawDecision: { capability: 'propose_care', candidateRef: 'candidate_1', reasonCode: null, evidenceRefs: ['source_1'] }, errorCode: null };
let saved: { id: string; owner: string; fence: number; objectiveId: string; customerId: string; input: unknown; status: string; countStarted: boolean; generationStarted: boolean; inputTokensCounted: number | null; envelope: unknown };
beforeEach(() => {
  vi.clearAllMocks(); mocks.events.length = 0;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'true'); vi.stubEnv('OPENAI_API_KEY', 'fixture-only-never-sent');
  saved = { id: attemptId, owner, fence: 1, objectiveId, customerId: 'maya', input, status: 'reserved', countStarted: false, generationStarted: false, inputTokensCounted: null, envelope: null };
  mocks.prepare.mockReturnValue({ immutable: 'prepared' });
  mocks.count.mockImplementation(async () => { mocks.events.push('provider_count'); return 200; });
  mocks.generate.mockImplementation(async () => { mocks.events.push('provider_generate'); return envelope; });
  mocks.validate.mockReturnValue({ capability: 'propose_care', candidateRef: 'candidate_1', evidenceRefs: ['source_1'] });
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    mocks.events.push(name.replace('ambassadors_relationship_planning_', '') + (args.p_step ? `:${args.p_step}` : ''));
    if (name.endsWith('_claim')) return { ...saved };
    if (name.endsWith('_step')) {
      if (args.p_step === 'counting') { saved.status = 'counting'; saved.countStarted = true; }
      if (args.p_step === 'counted') { saved.inputTokensCounted = args.p_count as number; if (saved.inputTokensCounted > 6000) return null; }
      if (args.p_step === 'generating') { saved.status = 'generating'; saved.generationStarted = true; }
      return { ...saved };
    }
    if (name.endsWith('_record')) { saved.envelope = args.p_envelope; return {}; }
    return { id: attemptId, objectiveId, customerId: 'maya', status: args.p_status === 'apply' ? 'applied' : args.p_status };
  });
});
afterEach(() => vi.unstubAllEnvs());
describe('bounded relationship planning processing', () => {
  it('persists each request marker, records usage, then applies the validated model choice', async () => {
    expect(await processNextRelationshipPlanningAttempt()).toEqual({ processed: true, objectiveId, state: 'applied' });
    expect(mocks.events).toEqual(['claim', 'step:counting', 'provider_count', 'step:counted', 'step:generating', 'provider_generate', 'record', 'finish']);
    expect(mocks.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_id: attemptId, p_owner: owner, p_fence: 1, p_status: 'apply', p_decision: { capability: 'propose_care', candidateRef: 'candidate_1', evidenceRefs: ['source_1'] } });
    expect(mocks.count).toHaveBeenCalledWith(mocks.prepare.mock.results[0].value);
    expect(mocks.generate).toHaveBeenCalledWith(mocks.prepare.mock.results[0].value);
  });
  it.each([['AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'], ['AMBASSADORS_AUTH_MODE', 'supabase'], ['AMBASSADORS_LOCAL_DEMO', 'false'], ['OPENAI_API_KEY', '']])('does no work without opt-in configuration %s', async (key, value) => {
    vi.stubEnv(key, value); expect(await processNextRelationshipPlanningAttempt()).toEqual({ processed: false });
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.count).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('does not count or generate when no reservation is claimable', async () => {
    mocks.rpc.mockResolvedValue(null); expect(await processNextRelationshipPlanningAttempt()).toEqual({ processed: false });
    expect(mocks.count).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('resumes a saved count without another count request', async () => {
    Object.assign(saved, { status: 'counting', countStarted: true, inputTokensCounted: 200 });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('applied');
    expect(mocks.count).not.toHaveBeenCalled(); expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.events).toEqual(['claim', 'step:generating', 'provider_generate', 'record', 'finish']);
  });
  it('reconciles a saved generation without any provider request', async () => {
    Object.assign(saved, { status: 'generating', countStarted: true, generationStarted: true, inputTokensCounted: 200, envelope });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('applied');
    expect(mocks.count).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.events).toEqual(['claim', 'finish']);
  });
  it('never repeats a started generation whose response is absent', async () => {
    Object.assign(saved, { status: 'unknown', countStarted: true, generationStarted: true, inputTokensCounted: 200 });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('unknown');
    expect(mocks.count).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('rejects over-limit counted input before generation', async () => {
    mocks.count.mockResolvedValue(6001);
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('failed');
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('honors a source or mode fence between count and generation', async () => {
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name.endsWith('_step') && args.p_step === 'generating' ? null : original(name, args));
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('stale');
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('records known spend before rejecting invented evidence', async () => {
    mocks.validate.mockImplementation(() => { throw new Error('invented reference'); });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('invalid');
    expect(mocks.events.indexOf('record')).toBeLessThan(mocks.events.indexOf('finish'));
    expect(mocks.rpc.mock.calls.find(call => call[0].endsWith('_record'))?.[1].p_envelope).toEqual(envelope);
    expect(mocks.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_status: 'invalid', p_error: 'INVALID_MODEL_CHOICE' });
  });
  it.each(['count', 'generate'])('blocks automatic replay after an uncertain %s request', async phase => {
    mocks[phase as 'count' | 'generate'].mockRejectedValue(new Error('timeout'));
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('unknown');
    expect(mocks[phase as 'count' | 'generate']).toHaveBeenCalledTimes(1);
    if (phase === 'count') expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_status: 'unknown', p_error: 'PROVIDER_OUTCOME_UNKNOWN' });
  });
  it('preserves partial usage and treats missing provider metadata as unknown', async () => {
    const partial = { ...envelope, outputTokensKnown: null, errorCode: 'PROVIDER_METADATA_INVALID' };
    mocks.generate.mockResolvedValue(partial);
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('unknown');
    expect(mocks.rpc.mock.calls.find(call => call[0].endsWith('_record'))?.[1].p_envelope).toEqual(partial);
    expect(mocks.validate).not.toHaveBeenCalled();
  });
  it('distinguishes definitive provider rejection from an uncertain request', async () => {
    mocks.generate.mockResolvedValue({ ...envelope, providerResponseId: null, model: null, inputTokensKnown: null, outputTokensKnown: null, rawDecision: null, errorCode: 'PROVIDER_REJECTED' });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('failed');
    expect(mocks.validate).not.toHaveBeenCalled();
  });
  it('does not apply output exceeding the reserved token ceiling', async () => {
    mocks.generate.mockResolvedValue({ ...envelope, outputTokensKnown: 601 });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('invalid');
    expect(mocks.validate).not.toHaveBeenCalled();
  });
  it('returns the saved application after a lost finish response without another model call', async () => {
    const original = mocks.rpc.getMockImplementation()!; let applied = false;
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name.endsWith('_finish') && !applied) { applied = true; throw new Error('response lost after commit'); }
      if (name.endsWith('_finish') && applied) return { id: attemptId, objectiveId, customerId: 'maya', status: 'applied' };
      return original(name, args);
    });
    expect((await processNextRelationshipPlanningAttempt()).state).toBe('applied');
    expect(mocks.generate).toHaveBeenCalledTimes(1);
  });
});
