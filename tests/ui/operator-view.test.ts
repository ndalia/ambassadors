import { describe, expect, it } from 'vitest';
import type { HumanCase } from '../../src/contracts';
import { eventTone, filterCases } from '../../src/lib/client/operator-view';

const base = { runId: 'run', customerId: 'maya', failureCode: 'STORE_FULFILLMENT_RULE_MISSING', productId: 'denim-wide-01', summary: 's' };
const cases: HumanCase[] = [
  { ...base, id: 'a', state: 'resolved' },
  { ...base, id: 'b', state: 'pending' },
  { ...base, id: 'c', state: 'in_progress' },
];

describe('operator view helpers', () => {
  it('classifies trace events and lists open cases first', () => {
    expect(eventTone('tool_failed')).toBe('failure');
    expect(eventTone('human_resolved')).toBe('human');
    expect(eventTone('playbook_approved')).toBe('success');
    expect(filterCases(cases, 'open').map((item) => item.id)).toEqual(['b', 'c']);
    expect(filterCases(cases, 'all').map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('never shows an unresolved case under resolved, or treats routine events as outcomes', () => {
    expect(filterCases(cases, 'resolved').map((item) => item.id)).toEqual(['a']);
    expect(filterCases([], 'open')).toEqual([]);
    expect(eventTone('requested')).toBe('neutral');
    expect(eventTone('tool_called')).toBe('neutral');
  });
});
