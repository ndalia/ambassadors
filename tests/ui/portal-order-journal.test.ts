// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetPortalOrderRequest, PORTAL_ORDER_JOURNAL_KEY, readPortalOrderJournal, recordPortalOrderRequest } from '../../src/lib/client/portal-order-journal';
const entry = { customerId: 'maya', productId: 'cardigan', orderKey: 'order-key-1' };
let restoreStorage = () => {};
beforeEach(() => { restoreStorage = () => {}; sessionStorage.clear(); });
afterEach(() => { restoreStorage(); vi.restoreAllMocks(); sessionStorage.clear(); });
it('retains only exact metadata and removes only the matching tuple', () => {
  recordPortalOrderRequest(entry); recordPortalOrderRequest({ ...entry, customerId: 'jordan', orderKey: 'order-key-2' });
  expect(readPortalOrderJournal()).toHaveLength(2);
  forgetPortalOrderRequest({ ...entry, orderKey: 'wrong-key' }); expect(readPortalOrderJournal()).toHaveLength(2);
  forgetPortalOrderRequest(entry); expect(readPortalOrderJournal()).toEqual([{ ...entry, customerId: 'jordan', orderKey: 'order-key-2' }]);
});
it('synchronously blocks another key for the same customer/product and leaves unrelated entries intact', () => {
  recordPortalOrderRequest(entry); expect(() => recordPortalOrderRequest({ ...entry, orderKey: 'other-key' })).toThrow('Check the saved outcome');
  expect(recordPortalOrderRequest(entry)).toEqual([entry]); expect(readPortalOrderJournal()).toEqual([entry]);
});
it.each(['broken JSON', '{}', '[null]', '[{"customerId":"maya","productId":"cardigan","orderKey":"order-key","authorizationToken":"secret"}]', JSON.stringify([{ ...entry, customerId: 'x'.repeat(121) }]), JSON.stringify([{ ...entry, orderKey: 'x'.repeat(161) }]), JSON.stringify([{ ...entry, orderKey: 'short' }]), JSON.stringify([entry, entry])])('fails closed without overwriting corrupt or unsupported metadata: %s', (raw) => {
  sessionStorage.setItem(PORTAL_ORDER_JOURNAL_KEY, raw); expect(() => recordPortalOrderRequest(entry)).toThrow('Checkout is paused'); expect(sessionStorage.getItem(PORTAL_ORDER_JOURNAL_KEY)).toBe(raw);
});
it('fails closed at capacity and permits submission after a matching confirmed entry is removed', () => {
  const entries = Array.from({ length: 20 }, (_, i) => ({ ...entry, productId: 'item-' + i, orderKey: 'order-key-' + i })); sessionStorage.setItem(PORTAL_ORDER_JOURNAL_KEY, JSON.stringify(entries));
  expect(() => recordPortalOrderRequest({ ...entry, orderKey: 'new-order-key' })).toThrow('20 saved'); expect(readPortalOrderJournal()).toHaveLength(20);
  forgetPortalOrderRequest(entries[0]); expect(recordPortalOrderRequest({ ...entry, orderKey: 'new-order-key' })).toHaveLength(20);
});
it('does not erase an earlier request when storage writes are unavailable', () => {
  recordPortalOrderRequest(entry); const original = window.sessionStorage; const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!; Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: original.getItem.bind(original), setItem: () => { throw new Error('Quota unavailable'); } } }); restoreStorage = () => Object.defineProperty(window, 'sessionStorage', descriptor);
  expect(() => forgetPortalOrderRequest(entry)).toThrow('Checkout is paused'); restoreStorage(); expect(readPortalOrderJournal()).toEqual([entry]);
});
