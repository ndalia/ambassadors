import { expect, it } from 'vitest';
import { getTelegramSendKey } from '../../src/lib/client/telegram-send-key';

it('keeps the same send key after a failed request and issues a different key for a changed task or version', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const task = { id: 'task-maya', version: 2, customerId: 'maya' };
  const initial = getTelegramSendKey(storage, task);
  expect(getTelegramSendKey(storage, task)).toBe(initial);
  expect(getTelegramSendKey(storage, { ...task, id: 'another-task' })).not.toBe(initial);
  expect(getTelegramSendKey(storage, { ...task, version: 3 })).not.toBe(initial);
  expect(getTelegramSendKey(storage, { ...task, customerId: 'jordan' })).not.toBe(initial);
});
