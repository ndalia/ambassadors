import { describe, expect, it, vi } from 'vitest';
import { telegramRequestPayload, validateTelegramPhoto } from '../../src/server/notifications/telegram-photo';
import { createTelegramApi, TelegramApiError } from '../../src/server/notifications/local-outreach-telegram';

const config = { token: '123456789:' + 'A'.repeat(40), chatId: '987654321', recipientMasked: '…4321', botDigest: 'a'.repeat(64), callbackKey: Buffer.alloc(32) };
describe('original local product photos in Telegram', () => {
  it('uploads allowlisted PNG bytes and preserves signed callback markup', async () => {
    const keyboard = [[{ text: 'Choose this', callback_data: 'signed-handle' }]];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ ok: true, result: { message_id: 11, chat: { id: 987654321 } } }));
    const api = createTelegramApi(fetchImpl);
    await expect(api.sendPhoto(config, '/ui/dew-edit/dew-lip-drop.png', 'Cushion Lip Veil', keyboard)).resolves.toEqual({ messageId: '11' });
    const init = fetchImpl.mock.calls[0]![1]!;
    const body = init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(init.headers).toBeUndefined();
    expect(body.get('chat_id')).toBe('987654321');
    expect(body.get('caption')).toBe('Cushion Lip Veil');
    expect(JSON.parse(String(body.get('reply_markup')))).toEqual({ inline_keyboard: keyboard });
    const photo = body.get('photo') as File;
    expect(photo.name).toBe('dew-lip-drop.png'); expect(photo.type).toBe('image/png');
    expect([...new Uint8Array(await photo.arrayBuffer()).slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
  it('retains JSON photo requests for existing HTTPS imagery', async () => {
    const payload = { chat_id: '123', photo: 'https://images.example/photo.png', caption: 'An existing product', reply_markup: { inline_keyboard: [] } };
    expect(await telegramRequestPayload(payload)).toEqual({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  });
  it('rejects arbitrary paths, traversal, query variants, credentials and insecure URLs', async () => {
    for (const photo of ['/etc/passwd', '/ui/dew-edit/../secret.png', '/ui/dew-edit/dew-lip-drop.png?x=1', '//evil.example/image.png', 'file:///etc/passwd', 'http://images.example/a.png', 'https://user:password@images.example/a.png']) {
      expect(() => validateTelegramPhoto(photo)).toThrow();
      await expect(telegramRequestPayload({ photo })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
  });
  it('preserves definitive rejection and uncertain provider response classification', async () => {
    const rejected = createTelegramApi(vi.fn(async () => Response.json({ ok: false, error_code: 400 }, { status: 400 })));
    await expect(rejected.sendPhoto(config, '/ui/dew-edit/dew-cleanser.png', 'Cleanser', [])).rejects.toMatchObject({ definitive: true, code: 400 });
    const unknown = createTelegramApi(vi.fn(async () => { throw new Error('timeout'); }));
    await expect(unknown.sendPhoto(config, '/ui/dew-edit/dew-cleanser.png', 'Cleanser', [])).rejects.toBeInstanceOf(TelegramApiError);
  });
});
