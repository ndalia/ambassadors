import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assertOperationalStaffRequest } from '../../src/server/runtime';
const origin = 'http://127.0.0.1:3000';
beforeEach(() => {
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'false');
});
afterEach(() => vi.unstubAllEnvs());
it.each([{ mode: undefined }, { mode: ' local ' }, { mode: 'LOCAL' }])('preserves the explicit local transport requirement for $mode', ({ mode }) => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', mode);
  expect(() => assertOperationalStaffRequest(new Request(`${origin}/api/v1/cases`))).toThrow();
});
it('accepts the exact local mode at the configured loopback origin', () => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  expect(() => assertOperationalStaffRequest(new Request(`${origin}/api/v1/cases`))).not.toThrow();
});
