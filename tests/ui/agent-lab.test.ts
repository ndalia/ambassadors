import { describe, expect, it } from 'vitest';
import type { Customer, Product } from '../../src/contracts';
import { buildAgentRequest, previewProposals, summarizeAgentCard } from '../../src/lib/client/agent-lab';

const maya: Customer = { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: ['minimal', 'wide-leg', 'classic'], preferredColors: ['navy'], size: 'M', budgetCents: 15000, consented: true };
const product = (id: string, priceCents: number, tags: string[]): Product => ({ id, name: id, category: 'Denim', color: 'navy', tags, priceCents, isSale: false, imageHint: '' });

describe('agent lab helpers', () => {
  it('builds a scoped request and previews matching in-budget proposals', () => {
    const request = buildAgentRequest(maya, 12000, ['wide-leg', 'minimal']);
    expect(request).toEqual({ customerId: 'maya', budgetCents: 12000, preferredStyles: ['wide-leg', 'minimal'], intent: 'recommend_and_prepare_cart', customerApprovalRequired: true });
    const proposals = previewProposals([product('a', 8900, ['wide-leg', 'minimal']), product('b', 5000, ['minimal']), product('c', 20000, ['wide-leg'])], request);
    expect(proposals.map((item) => item.productId)).toEqual(['a', 'b']);
    const card = summarizeAgentCard({ name: 'Demo', version: '1.0.0', supportedInterfaces: [{ url: 'http://x/api/a2a', protocolVersion: '1.0' }], capabilities: { streaming: true }, securitySchemes: { demoBearer: {} }, skills: [{ id: 'recommend_and_prepare_cart', name: 'Recommend' }] });
    expect(card).toMatchObject({ name: 'Demo', interfaceUrl: 'http://x/api/a2a', protocolVersion: '1.0', streaming: true, securityScheme: 'demoBearer' });
    expect(card?.skills[0].id).toBe('recommend_and_prepare_cart');
  });

  it('never widens customer authority or trusts a malformed card', () => {
    const request = buildAgentRequest(maya, 99999, ['wide-leg', 'statement']);
    expect(request.budgetCents).toBe(15000);
    expect(request.preferredStyles).toEqual(['wide-leg']);
    expect(request.customerApprovalRequired).toBe(true);
    expect(buildAgentRequest(maya, -5, []).budgetCents).toBe(0);
    expect(buildAgentRequest(maya, Number.NaN, []).budgetCents).toBe(0);
    expect(previewProposals([product('a', 100, ['wide-leg'])], buildAgentRequest(maya, 0, ['wide-leg']))).toEqual([]);
    expect(summarizeAgentCard(null)).toBeNull();
    expect(summarizeAgentCard({ description: 'no name' })).toBeNull();
    expect(summarizeAgentCard([])).toBeNull();
  });
});
