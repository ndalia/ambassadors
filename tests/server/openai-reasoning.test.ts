import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateOpenAIReasoning, type OpenAIReasoningInput } from '../../src/server/agents/openai-reasoning';

const input: OpenAIReasoningInput = {
  customer: { firstName: 'Maya', preferredStyles: ['wide-leg', 'relaxed'], preferredColors: ['cream'], budgetCents: 15_000 },
  candidates: [
    { productId: 'denim-01', productName: 'Wide Leg Denim', priceCents: 8900, color: 'Cream', tags: ['wide-leg', 'relaxed'], rationale: 'Matches your wide-leg and relaxed styles, fits your budget, and is in stock.' },
    { productId: 'knit-02', productName: 'Soft Knit', priceCents: 9900, color: 'Cream', tags: ['relaxed'], rationale: 'Matches your relaxed style and preferred color.' },
    { productId: 'jacket-03', productName: 'Canvas Jacket', priceCents: 12_000, color: 'Olive', tags: ['layering'], rationale: 'Adds a light layer and stays within the server-selected budget.' },
  ],
};

const modelOutput = {
  summary: 'These options pair relaxed silhouettes with colors you enjoy.',
  topProductRationale: 'Its easy drape and soft cream tone suit the looks you prefer.',
  candidateRationales: [
    'The wide-leg shape fits your relaxed style.',
    'The soft knit keeps the same comfortable feel.',
    'The clean layer adds variety to your wardrobe.',
  ],
};

function fakeClient(body: unknown = modelOutput, responseOverrides: Record<string, unknown> = {}) {
  const create = vi.fn(async (_params: unknown) => ({
    id: 'resp_demo_001', model: 'gpt-5.4-mini-2026-01-01', status: 'completed',
    output_text: JSON.stringify(body), usage: { input_tokens: 173, output_tokens: 92, total_tokens: 265 },
    ...responseOverrides,
  }));
  return { client: { responses: { create } } as never, create };
}

describe('OpenAI recommendation reasoning', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns bounded reasoning while keeping the server top product, IDs, prices, and approval copy authoritative', async () => {
    const fake = fakeClient();
    const result = await generateOpenAIReasoning(input, { client: fake.client });

    expect(result).toMatchObject({
      summary: modelOutput.summary,
      topProductId: 'denim-01',
      message: 'Hi Maya, we picked Wide Leg Denim ($89.00) for you. Its easy drape and soft cream tone suit the looks you prefer. Review your picks in Ambassadors. Any purchase needs your approval.',
      candidateRationales: [
        { productId: 'denim-01', priceCents: 8900, rationale: modelOutput.candidateRationales[0] },
        { productId: 'knit-02', priceCents: 9900, rationale: modelOutput.candidateRationales[1] },
        { productId: 'jacket-03', priceCents: 12_000, rationale: modelOutput.candidateRationales[2] },
      ],
      metadata: { model: 'gpt-5.4-mini-2026-01-01', responseId: 'resp_demo_001', inputTokens: 173, outputTokens: 92 },
    });

    const params = fake.create.mock.calls[0]?.[0] as Record<string, any>;
    expect(params).toMatchObject({ model: 'gpt-5.4-mini', store: false, max_output_tokens: 1200, reasoning: { effort: 'low' } });
    expect(params.text.format).toMatchObject({ type: 'json_schema', strict: true });
    expect(params.text.format.schema.properties.summary).toMatchObject({ minLength: 1, maxLength: 180 });
    expect(params.text.format.schema.properties.candidateRationales).toMatchObject({ minItems: 3, maxItems: 3 });
    expect(params.text.format.schema.properties.candidateRationales.items).toMatchObject({ minLength: 1, maxLength: 180 });
    expect(params).not.toHaveProperty('tools');
    const promptData = JSON.parse(params.input[1].content[0].text);
    expect(promptData.customer).toEqual({ preferredStyles: ['wide-leg', 'relaxed'], preferredColors: ['cream'], budgetCents: 15_000 });
    expect(promptData.candidates).toHaveLength(3);
    expect(JSON.stringify(promptData)).not.toContain('productId');
    expect(JSON.stringify(promptData)).not.toContain('priceCents');
    expect(JSON.stringify(promptData)).not.toContain('Maya');
  });

  it('rejects invalid input before contacting the provider', async () => {
    const fake = fakeClient();
    await expect(generateOpenAIReasoning({
      ...input,
      candidates: [{ ...input.candidates[0], priceCents: 15_001 }],
    }, { client: fake.client })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fake.create).not.toHaveBeenCalled();
  });

  it('rejects model prose that attempts to make a price or purchase claim', async () => {
    const fake = fakeClient({ ...modelOutput, topProductRationale: 'It is only $20 and ready to buy.' });
    await expect(generateOpenAIReasoning(input, { client: fake.client })).rejects.toMatchObject({
      code: 'INVALID_INPUT', details: { reason: 'unsafe_generated_prose' },
    });
  });

  it('rejects a model response that omits a candidate rationale rather than misaligning IDs', async () => {
    const fake = fakeClient({ ...modelOutput, candidateRationales: modelOutput.candidateRationales.slice(0, 2) });
    await expect(generateOpenAIReasoning(input, { client: fake.client })).rejects.toMatchObject({
      code: 'INVALID_INPUT', details: { reason: 'candidate_count_mismatch' },
    });
  });

  it('sets the exact rationale count from the current approved candidate list', async () => {
    const candidates = input.candidates.slice(0, 2);
    const fake = fakeClient({ ...modelOutput, candidateRationales: modelOutput.candidateRationales.slice(0, 2) });
    await generateOpenAIReasoning({ ...input, candidates }, { client: fake.client });
    const params = fake.create.mock.calls[0]?.[0] as Record<string, any>;
    expect(params.text.format.schema.properties.candidateRationales).toMatchObject({ minItems: 2, maxItems: 2 });
  });

  it('classifies malformed JSON separately from schema and candidate-count failures', async () => {
    const fake = fakeClient(modelOutput, { output_text: '{' });
    await expect(generateOpenAIReasoning(input, { client: fake.client })).rejects.toMatchObject({
      code: 'INVALID_INPUT', details: { reason: 'invalid_json_output' },
    });
  });

  it('rejects overlong model prose as known invalid output', async () => {
    const fake = fakeClient({ ...modelOutput, summary: 'x'.repeat(181) });
    await expect(generateOpenAIReasoning(input, { client: fake.client })).rejects.toMatchObject({
      code: 'INVALID_INPUT', details: { reason: 'invalid_output_schema' },
    });
  });

  it('returns a sanitized provider error without exposing SDK error details', async () => {
    const create = vi.fn(async () => { throw new Error('secret key or request body must not leak'); });
    const client = { responses: { create } } as never;
    await expect(generateOpenAIReasoning(input, { client })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR', message: 'OpenAI reasoning could not be completed.', details: { reason: 'provider_request_failed' },
    });
  });

  it('fails closed when an API key is missing and no injected client is provided', async () => {
    await expect(generateOpenAIReasoning(input, { apiKey: '' })).rejects.toMatchObject({
      code: 'NOT_CONFIGURED', details: { reason: 'missing_api_key' },
    });
  });
});
