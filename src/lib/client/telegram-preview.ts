import type { LocalTelegramPreview, ShoppingActionName, TelegramProductCard } from '../../contracts';

const actions = new Set<ShoppingActionName>(['explain_product', 'choose_product', 'more_options', 'feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear', 'show_updated_picks', 'pause_recommendations', 'request_fresh_recommendations']);
export function telegramCardRows(card: TelegramProductCard): TelegramProductCard['buttons'][] {
  if (!Array.isArray(card.buttons) || card.buttons.length > 7 || new Set(card.buttons.map((button) => button.actionName)).size !== card.buttons.length || new Set(card.buttons.map((button) => button.sourceComponentId)).size !== card.buttons.length || card.buttons.some((button) => !actions.has(button.actionName) || !button.label || !button.sourceComponentId)) throw new Error('The product card controls could not be verified.');
  const pause = card.buttons.find((button) => button.actionName === 'pause_recommendations');
  const fresh = card.buttons.find((button) => button.actionName === 'request_fresh_recommendations');
  if (pause && pause.sourceComponentId !== 'pause-recommendations-0') throw new Error('The product card controls could not be verified.');
  if (fresh && (fresh.sourceComponentId !== 'fresh-recommendations-0' || card.buttons.some((button) => button.actionName === 'show_updated_picks'))) throw new Error('The product card controls could not be verified.');
  if (pause && card.buttons.some((button) => button.actionName === 'more_options')) throw new Error('The product card layout could not be verified.');
  if (card.feedbackValue !== undefined && card.feedbackValue !== null && card.feedbackValue !== 'more_like_this' && card.feedbackValue !== 'not_for_me') throw new Error('The saved card feedback could not be verified.');
  const hasFeedback = card.buttons.some((button) => button.actionName.startsWith('feedback_') || button.actionName === 'show_updated_picks');
  if (hasFeedback && (!Number.isSafeInteger(card.feedbackRevision) || card.feedbackRevision! < 0)) throw new Error('The product card feedback revision could not be verified.');
  const rows = card.keyboardRows ?? card.buttons.map((button) => [button.actionName]);
  if (fresh && (rows[2]?.length !== 2 || rows[2][0] !== 'feedback_clear' || rows[2][1] !== 'request_fresh_recommendations')) throw new Error('The product card layout could not be verified.');
  const flat = rows.flat();
  if (rows.length > 4 || rows.some((row) => !row.length || row.length > 2) || flat.length !== card.buttons.length || new Set(flat).size !== flat.length || flat.some((action) => !card.buttons.some((button) => button.actionName === action))) throw new Error('The product card layout could not be verified.');
  return rows.map((row) => row.map((action) => card.buttons.find((button) => button.actionName === action)!));
}
export function verifyTelegramPreview(preview: LocalTelegramPreview, task: { id: string; customerId: string; version: number }): LocalTelegramPreview {
  if (preview.taskId !== task.id || preview.customerId !== task.customerId || preview.expectedVersion !== task.version) throw new Error('This task changed. Refresh its state to load the current message and controls.');
  if (preview.productCards) {
    if (preview.productCards.length > 3 || new Set(preview.productCards.map((card) => card.productId)).size !== preview.productCards.length) throw new Error('The product card preview could not be verified.');
    preview.productCards.forEach((card, index) => {
      telegramCardRows(card);
      if (index > 0 && card.buttons.some((button) => button.actionName === 'pause_recommendations' || button.actionName === 'request_fresh_recommendations')) throw new Error('The product card preview could not be verified.');
    });
  }
  return preview;
}
export function safeTelegramImage(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}
