const origin = process.env.AMBASSADORS_APP_ORIGIN;
const token = process.env.AMBASSADORS_TELEGRAM_WORKER_TOKEN;
const url = origin ? new URL('/api/internal/telegram/poll', origin) : null;
if (!url || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.protocol !== 'http:'
  || !token || !process.env.TELEGRAM_BOT_TOKEN || process.env.AMBASSADORS_AUTH_MODE !== 'local'
  || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true') {
  throw new Error('The Telegram polling worker requires the configured local demo environment.');
}
let stopped = false;
process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });
while (!stopped) {
  try {
    const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const payload = await response.json();
      const counts = payload?.data?.messageOutcomes;
      const safe = {};
      for (const reason of ['unthreaded','private_sender_required','bot_reply_required','disabled','invalid_text','source_not_found','contact_not_current','ambiguous_source','intake_ignored']) {
        const count = counts?.[reason];
        if (Number.isSafeInteger(count) && count > 0 && count <= 100) safe[reason] = count;
      }
      if (Object.keys(safe).length) console.info('Telegram reply intake:', JSON.stringify(safe));
    }
  } catch {
    // The durable provider cursor and task idempotency receipts govern the next poll.
  }
  if (!stopped) await new Promise(resolve => setTimeout(resolve, 2000));
}
