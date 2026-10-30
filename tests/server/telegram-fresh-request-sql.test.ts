import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('scripts/local-telegram-feedback.sql', 'utf8');
const definition = (name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('end $$;', start) + 'end $$;'.length);
};

describe('fresh Telegram SQL authority boundaries', () => {
  it('keeps source-derived request identity and server-only execution', () => {
    for (const name of ['ambassadors_local_telegram_feedback_fresh_resolve', 'ambassadors_local_telegram_feedback_fresh_request', 'ambassadors_local_telegram_feedback_refresh_release']) {
      expect(definition(name)).toContain('security invoker set search_path=pg_catalog,public');
    }
    const inputs = definition('ambassadors_local_telegram_feedback_fresh_request').split('returns jsonb')[0];
    expect(inputs).not.toMatch(/p_(customer|actor|preference|product|brain|feedback|price)\b/);
    expect(sql).toContain("revoke all on all functions in schema ambassadors_local_telegram_feedback from public,anon,authenticated");
    expect(sql).toContain("proname like 'ambassadors_local_telegram_feedback_%'");
    expect(sql).toContain("grant select,insert on ambassadors_local_telegram_feedback.callbacks,ambassadors_local_telegram_feedback.consumed_handles,ambassadors_local_telegram_feedback.dispositions to service_role");
  });

  it('never locks an older request from customer-locked admission', () => {
    const request = definition('ambassadors_local_telegram_feedback_fresh_request');
    const gate = request.slice(request.indexOf('if exists(select 1 from ambassadors_local_telegram_feedback.refreshes pending'), request.indexOf("v_result:=jsonb_build_object('outcome','request_in_progress'"));
    expect(gate).toContain("pending.origin='fresh_request'");
    expect(gate).toContain('ambassadors_local_telegram_feedback.dispositions');
    expect(gate).not.toMatch(/for\s+(no\s+key\s+)?update|for\s+(key\s+)?share/i);
    expect(definition('ambassadors_local_telegram_feedback_refresh_release')).toMatch(/from ambassadors_local_telegram_feedback.refreshes[^;]+for no key update;[\s\S]+public.customers[^;]+for update;/);
    const release = definition('ambassadors_local_telegram_feedback_refresh_release');
    expect(release.indexOf("return v_result;end if;")).toBeLessThan(release.indexOf("current_setting('transaction_isolation')"));
    expect(release.indexOf("current_setting('transaction_isolation')")).toBeLessThan(release.indexOf('for no key update'));
  });
});
