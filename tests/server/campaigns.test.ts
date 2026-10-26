import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  getDb: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  getDb: mocks.getDb,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));
import { launchCampaign } from '../../src/server/domain/campaigns';
import { AppError } from '../../src/server/errors';

function setupCampaignStatusRead(result: unknown) {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };
  const from = vi.fn().mockReturnValue(query);
  mocks.getDb.mockReturnValue({ from });
  return { from, query };
}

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

  it('adds sent campaign context only when an org-scoped status read confirms it', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.rpc.mockRejectedValue(new AppError('CONFLICT', 'This campaign has already been launched.'));
    const read = setupCampaignStatusRead({ data: { status: 'sent' }, error: null });

    await expect(launchCampaign('fall-edit', 'launch-002', 'manager_demo')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Campaign has already been launched.',
      details: { campaignStatus: 'sent', campaignId: 'fall-edit' },
    });
    expect(read.from).toHaveBeenCalledExactlyOnceWith('campaigns');
    expect(read.query.select).toHaveBeenCalledExactlyOnceWith('status');
    expect(read.query.eq).toHaveBeenNthCalledWith(1, 'org_id', 'northline');
    expect(read.query.eq).toHaveBeenNthCalledWith(2, 'id', 'fall-edit');
  });

  it('preserves draft conflicts from missing campaign previews', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const conflict = new AppError('CONFLICT', 'Preview each targeted customer before launch.');
    mocks.rpc.mockRejectedValue(conflict);
    setupCampaignStatusRead({ data: { status: 'draft' }, error: null });

    await expect(launchCampaign('fall-edit', 'launch-003', 'manager_demo')).rejects.toBe(conflict);
  });

  it('preserves the RPC conflict when campaign status is missing or unreadable', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const conflict = new AppError('CONFLICT', 'Preview each targeted customer before launch.');
    mocks.rpc.mockRejectedValue(conflict);
    const read = setupCampaignStatusRead({ data: null, error: null });
    await expect(launchCampaign('missing', 'launch-004', 'manager_demo')).rejects.toBe(conflict);

    read.query.maybeSingle.mockRejectedValueOnce(new Error('database read failed'));
    await expect(launchCampaign('fall-edit', 'launch-005', 'manager_demo')).rejects.toBe(conflict);
  });
});
