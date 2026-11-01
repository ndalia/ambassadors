import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import { getPortalTelegramConnection, issuePortalTelegramLink, confirmPortalTelegramLink, revokePortalTelegramContact, updatePortalTelegramPurpose } from '../../src/lib/client/portal-api';
import { TelegramConnectionPanel, shouldPollTelegramConnection, telegramConnectionActionKey, telegramConnectionStage } from '../../src/components/TelegramConnectionPanel';
import type { TelegramConnectionWorkspace } from '../../src/contracts';

const workspace: TelegramConnectionWorkspace = { customerId: 'maya', contact: { id: 'contact-1', mode: 'customer_linked', status: 'active', purpose: 'transactional', revision: 4, recipientLabel: 'Your connected private Telegram chat', updatedAt: '2026-10-28T20:00:00Z' } };
const pending: TelegramConnectionWorkspace = { ...workspace, pendingLink: { id: 'link-1', state: 'waiting_for_telegram', purpose: 'transactional', expiresAt: '2026-10-28T20:10:00Z' } };
const response = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
const session = response({ customerId: 'maya', role: 'customer' });
const now = Date.parse('2026-10-28T20:01:00Z');
afterEach(() => vi.unstubAllGlobals());

it('polls only the expected customer without rotating either session or retrieving a private link', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response(pending)); vi.stubGlobal('fetch', fetchMock);
  const result = await getPortalTelegramConnection('maya');
  expect(result).toEqual(pending);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/portal/telegram?customerId=maya', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  expect(JSON.stringify(result)).not.toContain('deepLink');
});

it('binds every mutation to the displayed customer and passes exact revisions and stable caller keys', async () => {
  const issue = { customerId: 'maya', id: 'link-1', state: 'waiting_for_telegram', expiresAt: pending.pendingLink!.expiresAt, deepLink: 'https://t.me/ambassadors_bot?start=private-one-time-proof' };
  const fetchMock = vi.fn().mockImplementation(async (url: string) => url === '/api/portal/session' ? response({ customerId: 'maya' }) : url === '/api/portal/telegram/links' ? response(issue) : response(workspace)); vi.stubGlobal('fetch', fetchMock);
  const issued = await issuePortalTelegramLink({ customerId: 'maya', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'issue-stable' });
  expect(issued.deepLink).toBe(issue.deepLink);
  await confirmPortalTelegramLink('link/1', { customerId: 'maya', expectedContactRevision: 4, idempotencyKey: 'confirm-stable' });
  await updatePortalTelegramPurpose('contact/1', { customerId: 'maya', purpose: 'transactional_and_proactive', expectedRevision: 4, idempotencyKey: 'purpose-stable' });
  await revokePortalTelegramContact('contact/1', { customerId: 'maya', expectedRevision: 5, idempotencyKey: 'revoke-stable' });
  expect(fetchMock).toHaveBeenCalledTimes(8);
  const writes = fetchMock.mock.calls.filter((call) => call[0] !== '/api/portal/session');
  expect(writes.map((call) => call[0])).toEqual(['/api/portal/telegram/links', '/api/portal/telegram/links/link%2F1/confirm', '/api/portal/telegram/contacts/contact%2F1/purpose', '/api/portal/telegram/contacts/contact%2F1/revoke']);
  expect(writes.map((call) => JSON.parse(call[1].body))).toEqual([
    { customerId: 'maya', purpose: 'transactional', expectedContactRevision: null, idempotencyKey: 'issue-stable' },
    { customerId: 'maya', expectedContactRevision: 4, idempotencyKey: 'confirm-stable' },
    { customerId: 'maya', purpose: 'transactional_and_proactive', expectedRevision: 4, idempotencyKey: 'purpose-stable' },
    { customerId: 'maya', expectedRevision: 5, idempotencyKey: 'revoke-stable' },
  ]);
  expect(writes.every((call) => !('messagePreference' in JSON.parse(call[1].body)))).toBe(true);
});

it('rejects a cross-customer connection response instead of displaying or confirming it', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response({ ...pending, customerId: 'jordan' })).mockResolvedValueOnce(response({ customerId: 'maya' })).mockResolvedValueOnce(response({ ...workspace, customerId: 'jordan' })); vi.stubGlobal('fetch', fetchMock);
  await expect(getPortalTelegramConnection('maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(confirmPortalTelegramLink('link-1', { customerId: 'maya', expectedContactRevision: 4, idempotencyKey: 'confirm-stable' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('does not recover the link or automatically reissue on a one-time credential replay', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(session).mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'CONFLICT', message: 'Link already issued.', details: { reason: 'CREDENTIAL_ALREADY_ISSUED', pendingLink: pending.pendingLink } } }), { status: 409 })); vi.stubGlobal('fetch', fetchMock);
  await expect(issuePortalTelegramLink({ customerId: 'maya', purpose: 'transactional', expectedContactRevision: 4, idempotencyKey: 'issue-stable' })).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'CREDENTIAL_ALREADY_ISSUED' } });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(telegramConnectionStage(pending, undefined, now)).toBe('link_lost');
});

it('retains keys for explicit retries and replaces one only for an explicit new issuance', () => {
  const keys = new Map<string, string>();
  const first = telegramConnectionActionKey(keys, 'issue-maya-v4');
  expect(telegramConnectionActionKey(keys, 'issue-maya-v4')).toBe(first);
  expect(telegramConnectionActionKey(keys, 'issue-maya-v4', true)).not.toBe(first);
  expect(telegramConnectionActionKey(keys, 'confirm-maya-v4')).not.toBe(first);
});

it('does not infer verification or activation from opening a link, and expired links cannot finish', () => {
  expect(telegramConnectionStage(pending, 'link-1', now)).toBe('waiting');
  expect(telegramConnectionStage(pending, 'another-link', now)).toBe('link_lost');
  const verified: TelegramConnectionWorkspace = { ...pending, pendingLink: { ...pending.pendingLink!, state: 'telegram_verified' } };
  expect(telegramConnectionStage(verified, undefined, now)).toBe('verified');
  expect(telegramConnectionStage(verified, 'link-1', Date.parse('2026-10-28T20:11:00Z'))).toBe('expired');
  expect(telegramConnectionStage(workspace, 'link-1', now)).toBe('none');
  expect(pending.contact?.revision).toBe(4);
});

it('rejects non-Telegram deep links before putting them in the interface', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response({ customerId: 'maya' })).mockResolvedValueOnce(response({ customerId: 'maya', id: 'link-1', deepLink: 'javascript:alert(1)' })); vi.stubGlobal('fetch', fetchMock);
  await expect(issuePortalTelegramLink({ customerId: 'maya', purpose: 'transactional', expectedContactRevision: 4, idempotencyKey: 'issue-stable' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('renders customer controls without issuing a link, activating a contact, or calling a provider', () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  const html = renderToStaticMarkup(createElement(TelegramConnectionPanel, { customerId: 'maya' }));
  expect(html).toContain('YOUR TELEGRAM CONNECTION');
  expect(html).toContain('Your message preferences below still apply.');
  expect(html).not.toContain('href="https://t.me');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('polls only a live pending link while visible and stops automatic reads after authorization failure', () => {
  expect(shouldPollTelegramConnection(null, now, true, false)).toBe(false);
  expect(shouldPollTelegramConnection(workspace, now, true, false)).toBe(false);
  expect(shouldPollTelegramConnection(pending, now, true, false)).toBe(true);
  expect(shouldPollTelegramConnection(pending, now, false, false)).toBe(false);
  expect(shouldPollTelegramConnection(pending, now, true, true)).toBe(false);
  expect(shouldPollTelegramConnection(pending, Date.parse(pending.pendingLink!.expiresAt), true, false)).toBe(false);
  expect(shouldPollTelegramConnection(pending, Date.parse(pending.pendingLink!.expiresAt) + 1, true, false)).toBe(false);
});
