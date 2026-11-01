import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../errors';

const localPhotos = new Set(['dew-lip-drop', 'dew-cleanser', 'dew-essence', 'dew-moisturizer', 'dew-lip-clear',
  'dew-lip-rose', 'dew-travel-cleanser', 'dew-travel-moisturizer'].map(id => `/ui/dew-edit/${id}.png`));

export function validateTelegramPhoto(photo: string): void {
  if (localPhotos.has(photo)) return;
  let url: URL;
  try { url = new URL(photo); } catch { throw new AppError('INVALID_INPUT', 'The Telegram product image is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new AppError('INVALID_INPUT', 'The Telegram product image must use HTTPS or an approved product asset.');
  }
}

/** Telegram cannot fetch loopback assets; upload only the original allowlisted files. */
export async function telegramRequestPayload(payload: Record<string, unknown>): Promise<Pick<RequestInit, 'body' | 'headers'>> {
  if (typeof payload.photo !== 'string') return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
  validateTelegramPhoto(payload.photo);
  if (!localPhotos.has(payload.photo)) return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
  const file = await open(join(process.cwd(), 'public', payload.photo), constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > 10 * 1024 * 1024) throw new AppError('INVALID_INPUT', 'The Telegram product image size is invalid.');
    bytes = new Uint8Array(await file.readFile());
  } finally { await file.close(); }
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) {
    if (key !== 'photo') form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  form.set('photo', new Blob([bytes], { type: 'image/png' }), payload.photo.split('/').at(-1)!);
  return { body: form };
}
