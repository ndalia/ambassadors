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
  expect(host.textContent).toContain('provider accepted');
  expect(host.textContent).toContain('Delivery is not confirmed');
  expect(host.textContent).not.toContain('task-1');
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/customer-agent/sms/preferences');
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
