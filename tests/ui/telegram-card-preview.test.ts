// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelegramDeliveryPanel } from '../../src/components/TelegramDeliveryPanel';
import { telegramCardRows, verifyTelegramPreview } from '../../src/lib/client/telegram-preview';
import type { CustomerAgentTaskView } from '../../src/lib/api-client';
import type { LocalTelegramPreview, LocalTelegramReceipt, ShoppingActionName, TelegramProductCard } from '../../src/contracts';
const names: ShoppingActionName[] = ['explain_product', 'choose_product', 'feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear', 'show_updated_picks', 'more_options'];
const labels = ['Why this', 'Choose this', 'More like this', 'Not for me', 'Clear', 'Show updated picks', 'More options'];
const card: TelegramProductCard = { productId: 'olive-jacket', productName: 'Olive Trail Jacket', priceCents: 9800, rationale: 'Olive matches your saved preferences.', imageUrl: 'https://images.example.test/jacket.jpg', imageAlt: 'Olive trail jacket', feedbackRevision: 3, feedbackValue: 'more_like_this', buttons: names.map((actionName, index) => ({ actionName, label: labels[index], sourceComponentId: 'control-' + index })), keyboardRows: [names.slice(0, 2), names.slice(2, 4), names.slice(4, 6), names.slice(6)] };
const task = (customerId = 'maya', id = 'task-maya'): CustomerAgentTaskView => ({ id, customerId, agentId: 'agent', kind: 'prepare_recommendations', state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready', brainRevision: 1 }, createdAt: '', updatedAt: '' });
const preview = (customerId = 'maya', id = 'task-maya'): LocalTelegramPreview => ({ taskId: id, customerId, expectedVersion: 2, message: 'Your personal edit for ' + customerId, buttons: [], a2uiMessages: [] as never, productCards: [card] });
const pauseButton: TelegramProductCard['buttons'][number] = { actionName: 'pause_recommendations', label: 'Pause recommendations', sourceComponentId: 'pause-recommendations-0' };
const pauseCard: TelegramProductCard = { ...card, buttons: [...card.buttons.slice(0, 6), pauseButton], keyboardRows: [...card.keyboardRows!.slice(0, 3), ['pause_recommendations']] };
const freshButton: TelegramProductCard['buttons'][number] = { actionName: 'request_fresh_recommendations', label: 'Get fresh recommendations', sourceComponentId: 'fresh-recommendations-0' };
const freshCard: TelegramProductCard = { ...pauseCard, buttons: [...card.buttons.slice(0, 5), freshButton, pauseButton], keyboardRows: [...card.keyboardRows!.slice(0, 2), ['feedback_clear', 'request_fresh_recommendations'], ['pause_recommendations']] };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(); const onBusyChange = vi.fn(); let root: Root; let container: HTMLDivElement;
async function render(customerId = 'maya', sessionScope = 'operator_demo') { await act(async () => root.render(createElement(TelegramDeliveryPanel, { task: task(customerId, 'task-' + customerId), customerScope: customerId, customerName: customerId, sessionScope, disabled: false, onBusyChange }))); }
async function click(text: string) { await act(async () => { const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === text); if (!button) throw new Error('Missing ' + text); button.click(); }); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); fetchMock.mockReset(); onBusyChange.mockReset(); sessionStorage.clear(); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('renders the canonical photo, rationale and exact keyboard rows as a read-only preview', async () => {
  fetchMock.mockResolvedValue(ok(preview())); await render(); const cards = container.querySelector('[aria-label="Telegram product card preview"]')!;
  expect(cards.textContent).toContain('Olive Trail Jacket'); expect(cards.textContent).toContain('$98.00'); expect(cards.textContent).toContain(card.rationale); expect(cards.querySelector('img')?.getAttribute('src')).toBe(card.imageUrl);
  expect(cards.querySelectorAll('button')).toHaveLength(0); expect(Array.from(cards.querySelectorAll('span')).map((item) => item.textContent)).toContain('Show updated picks'); expect(container.textContent).toContain('Choose this records interest');
  expect(telegramCardRows(card).map((row) => row.map((button) => button.label))).toEqual([labels.slice(0, 2), labels.slice(2, 4), labels.slice(4, 6), labels.slice(6)]); expect(fetchMock).toHaveBeenCalledTimes(1);
});
it('keeps old card compatibility and rejects mismatched scope, duplicate controls and invalid row layouts', () => {
  expect(telegramCardRows({ ...card, feedbackRevision: undefined, keyboardRows: undefined, buttons: card.buttons.slice(0, 2) })).toHaveLength(2);
  expect(() => telegramCardRows({ ...card, keyboardRows: [names] })).toThrow('layout'); expect(() => telegramCardRows({ ...card, buttons: [card.buttons[0], card.buttons[0]] })).toThrow('controls'); expect(() => telegramCardRows({ ...card, feedbackRevision: undefined })).toThrow('revision');
  expect(() => verifyTelegramPreview({ ...preview(), taskId: 'different-task' }, task())).toThrow('task changed');
});
it('renders one first-card promotion pause as a read-only control within the existing row limits', async () => {
  const current = { ...preview(), productCards: [pauseCard, { ...card, productId: 'linen-shirt' }, { ...card, productId: 'trail-bag' }] };
  expect(verifyTelegramPreview(current, task())).toBe(current);
  expect(telegramCardRows(pauseCard).map((row) => row.map((button) => button.label))).toEqual([labels.slice(0, 2), labels.slice(2, 4), labels.slice(4, 6), ['Pause recommendations']]);
  fetchMock.mockResolvedValue(ok(current)); await render();
  const cards = container.querySelector('[aria-label="Telegram product card preview"]')!;
  expect(cards.textContent?.match(/Pause recommendations/g)).toHaveLength(1); expect(cards.querySelectorAll('button')).toHaveLength(0); expect(fetchMock).toHaveBeenCalledTimes(1);
});
it('rejects misplaced, duplicate, forged-source and overflowing promotion-pause controls', () => {
  expect(() => verifyTelegramPreview({ ...preview(), productCards: [card, { ...pauseCard, productId: 'linen-shirt' }] }, task())).toThrow('preview');
  expect(() => verifyTelegramPreview({ ...preview(), productCards: [pauseCard, { ...pauseCard, productId: 'linen-shirt' }] }, task())).toThrow('preview');
  expect(() => telegramCardRows({ ...pauseCard, buttons: [...pauseCard.buttons.slice(0, 6), { ...pauseButton, sourceComponentId: 'pause-recommendations-1' }] })).toThrow('controls');
  expect(() => telegramCardRows({ ...pauseCard, buttons: [...pauseCard.buttons, pauseButton] })).toThrow('controls');
  expect(() => telegramCardRows({ ...pauseCard, buttons: [...card.buttons, pauseButton] })).toThrow('controls');
  expect(() => telegramCardRows({ ...pauseCard, buttons: [...pauseCard.buttons.slice(0, 5), card.buttons[6], pauseButton], keyboardRows: [names.slice(0, 2), names.slice(2, 4), ['feedback_clear', 'more_options'], ['pause_recommendations']] })).toThrow('layout');
  expect(() => telegramCardRows({ ...pauseCard, keyboardRows: [['explain_product'], ['choose_product'], ['feedback_more_like_this', 'feedback_not_for_me'], ['feedback_clear', 'show_updated_picks'], ['pause_recommendations']] })).toThrow('layout');
});
it('renders the first-card fresh request in the old refresh slot without adding an interactive preview action', async () => {
  const current = { ...preview(), productCards: [freshCard, { ...card, productId: 'linen-shirt' }, { ...card, productId: 'trail-bag' }] };
  expect(verifyTelegramPreview(current, task())).toBe(current);
  expect(telegramCardRows(freshCard).map(row => row.map(button => button.label))).toEqual([labels.slice(0, 2), labels.slice(2, 4), ['Clear', 'Get fresh recommendations'], ['Pause recommendations']]);
  expect(freshCard.buttons).toHaveLength(7); fetchMock.mockResolvedValue(ok(current)); await render();
  const cards = container.querySelector('[aria-label="Telegram product card preview"]')!;
  expect(cards.textContent?.match(/Get fresh recommendations/g)).toHaveLength(1); expect(cards.querySelectorAll('button')).toHaveLength(0);
  expect(cards.textContent?.match(/Show updated picks/g)).toHaveLength(2); expect(fetchMock).toHaveBeenCalledTimes(1);
});
it('rejects a new request control in another card, forged sources, duplicate slots and changed row placement', () => {
  expect(() => verifyTelegramPreview({ ...preview(), productCards: [card, { ...freshCard, productId: 'linen-shirt' }] }, task())).toThrow('preview');
  expect(() => verifyTelegramPreview({ ...preview(), productCards: [freshCard, { ...freshCard, productId: 'linen-shirt' }] }, task())).toThrow('preview');
  expect(() => telegramCardRows({ ...freshCard, buttons: [...card.buttons.slice(0, 5), { ...freshButton, sourceComponentId: 'fresh-recommendations-1' }, pauseButton] })).toThrow('controls');
  expect(() => telegramCardRows({ ...freshCard, buttons: [...card.buttons.slice(0, 6), freshButton], keyboardRows: [...card.keyboardRows!.slice(0, 3), ['request_fresh_recommendations']] })).toThrow('controls');
  expect(() => telegramCardRows({ ...freshCard, buttons: [...freshCard.buttons, freshButton] })).toThrow('controls');
  expect(() => telegramCardRows({ ...freshCard, keyboardRows: [names.slice(0, 2), ['feedback_more_like_this', 'request_fresh_recommendations'], ['feedback_clear', 'feedback_not_for_me'], ['pause_recommendations']] })).toThrow('layout');
  expect(() => telegramCardRows({ ...freshCard, feedbackRevision: undefined })).toThrow('revision');
});
it('never paints a late customer or persona preview into the new scope', async () => {
  let finish!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok(preview('jordan', 'task-jordan')));
  await render(); await render('jordan'); await act(async () => finish(ok(preview()))); expect(container.textContent).toContain('personal edit for jordan'); expect(container.textContent).not.toContain('personal edit for maya');
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; })).mockImplementation(() => ok({ ...preview('jordan', 'task-jordan'), message: 'Manager snapshot' }));
  await render('jordan', 'manager_demo'); await render('jordan', 'operator_demo'); await act(async () => finish(ok({ ...preview('jordan', 'task-jordan'), message: 'Old manager snapshot' }))); expect(container.textContent).toContain('Manager snapshot'); expect(container.textContent).not.toContain('Old manager snapshot');
});
it('settles an unmounted send lifetime without painting its receipt or changing the new scope local action', async () => {
  let sendFinish!: (value: Response) => void; let connectionFinish!: (value: Response) => void;
  const connection = { configured: true, enabled: true, recipientMasked: 'connected', missing: [], provider: 'telegram' };
  fetchMock.mockImplementation((path: string) => path.endsWith('/preview') ? ok(preview(path.includes('/jordan/') ? 'jordan' : 'maya', path.includes('/jordan/') ? 'task-jordan' : 'task-maya')) : path.endsWith('/status') ? ok(connection) : new Promise<Response>((resolve) => { sendFinish = resolve; }));
  await render(); await click('Check connection'); await click('Send to Telegram for maya'); await render('jordan');
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { connectionFinish = resolve; })); await click('Check connection'); const before = onBusyChange.mock.calls.length;
  const receipt: LocalTelegramReceipt = { id: 'maya-receipt', customerId: 'maya', taskId: 'task-maya', taskVersion: 2, status: 'accepted', recipientMasked: 'private', provider: 'telegram', createdAt: '', updatedAt: '' };
  await act(async () => sendFinish(ok(receipt))); expect(container.textContent).not.toContain('maya-receipt'); expect(onBusyChange.mock.calls).toHaveLength(before + 1); expect(onBusyChange.mock.lastCall).toEqual([false]); expect(container.textContent).toContain('Checking…');
  await act(async () => connectionFinish(ok(connection))); expect(onBusyChange.mock.lastCall).toEqual([false]);
});
it('keeps sending unavailable if the returned preview identifies another task', async () => { fetchMock.mockResolvedValue(ok({ ...preview(), taskId: 'wrong' })); await render(); expect(container.querySelector('[role="alert"]')?.textContent).toContain('This task changed'); expect(container.querySelectorAll('article')).toHaveLength(0); });
