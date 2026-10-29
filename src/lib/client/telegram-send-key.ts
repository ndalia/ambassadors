import { createIdempotencyKey } from '../api-client';

export function getTelegramSendKey(storage: Pick<Storage, 'getItem' | 'setItem'>, task: { id: string; version: number; customerId: string }): string {
  const storageKey = 'ambassadors.telegramSend.' + task.customerId + '.' + task.id + '.v' + task.version;
  const saved = storage.getItem(storageKey);
  if (saved) return saved;
  const key = createIdempotencyKey('telegram');
  storage.setItem(storageKey, key);
  return key;
}
