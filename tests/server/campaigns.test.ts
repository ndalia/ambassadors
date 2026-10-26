import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));
import { launchCampaign } from '../../src/server/domain/campaigns';

describe('launchCampaign', () => {
  beforeEach(() => vi.resetAllMocks());

  it('calls the transactional launch RPC with the authenticated actor and idempotency key', async () => {
    const receipt = {
      campaignId: 'fall-edit',
      eventIds: ['event-campaign', 'event-maya', 'event-jordan', 'event-priya'],
      customersTargeted: 3,
      simulated: true as const,
    };
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.rpc.mockResolvedValue(receipt);

    await expect(launchCampaign('fall-edit', 'launch-001', 'manager_demo')).resolves.toEqual(receipt);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_launch', {
      p_org: 'northline',
      p_actor: 'manager_demo',
      p_payload: { campaignId: 'fall-edit', idempotencyKey: 'launch-001' },
    });
  });

  it('keeps writes disabled without the demo database', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    await expect(launchCampaign('fall-edit', 'launch-001', 'operator_demo')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('leaves unknown campaign checks to the transactional launch RPC', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.rpc.mockRejectedValue({ code: 'NOT_FOUND' });
    await expect(launchCampaign('missing', 'launch-001', 'operator_demo')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
});
