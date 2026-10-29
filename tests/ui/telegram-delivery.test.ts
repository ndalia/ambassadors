import { expect, it } from 'vitest';
import { telegramDeliveryCopy } from '../../src/lib/client/telegram-delivery';

it('reports Telegram acceptance without claiming delivery or a read receipt', () => {
  expect(telegramDeliveryCopy('accepted').label).toBe('Accepted by Telegram');
  expect(telegramDeliveryCopy('accepted').detail).toBe('Telegram accepted the message. Delivery and read receipts are not available.');
});

it('keeps failed and ambiguous sends out of an accepted state', () => {
  expect(telegramDeliveryCopy('failed').label).toBe('Telegram send failed');
  expect(telegramDeliveryCopy('unknown').label).toBe('Send status unknown');
});
