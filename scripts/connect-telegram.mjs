import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const envPath = new URL('../.env.local', import.meta.url);
function privateChats(updates) {
  return [...new Set(updates.flatMap(update => {
    const message = update.message;
    return message?.chat?.type === 'private' && message.text?.split(' ')[0] === '/start'
      && message.from?.id === message.chat.id ? [String(message.chat.id)] : [];
  }))];
}

if (process.argv.includes('--self-test')) {
  assert.deepEqual(privateChats([{ message: { text: '/start', chat: { type: 'private', id: 12 }, from: { id: 12 } } }]), ['12']);
  assert.deepEqual(privateChats([{ message: { text: '/start', chat: { type: 'group', id: 12 }, from: { id: 12 } } }]), []);
  assert.deepEqual(privateChats([{ message: { text: '/start', chat: { type: 'private', id: 12 }, from: { id: 13 } } }]), []);
  console.log('Telegram setup checks passed.');
} else {
  try {
    process.loadEnvFile(envPath);
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('Save TELEGRAM_BOT_TOKEN in .env.local first.');
    async function api(method, input = {}) {
      let response;
      try {
        response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
          signal: AbortSignal.timeout(10_000),
        });
      } catch { throw new Error('Telegram could not be reached. No credentials were displayed.'); }
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(`Telegram ${method} check failed (HTTP ${response.status}).`);
      return result.result;
    }
    const bot = await api('getMe');
    if (process.env.TELEGRAM_CHAT_ID) {
      console.log(JSON.stringify({ status: 'already_connected', botUsername: bot.username }));
    } else {
      const updates = await api('getUpdates', { limit: 100, timeout: 0, allowed_updates: ['message'] });
      const chats = privateChats(updates);
      if (chats.length !== 1) throw new Error(chats.length ? 'Multiple private chats found. Set TELEGRAM_CHAT_ID explicitly.' : 'Open your bot in Telegram and press Start, then run this command again.');
      const source = readFileSync(envPath, 'utf8');
      const line = `TELEGRAM_CHAT_ID=${chats[0]}`;
      writeFileSync(envPath, /^TELEGRAM_CHAT_ID=.*$/m.test(source) ? source.replace(/^TELEGRAM_CHAT_ID=.*$/m, line) : source + '\n' + line + '\n', { mode: 0o600 });
      console.log(JSON.stringify({ status: 'chat_connected', botUsername: bot.username }));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
