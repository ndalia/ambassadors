import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getShipmentRecoveryPreview, enqueueCustomerExperience, getWorkflowWorkspace, updateWorkflowDefinition, createCustomerContext, updateCustomerContext, getCustomerBrain, advanceCustomerAgentTask, createCustomerAgentTask, getCustomerOutreachDraft, getCustomerTaskReasoning, generateCustomerTaskReasoning, sendTelegramOutreach, createConsent, getCampaignRecommendations, getDashboard, getTeamAccess, disableTeamAccess, getZapierCatalogSourcePage, getZapierStockSourcePage, isSentCampaignConflict, launchCampaign, selectDemoPersona } from '../../src/lib/api-client';
import { getRunEventsPage } from '../../src/lib/client/run-history';

afterEach(() => vi.unstubAllGlobals());

describe('workspace API client', () => {
  it('reads paged catalog and stock sources with trimmed server-side filters and abort signals', async () => {
    const catalog = {
      enabled: true, configured: true, endpoint: '/api/integrations/zapier/catalog-updates', revisionEndpointTemplate: '/api/integrations/zapier/catalog/{productId}/revision',
      products: [{ product: { id: 'olive/jacket', name: 'Olive Jacket', category: 'Outerwear', color: 'olive', tags: ['technical'], priceCents: 9800, isSale: true, imageHint: '' }, revision: 2, lastSourceAt: null }], total: 4, limit: 20, nextCursor: 'catalog-next', receipts: [],
    };
    const stock = {
      enabled: true, configured: true, endpoint: '/api/integrations/zapier/stock-adjustments', revisionEndpointTemplate: '/api/integrations/zapier/stock/{productId}/{locationId}/revision',
      rows: [{ productId: 'olive/jacket', productName: 'Olive Jacket', locationId: 'SF-STORE', quantity: 0, revision: 3, lastSourceAt: null }], total: 1, limit: 20, nextCursor: null, receipts: [],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: catalog })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: stock })));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    expect((await getZapierCatalogSourcePage({ q: '  Olive Jacket  ', cursor: 'catalog-cursor', limit: 20 }, controller.signal)).data.nextCursor).toBe('catalog-next');
    expect((await getZapierStockSourcePage({ q: ' olive ', location: 'SF-STORE', outOfStock: true, limit: 20 }, controller.signal)).data.rows[0].quantity).toBe(0);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/catalog-source/page?q=Olive+Jacket&cursor=catalog-cursor&limit=20');
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/stock-source/page?q=olive&limit=20&location=SF-STORE&outOfStock=true');
  });

  it('rejects malformed paged source metadata and duplicate stock mappings', async () => {
    const base = { enabled: true, configured: true, endpoint: '/catalog', revisionEndpointTemplate: '/catalog/{productId}', products: [], total: 0, limit: 20, nextCursor: '', receipts: [] };
    const duplicateStock = { enabled: true, configured: true, endpoint: '/stock', revisionEndpointTemplate: '/stock/{productId}/{locationId}', rows: [
      { productId: 'jacket', productName: 'Jacket', locationId: 'ONLINE', quantity: 1, revision: 0, lastSourceAt: null },
      { productId: 'jacket', productName: 'Jacket', locationId: 'ONLINE', quantity: 2, revision: 1, lastSourceAt: null },
    ], total: 2, limit: 20, nextCursor: null, receipts: [] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: base })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: duplicateStock })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getZapierCatalogSourcePage()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(getZapierStockSourcePage()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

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

  it('rejects a paged run response containing an event from another run', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: {
      items: [{ id: 'event-1', runId: 'other-run', type: 'tool_called', actor: 'brand_agent', summary: 'foreign', timestamp: '2026-11-03T00:00:00.000Z' }], total: 1, nextCursor: null, limit: 20,
    } }))));
    await expect(getRunEventsPage('run-1')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reads the exact hosted staff roster and rejects duplicate or private identity fields', async () => {
    const roster = {
      asOf: '2026-11-04T20:00:00.000Z',
      scope: 'single_workspace',
      mode: 'hosted',
      items: [
        { actorId: 'operator_demo', role: 'operator', enabled: true, version: 3, createdAt: '2026-11-01T20:00:00.000Z', disabledAt: null },
        { actorId: 'manager_demo', role: 'manager', enabled: true, version: 1, createdAt: '2026-11-01T20:00:00.000Z', disabledAt: null },
      ],
    };
    const duplicate = { ...roster, items: [roster.items[0], { ...roster.items[0], version: 4 }] };
    const privateIdentity = { ...roster, items: [{ ...roster.items[0], authUserId: 'private-auth-user' }, roster.items[1]] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: roster })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: duplicate })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: privateIdentity })));
    vi.stubGlobal('fetch', fetchMock);

    expect((await getTeamAccess()).data.items).toHaveLength(2);
    await expect(getTeamAccess()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(getTeamAccess()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/team/access', expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store' }));
  });

  it('posts the reviewed version and accepts an exact replay receipt', async () => {
    const input = { actorId: 'operator_demo', expectedVersion: 3, idempotencyKey: 'team-disable-key-001' };
    const receipt = { id: 'receipt-1', actorId: 'operator_demo', enabled: false, version: 4, disabledAt: '2026-11-04T20:01:00.000Z', disabledBy: 'manager_demo', replayed: true };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: receipt }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await disableTeamAccess(input);

    expect(result.data.replayed).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/team/access/disable', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }));
  });

  it('rejects manager targets and receipts with wrong version or timestamp', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: {
      id: 'receipt-1', actorId: 'operator_demo', enabled: false, version: 4, disabledAt: 'not-a-timestamp', disabledBy: 'manager_demo', replayed: false,
    } })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(disableTeamAccess({ actorId: 'manager_demo', expectedVersion: 3, idempotencyKey: 'team-disable-key-002' }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(disableTeamAccess({ actorId: 'operator_demo', expectedVersion: 2, idempotencyKey: 'team-disable-key-003' }))
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});


describe('customer agent API integration', () => {
  it('advances the persisted version through the customer session without browser bearer credentials', async () => {
    const task = { id: 'task-1', customerId: 'maya', version: 0, state: 'queued' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: task })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { ...task, version: 1, state: 'running' } })));
    vi.stubGlobal('fetch', fetchMock);
    const created = await createCustomerAgentTask('create-task-001');
    const advanced = await advanceCustomerAgentTask(created.data.id, created.data.version, 'advance-task-001');
    expect(advanced.data.version).toBe(1);
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/customer-agent/tasks/task-1/advance', expect.objectContaining({
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 0, idempotencyKey: 'advance-task-001' }),
    }));
  });

  it('reads the outgoing draft and preserves its unsent delivery state', async () => {
    const draft = { taskId: 'task-1', customerId: 'maya', state: 'draft', message: 'Maya, a wide-leg denim pick for you.', delivery: { state: 'not_configured', reason: 'Connect an SMS sender.' } };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: draft })));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getCustomerOutreachDraft('task-1');
    expect(result.data).toEqual(draft);
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/customer-agent/tasks/task-1/outreach', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  });
});


it('sends only task version and the retained key, leaving Telegram recipient and message ownership on the server', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: { id: 'receipt-1', taskId: 'task-1', customerId: 'maya', taskVersion: 2, status: 'accepted' } })));
  vi.stubGlobal('fetch', fetchMock);
  const result = await sendTelegramOutreach('task-1', 2, 'sms-stable-key-001');
  expect(result.data.status).toBe('accepted');
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/customer-agent/tasks/task-1/outreach/telegram/send', expect.objectContaining({
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: 2, idempotencyKey: 'sms-stable-key-001' }),
  }));
});


it('reads saved reasoning without a model call and generates only through an explicit task-scoped POST', async () => {
  const result = { id: 'reasoning-1', taskId: 'task-1', customerId: 'maya', taskVersion: 2, status: 'ready' };
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true, data: result }))));
  vi.stubGlobal('fetch', fetchMock);
  await getCustomerTaskReasoning('task-1');
  await generateCustomerTaskReasoning('task-1', 2, 'reasoning-stable-key-001');
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/customer-agent/tasks/task-1/reasoning', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/customer-agent/tasks/task-1/reasoning', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: 2, idempotencyKey: 'reasoning-stable-key-001' }),
  }));
});


it('uses the staff customer scope without changing the active session cookie', async () => {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true, data: {} }))));
  vi.stubGlobal('fetch', fetchMock);
  await getCustomerBrain('custom-customer-1');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/customers/custom-customer-1/agent/brain', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
});

it('persists explicit customer context and updates using the returned revision', async () => {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true, data: {} }))));
  vi.stubGlobal('fetch', fetchMock);
  const input = { name: 'Alex', size: 'M', preferredStyles: ['minimal'], preferredColors: ['cream'], budgetCents: 10000, notes: 'Needs an everyday layer.', consented: true, idempotencyKey: 'context-save-001' };
  await createCustomerContext(input);
  await updateCustomerContext('alex', { ...input, expectedRevision: 3 });
  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/customers', expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }));
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/customers/alex/context', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...input, expectedRevision: 3 }) }));
});


it('reads workflow activity from the server and applies only an explicitly versioned rule change', async () => {
  const definition = { id: 'purchase_confirmation', name: 'Purchase confirmation', enabled: false, revision: 4 };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { workflows: [definition], signals: { completedPurchases: 3, confirmationsAccepted: 2 }, proposals: [] } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { ...definition, enabled: true, revision: 5 } })));
  vi.stubGlobal('fetch', fetchMock);
  const workspace = await getWorkflowWorkspace();
  expect(workspace.data.signals.completedPurchases).toBe(3);
  const update = await updateWorkflowDefinition('purchase_confirmation', { expectedRevision: 4, enabled: true, idempotencyKey: 'workflow-apply-001' });
  expect(update.data.revision).toBe(5);
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/workflows/purchase_confirmation', expect.objectContaining({ method: 'PUT', credentials: 'same-origin', body: JSON.stringify({ expectedRevision: 4, enabled: true, idempotencyKey: 'workflow-apply-001' }) }));
});

it('surfaces a server role rejection instead of reporting a workflow as applied', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Only managers can apply workflow changes.' } }), { status: 403 })));
  await expect(updateWorkflowDefinition('personalized_followup', { expectedRevision: 2, enabled: true, idempotencyKey: 'workflow-operator-001' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
});


it('triggers promotion for the independently selected customer through the shared durable command endpoint', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: { customerId: 'alex', state: 'skipped', reasonCode: 'PROMOTIONS_DISABLED' } })));
  vi.stubGlobal('fetch', fetchMock);
  const result = await enqueueCustomerExperience({ customerId: 'alex', idempotencyKey: 'promotion-stable-001', expectedActorId: 'operator_demo' });
  expect(result.data.state).toBe('skipped');
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/customer-experiences', expect.objectContaining({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ customerId: 'alex', idempotencyKey: 'promotion-stable-001', expectedActorId: 'operator_demo' }) }));
});


it('loads shipment recovery as a read-only preview with manager approval required', async () => {
  const preview = { customerId: 'priya', customerName: 'Priya Shah', state: 'proposed', scenario: 'shipment_delay', order: { orderId: 'order-1', productId: 'dress-burgundy-01', productName: 'Satin Midi Dress', totalCents: 11800, purchasedAt: '2026-10-28T20:00:00.000Z', color: 'burgundy' }, message: 'A matching alternative is available for review.', matches: [], requiresManagerApproval: true };
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: preview })));
  vi.stubGlobal('fetch', fetchMock);
  const result = await getShipmentRecoveryPreview('priya');
  expect(result.data.order?.orderId).toBe('order-1');
  expect(result.data.requiresManagerApproval).toBe(true);
  expect(result.data.state).toBe('proposed');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/workflows/shipment_recovery/preview?customerId=priya', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
});
