// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { advanceBrowserSessionRevision } from '../../src/lib/api-client';

const portal = vi.hoisted(() => ({ mode: 'supabase' as 'supabase' | 'local-demo', busy: false }));
vi.mock('../../src/components/PortalSessionGate', () => ({ usePortalAccount: () => portal }));
import { CustomerSmsConsentPanel } from '../../src/components/CustomerSmsConsentPanel';

const contact = { id: 'sms-contact-1', maskedPhone: '••••0142', verifiedUntil: '2026-11-04T22:00:00.000Z', optedOut: false };
const consent = { id: 'sms-consent-1', contactId: contact.id, expiresAt: '2026-11-04T21:00:00.000Z', revoked: false, used: false };
const preferences = { asOf: '2026-11-04T20:00:00.000Z', configuration: 'server_configured' as const, canGrant: true, contact, consent, latestReceipt: null };
const accepted = { id: 'sms-receipt-1', taskId: 'task-1', channel: 'sms' as const, state: 'accepted' as const };
const taskId = '70000000-0000-4000-8000-000000000012';
const queueConsentId = '70000000-0000-4000-8000-000000000014';
const task = { id: taskId, agentId: '70000000-0000-4000-8000-000000000011', customerId: 'maya', kind: 'prepare_recommendations' as const,
  state: 'queued' as const, version: 0, checkpoint: { step: 'queued' as const, brainRevision: 1 }, createdAt: '2026-11-04T20:00:00.000Z', updatedAt: '2026-11-04T20:00:00.000Z' };
const queued = { id: '70000000-0000-4000-8000-000000000013', taskId, channel: 'sms' as const, state: 'ready' as const };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  portal.mode = 'supabase'; portal.busy = false;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
}

it('loads the customer-owned status and keeps accepted distinct from delivered', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, latestReceipt: accepted }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.textContent).toContain('••••0142');
  expect(host.textContent).toContain('request was accepted');
  expect(host.textContent).toContain('Delivery is not confirmed');
  expect(host.querySelector<HTMLAnchorElement>('a[href="/shop/maya?taskId=task-1"]')?.textContent).toContain('Open your recommendation card');
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/customer-agent/sms/preferences');
});

it('reopens the persisted recommendation card after a reload', async () => {
  const fetcher = vi.fn().mockImplementation(async () => ok({ ...preferences, latestReceipt: queued }));
  vi.stubGlobal('fetch', fetcher);
  const assertCardLink = () => expect(host.querySelector<HTMLAnchorElement>(`a[href="/shop/maya?taskId=${taskId}"]`)?.textContent).toContain('Open your recommendation card');
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  assertCardLink();
  await act(async () => root.unmount());
  host.innerHTML = '';
  root = createRoot(host);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  assertCardLink();
});

it('does not promise scheduler behavior for pending SMS states', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, latestReceipt: { ...accepted, state: 'retry' } }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.textContent).toContain('A retry is pending');
  expect(host.textContent).toContain('Delivery is not confirmed');
  expect(host.textContent).not.toContain('will be retried');
});

it('requires an explicit checkbox and preserves the grant request shape', async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/consents')) return ok({ id: 'grant-receipt-1', contactId: contact.id, purpose: 'demo_notification', expiresAtMs: Date.now() + 3_600_000 });
    return ok(preferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const button = host.querySelector<HTMLButtonElement>('button:not([type="button"])') ?? Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Grant'));
  expect(button).toBeDefined();
  expect(button?.disabled).toBe(true);
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(checkbox).not.toBeNull();
  await act(async () => checkbox!.click());
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
  await settle();
  const call = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/consents') && (init as RequestInit | undefined)?.method === 'POST');
  expect(call).toBeDefined();
  expect(JSON.parse(String((call![1] as RequestInit).body))).toMatchObject({ contactId: contact.id, expiresInSeconds: 3600 });
  expect(host.textContent).toContain('SMS consent is saved');
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/notifications/sms'))).toBe(false);
});

it('queues one task-bound SMS notification only after an explicit current grant', async () => {
  const activePreferences = { ...preferences, contact: { ...contact, verifiedUntil: new Date(Date.now() + 3_600_000).toISOString() }, consent: { ...consent, id: queueConsentId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } };
  let queuedState = false;
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/tasks')) return ok(task);
    if (init?.method === 'POST' && url.endsWith(`/tasks/${taskId}/notifications/sms`)) { queuedState = true; return ok(queued); }
    return ok(queuedState ? { ...activePreferences, consent: { ...activePreferences.consent, used: true }, latestReceipt: queued } : activePreferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const queueButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Request one demo SMS'));
  expect(queueButton).toBeDefined();
  await act(async () => queueButton!.click());
  await settle();
  const taskCall = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/tasks') && (init as RequestInit | undefined)?.method === 'POST');
  const notificationCall = fetcher.mock.calls.find(([url, init]) => String(url).endsWith(`/tasks/${taskId}/notifications/sms`) && (init as RequestInit | undefined)?.method === 'POST');
  expect(taskCall).toBeDefined();
  expect(JSON.parse(String((taskCall![1] as RequestInit).body))).toEqual({ kind: 'prepare_recommendations', idempotencyKey: 'sms-task-' + queueConsentId });
  expect(notificationCall).toBeDefined();
  expect(JSON.parse(String((notificationCall![1] as RequestInit).body))).toEqual({ idempotencyKey: 'sms-notify-' + queueConsentId, expectedConsentId: queueConsentId });
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/advance'))).toBe(false);
  expect(host.textContent).toContain('SMS request recorded');
  expect(host.textContent).toContain('does not place an order');
  expect(host.querySelector<HTMLAnchorElement>(`a[href="/shop/maya?taskId=${taskId}"]`)?.textContent).toContain('Open your recommendation card');
});

it('keeps task and notification keys stable across uncertain create and enqueue retries', async () => {
  const activePreferences = { ...preferences, contact: { ...contact, verifiedUntil: new Date(Date.now() + 3_600_000).toISOString() }, consent: { ...consent, id: queueConsentId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } };
  let createAttempts = 0; let notificationAttempts = 0;
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/tasks')) {
      createAttempts++;
      if (createAttempts === 1) throw new Error('create acknowledgement lost');
      return ok(task);
    }
    if (init?.method === 'POST' && url.endsWith(`/tasks/${taskId}/notifications/sms`)) {
      notificationAttempts++;
      if (notificationAttempts === 1) throw new Error('enqueue acknowledgement lost');
      return ok(queued);
    }
    return ok(activePreferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const clickQueue = async () => {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Request one demo SMS') || value.textContent?.includes('Check existing SMS request'));
    expect(button).toBeDefined();
    await act(async () => button!.click());
    await settle();
  };
  await clickQueue();
  expect(host.textContent).toContain('Retry keeps the same task and request keys');
  await clickQueue();
  expect(host.textContent).toContain('Check the existing request to retry the same task');
  await clickQueue();
  expect(host.textContent).toContain('Existing SMS request found');
  const taskCalls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith('/tasks') && (init as RequestInit | undefined)?.method === 'POST');
  const notificationCalls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith(`/tasks/${taskId}/notifications/sms`) && (init as RequestInit | undefined)?.method === 'POST');
  expect(taskCalls).toHaveLength(2);
  expect(notificationCalls).toHaveLength(2);
  expect((taskCalls[0][1] as RequestInit).body).toBe((taskCalls[1][1] as RequestInit).body);
  expect((notificationCalls[0][1] as RequestInit).body).toBe((notificationCalls[1][1] as RequestInit).body);
});

it('checks the same pending request after the grant is replaced without creating another task', async () => {
  const activePreferences = {
    ...preferences,
    contact: { ...contact, verifiedUntil: new Date(Date.now() + 3_600_000).toISOString() },
    consent: { ...consent, id: queueConsentId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  };
  const expiredPreferences = {
    ...activePreferences,
    consent: { ...activePreferences.consent, expiresAt: '2020-01-01T00:00:00.000Z' },
  };
  const replacementConsentId = '70000000-0000-4000-8000-000000000015';
  const replacedPreferences = {
    ...activePreferences,
    consent: { ...activePreferences.consent, id: replacementConsentId },
  };
  let preferenceReads = 0;
  let notificationAttempts = 0;
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/tasks')) return ok(task);
    if (init?.method === 'POST' && url.endsWith(`/tasks/${taskId}/notifications/sms`)) {
      notificationAttempts++;
      if (notificationAttempts === 1) throw new Error('enqueue acknowledgement lost');
      return ok(queued);
    }
    preferenceReads++;
    return ok(preferenceReads === 1 ? activePreferences : preferenceReads === 2 ? expiredPreferences : replacedPreferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const request = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Request one demo SMS'));
  expect(request).toBeDefined();
  await act(async () => request!.click());
  await settle();
  expect(host.textContent).toContain('Check the existing request to retry the same task');
  const refresh = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Refresh SMS status'));
  expect(refresh).toBeDefined();
  await act(async () => refresh!.click());
  await settle();
  const retry = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Check existing SMS request'));
  expect(retry).toBeDefined();
  expect(host.textContent).not.toContain('Request one demo SMS');
  await act(async () => refresh!.click());
  await settle();
  expect(Array.from(host.querySelectorAll<HTMLButtonElement>('button')).some(value => value.textContent?.includes('Check existing SMS request'))).toBe(true);
  expect(host.textContent).not.toContain('Request one demo SMS');
  await act(async () => retry!.click());
  await settle();
  const taskCalls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith('/tasks') && (init as RequestInit | undefined)?.method === 'POST');
  const notificationCalls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith(`/tasks/${taskId}/notifications/sms`) && (init as RequestInit | undefined)?.method === 'POST');
  expect(taskCalls).toHaveLength(1);
  expect(notificationCalls).toHaveLength(2);
  expect(JSON.parse(String((notificationCalls[0][1] as RequestInit).body))).toEqual({ idempotencyKey: 'sms-notify-' + queueConsentId, expectedConsentId: queueConsentId });
  expect((notificationCalls[0][1] as RequestInit).body).toBe((notificationCalls[1][1] as RequestInit).body);
  expect(host.textContent).toContain('Existing SMS request found');
  expect(host.textContent).toContain('does not place an order');
});

it('does not offer queueing without a current unused grant and verified server configuration', async () => {
  const cases = [
    { name: 'no consent', value: { ...preferences, consent: null } },
    { name: 'used consent', value: { ...preferences, consent: { ...consent, used: true } } },
    { name: 'expired consent', value: { ...preferences, consent: { ...consent, expiresAt: '2020-01-01T00:00:00.000Z' } } },
    { name: 'expired contact', value: { ...preferences, contact: { ...contact, verifiedUntil: '2020-01-01T00:00:00.000Z' } } },
    { name: 'incomplete configuration', value: { ...preferences, configuration: 'configuration_incomplete' as const } },
    { name: 'opted out contact', value: { ...preferences, contact: { ...contact, optedOut: true } } },
  ];
  for (const scenario of cases) {
    const fetcher = vi.fn().mockResolvedValue(ok(scenario.value));
    vi.stubGlobal('fetch', fetcher);
    await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
    await settle();
    expect(Array.from(host.querySelectorAll('button')).some(value => value.textContent?.includes('Request one demo SMS')), scenario.name).toBe(false);
  }
});

it('does not enqueue after the customer scope changes during task creation', async () => {
  const activePreferences = { ...preferences, contact: { ...contact, verifiedUntil: new Date(Date.now() + 3_600_000).toISOString() }, consent: { ...consent, id: queueConsentId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } };
  let finishTask!: (value: Response) => void;
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/tasks')) return new Promise<Response>(resolve => { finishTask = resolve; });
    if (init?.method === 'POST' && url.includes('/notifications/sms')) return ok(queued);
    return ok(activePreferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const queueButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent?.includes('Request one demo SMS'));
  await act(async () => queueButton!.click());
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'jordan' })));
  await act(async () => finishTask(ok(task)));
  await settle();
  expect(fetcher.mock.calls.some(([url, init]) => String(url).includes('/notifications/sms') && (init as RequestInit | undefined)?.method === 'POST')).toBe(false);
});

it('offers a first grant when there is no previous consent', async () => {
  const firstGrantPreferences = { ...preferences, consent: null };
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/consents')) return ok({ id: 'grant-receipt-1', contactId: contact.id, purpose: 'demo_notification', expiresAtMs: Date.now() + 3_600_000 });
    return ok(firstGrantPreferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(Array.from(host.querySelectorAll('button')).some((value) => value.textContent?.includes('Grant SMS consent'))).toBe(true);
});

it('retries an uncertain grant with the same idempotency key', async () => {
  let grantAttempts = 0;
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/consents')) {
      grantAttempts++;
      if (grantAttempts === 1) throw new Error('connection lost');
      return ok({ id: 'grant-receipt-1', contactId: contact.id, purpose: 'demo_notification', expiresAtMs: Date.now() + 3_600_000 });
    }
    return ok(preferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => checkbox.click());
  const grant = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Grant'))!;
  await act(async () => grant.click());
  await settle();
  expect(host.textContent).toContain('Retry keeps the same request key');
  await act(async () => grant.click());
  await settle();
  const calls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith('/consents') && (init as RequestInit | undefined)?.method === 'POST');
  expect(calls).toHaveLength(2);
  expect((calls[0][1] as RequestInit).body).toBe((calls[1][1] as RequestInit).body);
});

it('posts only the idempotency key when revoking reviewed consent', async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/revoke')) return ok({ id: 'revoke-receipt-1', revoked: true });
    return ok(preferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const revoke = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Revoke'))!;
  await act(async () => revoke.click());
  await settle();
  const call = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/revoke') && (init as RequestInit | undefined)?.method === 'POST');
  expect(call).toBeDefined();
  expect(Object.keys(JSON.parse(String((call![1] as RequestInit).body)))).toEqual(['idempotencyKey']);
  expect(String(call![0])).toContain('/consents/sms-consent-1/revoke');
});

it('keeps revoke available for an existing consent when new grants are disabled', async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/revoke')) return ok({ id: 'sms-consent-1', revoked: true });
    return ok({ ...preferences, configuration: 'configuration_incomplete', canGrant: false });
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.textContent).toContain('not configured');
  const revoke = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Revoke'))!;
  expect(revoke.disabled).toBe(false);
  await act(async () => revoke.click());
  await settle();
  expect(fetcher.mock.calls.some(([url, init]) => String(url).endsWith('/revoke') && (init as RequestInit | undefined)?.method === 'POST')).toBe(true);
});

it('fails closed when canGrant is true without a reviewed contact', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, canGrant: true, contact: null, consent: null }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be verified');
  expect(host.textContent).not.toContain('No verified SMS contact');
});

it('does not offer a grant for an opted-out contact even when canGrant is true', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, canGrant: true, contact: { ...contact, optedOut: true }, consent: null }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be verified');
  expect(host.textContent).not.toContain('STOP means there is no renewal');
});

it('clears the consent review checkbox when a fresh status snapshot is requested', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok(preferences));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => checkbox.click());
  expect(checkbox.checked).toBe(true);
  const refresh = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Refresh SMS status'))!;
  await act(async () => refresh.click());
  await settle();
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
});

it('leaves refresh available after an initial status error', async () => {
  let reads = 0;
  const fetcher = vi.fn().mockImplementation(async () => {
    reads++;
    if (reads === 1) throw new Error('status unavailable');
    return ok(preferences);
  });
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const refresh = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((value) => value.textContent?.includes('Refresh SMS status'))!;
  expect(refresh.disabled).toBe(false);
  await act(async () => refresh.click());
  await settle();
  expect(host.textContent).toContain('••••0142');
});

it('keeps local demo setup honest and does not call hosted SMS endpoints', async () => {
  portal.mode = 'local-demo';
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  expect(host.textContent).toContain('available after hosted sign-in');
  expect(fetcher).not.toHaveBeenCalled();
});

it('fails closed on extra response fields', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, extra: true }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be verified');
  expect(host.textContent).not.toContain('••••0142');
});

it('rejects an unmasked phone value at the client boundary', async () => {
  const fetcher = vi.fn().mockResolvedValue(ok({ ...preferences, contact: { ...contact, maskedPhone: '+14155550142' } }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be verified');
  expect(host.textContent).not.toContain('+14155550142');
});

it('ignores a late response after the customer scope changes', async () => {
  const finishers: ((value: Response) => void)[] = [];
  const fetcher = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => { finishers.push(resolve); }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'jordan' })));
  expect(finishers).toHaveLength(2);
  await act(async () => finishers[0](ok(preferences)));
  expect(host.textContent).not.toContain('••••0142');
});

it('ignores a late response after the hosted browser session revision changes', async () => {
  let finish!: (value: Response) => void;
  const fetcher = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  advanceBrowserSessionRevision();
  await act(async () => finish(ok(preferences)));
  expect(host.textContent).not.toContain('••••0142');
});

it('does not read while the customer session is restoring', async () => {
  portal.busy = true;
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  expect(host.textContent).toContain('Restoring your customer session');
  expect(fetcher).not.toHaveBeenCalled();
});

it('resets snapshot and review after a browser session revision rerender', async () => {
  const fetcher = vi.fn().mockImplementation(async () => ok(preferences));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  await settle();
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => checkbox.click());
  expect(checkbox.checked).toBe(true);
  advanceBrowserSessionRevision();
  await act(async () => root.render(createElement(CustomerSmsConsentPanel, { customerId: 'maya' })));
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBeFalsy();
  await settle();
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
