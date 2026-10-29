import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/contracts';
import { learningStage } from '../../src/lib/client/learning-stage';

const event = (type: AgentEvent['type']): AgentEvent => ({ id: type, runId: 'r', type, actor: 'operator', timestamp: '2026-10-28T00:00:00Z', summary: type });

describe('learning stage', () => {
  it('advances only as far as persisted state shows', () => {
    expect(learningStage({ status: 'proposed', enabled: false }, { events: [event('tool_failed'), event('human_resolved'), event('playbook_proposed')] }, 0)).toBe(2);
    expect(learningStage({ status: 'approved', enabled: true }, undefined, 0)).toBe(3);
    expect(learningStage({ status: 'approved', enabled: true }, undefined, 2)).toBe(4);
  });

  it('never claims automatic reuse without an enabled approval and a recorded reuse', () => {
    expect(learningStage({ status: 'approved', enabled: false }, undefined, 5)).toBe(3);
    expect(learningStage({ status: 'proposed', enabled: false }, undefined, 5)).toBe(2);
    expect(learningStage({ status: 'rejected', enabled: false }, { events: [event('playbook_proposed')] }, 3)).toBe(-1);
  });
});
