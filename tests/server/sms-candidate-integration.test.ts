import { describe, expect, it } from 'vitest';
import { main } from '../../scripts/verify-sms-candidate.mjs';
const enabled = process.env.AMBASSADORS_SMS_FIXTURES_APPROVED === 'true' && Boolean(process.env.AMBASSADORS_SMS_TEST_DATABASE_URL);
// PREPARED ONLY. Never sets approval flags, creates target, applies schema or seeds data.
describe.skipIf(!enabled)('SMS candidate separately approved local SQL gate', () => {
  it('executes existing-schema regression and exact rollback baseline audit', () => {
    const receipt = main(['--execute', '--approved-local-fixtures'], process.env);
    expect(receipt.status).toBe('PASSED'); expect(receipt.rolledBack).toBe(true); expect(receipt.otherSessions).toBe(0); expect(receipt.assertions).toBeGreaterThanOrEqual(30);
  }, 40_000);
});
