import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revokeMemoryConsent } from '../../src/server/agents/customer-agent';
import type { Principal } from '../../src/server/auth';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getCustomer: vi.fn(),
  getCatalogWithStock: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: () => true,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));

vi.mock('../../src/server/repositories/reads', () => ({
  getCustomer: mocks.getCustomer,
  getCatalogWithStock: mocks.getCatalogWithStock,
}));

const customer: Principal = {
  actorId: 'maya',
  role: 'customer',
  customerId: 'maya',
  orgId: 'northline',
  expiresAt: Date.now() + 60_000,
};

const consentId = 'ad75efca-1120-4de6-bf60-2d68064f71c3';

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.getCustomer.mockReset().mockResolvedValue({ consented: false });
  mocks.getCatalogWithStock.mockReset();
});

describe('customer memory consent revocation', () => {
  it('lets the verified owner revoke after base customer consent is withdrawn', async () => {
    const response = {
      id: consentId,
      agentId: 'cf8b54c1-d436-4a4a-962b-0d938a6fd8ad',
      purpose: 'recommendations',
      expiresAt: '2026-10-26T12:00:00.000Z',
      revokedAt: '2026-10-26T12:01:00.000Z',
      revoked: true,
      scrubbedMemoryCount: 1,
      brainRevision: 2,
    };
    mocks.rpc.mockResolvedValueOnce(response);

    await expect(revokeMemoryConsent(customer, consentId, 'revoke-after-withdrawal-001')).resolves.toEqual(response);

    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_revoke_memory_consent', {
      p_org: 'northline',
      p_actor: 'maya',
      p_consent_id: consentId,
      p_key: 'revoke-after-withdrawal-001',
    });
  });

  it('rejects a principal whose customer identity does not match the actor', async () => {
    const mismatchedPrincipal = { ...customer, customerId: 'jordan' };

    await expect(revokeMemoryConsent(mismatchedPrincipal, consentId, 'revoke-wrong-owner-001'))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
