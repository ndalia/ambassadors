import type { LocalTelegramReceipt } from '../../contracts';

export function telegramDeliveryCopy(status: LocalTelegramReceipt['status']): { label: string; detail: string } {
  switch (status) {
    case 'sending': return { label: 'Submitting to Telegram', detail: 'Waiting for Telegram to accept the message.' };
    case 'accepted': return { label: 'Accepted by Telegram', detail: 'Telegram accepted the message. Delivery and read receipts are not available.' };
    case 'failed': return { label: 'Telegram send failed', detail: 'Telegram did not accept this message.' };
    case 'unknown': return { label: 'Send status unknown', detail: 'Check the status before starting another send.' };
  }
}
