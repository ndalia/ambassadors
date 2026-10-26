import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createConsent, getCampaignRecommendations, getDashboard, isSentCampaignConflict, launchCampaign, selectDemoPersona } from '../../src/lib/api-client';

afterEach(() => vi.unstubAllGlobals());

describe('workspace API client', () => {
  it('reads the frozen result envelope and reports the server data mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      data: {
        totalRequests: 2,
        completedOutcomes: 1,
        orders: 1,
        escalations: 1,
        operatorMinutes: 1,
        automatedPlaybookReuses: 0,
        a2aRequests: 0,
        topFailureCodes: [],
        dataMode: 'live_demo',
      },
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-data-mode': 'live_demo' } }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await getDashboard();

    expect(response.data.totalRequests).toBe(2);
    expect(response.dataMode).toBe('live_demo');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/dashboard', expect.objectContaining({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }));
  });

  it('sets the local persona through the same-origin session helper', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      data: {
        actorId: 'maya',
        role: 'customer',
        customerId: 'maya',
        expiresAt: '2026-10-26T12:00:00.000Z',
        simulated: true,
      },
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-data-mode': 'live_demo' } }));
    vi.stubGlobal('fetch', fetchMock);

    await selectDemoPersona('maya');

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/demo/session', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persona: 'maya' }),
    }));
  });

  it('reads a saved campaign recommendation snapshot without creating a preview', async () => {
    const snapshot = {
      campaignId: 'fall-edit',
      customerId: 'maya',
      generatedAt: '2026-10-26T12:00:00.000Z',
      recommendations: [{ productId: 'denim-wide-01', score: 59, reason: 'Saved campaign explanation.' }],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: snapshot }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-data-mode': 'live_demo' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await getCampaignRecommendations('fall-edit', 'maya');

    expect(response.data).toEqual(snapshot);
    expect(response.dataMode).toBe('live_demo');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/campaigns/fall-edit/recommendations?customerId=maya', expect.objectContaining({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }));
  });

  it('surfaces typed write errors without inventing a success response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false,
      error: { code: 'NOT_CONFIGURED', message: 'Writes require the isolated demo database.' },
    }), { status: 503, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = createConsent({
      customerId: 'maya',
      productId: 'denim-wide-01',
      maxPriceCents: 8900,
      idempotencyKey: 'consent-test-001',
    });
    await expect(result).rejects.toMatchObject({ code: 'NOT_CONFIGURED', message: 'Writes require the isolated demo database.' });
  });

  it('preserves campaign conflict details and recognizes only a confirmed sent campaign', async () => {
    const details = { campaignStatus: 'sent', campaignId: 'fall-edit' };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false,
      error: { code: 'CONFLICT', message: 'This campaign was already sent.', details },
    }), { status: 409, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const error = await launchCampaign({ campaignId: 'fall-edit', idempotencyKey: 'fall-edit-test-001' })
      .then(() => null, (reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).details).toEqual(details);
    expect(isSentCampaignConflict(error, 'fall-edit')).toBe(true);
    expect(isSentCampaignConflict(new ApiError('CONFLICT', 'Preview required.'), 'fall-edit')).toBe(false);
    expect(isSentCampaignConflict(new ApiError('CONFLICT', 'Draft conflict.', { campaignStatus: 'draft', campaignId: 'fall-edit' }), 'fall-edit')).toBe(false);
    expect(isSentCampaignConflict(new ApiError('CONFLICT', 'Different campaign.', { campaignStatus: 'sent', campaignId: 'other' }), 'fall-edit')).toBe(false);
    expect(isSentCampaignConflict(new ApiError('UNAUTHORIZED', 'Not allowed.', details), 'fall-edit')).toBe(false);
  });
});
