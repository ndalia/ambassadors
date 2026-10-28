import { describe, expect, it } from 'vitest';
import { completionRate, failureShare, formatCode } from '../../src/lib/client/dashboard-format';

describe('dashboard formatting', () => {
  it('derives completion rate and bar widths from reported counts', () => {
    expect(completionRate({ totalRequests: 28, completedOutcomes: 21 })).toBe(75);
    expect(failureShare(3, [{ count: 6 }, { count: 3 }])).toBe(50);
    expect(failureShare(6, [{ count: 6 }, { count: 3 }])).toBe(100);
    expect(formatCode('STORE_FULFILLMENT_RULE_MISSING')).toBe('Store fulfillment rule missing');
  });

  it('does not invent a rate or bar when there is nothing to measure', () => {
    expect(completionRate({ totalRequests: 0, completedOutcomes: 0 })).toBeNull();
    expect(completionRate({ totalRequests: Number.NaN, completedOutcomes: 4 })).toBeNull();
    expect(completionRate({ totalRequests: 2, completedOutcomes: 5 })).toBe(100);
    expect(failureShare(0, [{ count: 0 }])).toBe(0);
    expect(failureShare(2, [])).toBe(0);
    expect(formatCode('')).toBe('');
  });
});
