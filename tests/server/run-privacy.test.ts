import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getRun: vi.fn(),
  isDbConfigured: vi.fn(),
}));

vi.mock('../../src/server/repositories/reads', () => ({ getRun: mocks.getRun }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: mocks.isDbConfigured }));

import { GET as getRun } from '../../src/app/api/v1/runs/[id]/route';
import { issueSession } from '../../src/server/auth';
import type { AgentRun } from '../../src/contracts';

const privateEvidence = {
  decision: 'approve',
  notes: 'PRIVATE_REVIEW_CANARY_NOT_FOR_CUSTOMERS',
  reviewerId: 'manager_demo',
  positiveEvaluation: { allowed: true },
  negativeEvaluations: { abovePriceLimitDenied: true },
};

const fixture: AgentRun = {
  id: 'run-maya',
  customerId: 'maya',
  state: 'completed',
  task: 'Fulfill the customer order.',
  receiptId: 'receipt-maya',
  events: [
    {
      id: 'event-approved',
      runId: 'run-maya',
      type: 'playbook_approved',
      actor: 'manager',
      timestamp: '2026-10-26T12:00:00.000Z',
      summary: 'The manager approved the evaluated narrow store fulfillment playbook.',
      metadata: {
        playbookId: 'playbook-maya',
        toolName: 'playbook_approve',
        reviewEvidence: privateEvidence,
      },
    },
    {
      id: 'event-private-only',
      runId: 'run-maya',
      type: 'tool_called',
      actor: 'manager',
      timestamp: '2026-10-26T12:01:00.000Z',
      summary: 'Manager review details.',
      metadata: { reviewEvidence: privateEvidence },
    },
  ],
};

const original = {
  localDemo: process.env.AMBASSADORS_LOCAL_DEMO,
  sessionSecret: process.env.AMBASSADORS_SESSION_SECRET,
};

function requestAs(persona: 'maya' | 'jordan' | 'operator_demo' | 'manager_demo') {
  const cookie = issueSession(persona).cookie.split(';', 1)[0];
  return getRun(new Request('http://localhost:3000/api/v1/runs/run-maya', { headers: { cookie } }), {
    params: Promise.resolve({ id: 'run-maya' }),
  });
}

describe('run review evidence privacy', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.AMBASSADORS_LOCAL_DEMO = 'true';
    process.env.AMBASSADORS_SESSION_SECRET = 'test-only-session-secret-at-least-32-characters';
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.getRun.mockResolvedValue(fixture);
  });

  afterEach(() => {
    if (original.localDemo === undefined) delete process.env.AMBASSADORS_LOCAL_DEMO;
    else process.env.AMBASSADORS_LOCAL_DEMO = original.localDemo;
    if (original.sessionSecret === undefined) delete process.env.AMBASSADORS_SESSION_SECRET;
    else process.env.AMBASSADORS_SESSION_SECRET = original.sessionSecret;
  });

  it('hides review evidence from the customer while preserving staff audit data and other run fields', async () => {
    const customerResponse = await requestAs('maya');
    const customerResult = await customerResponse.json();
    expect(customerResponse.status).toBe(200);
    expect(customerResult.data).toMatchObject({
      id: 'run-maya',
      customerId: 'maya',
      receiptId: 'receipt-maya',
      events: [
        {
          id: 'event-approved',
          type: 'playbook_approved',
          summary: 'The manager approved the evaluated narrow store fulfillment playbook.',
          metadata: { playbookId: 'playbook-maya', toolName: 'playbook_approve' },
        },
        { id: 'event-private-only', type: 'tool_called', summary: 'Manager review details.' },
      ],
    });
    expect(JSON.stringify(customerResult)).not.toContain('PRIVATE_REVIEW_CANARY_NOT_FOR_CUSTOMERS');
    expect(customerResult.data.events[1]).not.toHaveProperty('metadata');

    for (const persona of ['operator_demo', 'manager_demo'] as const) {
      const staffResponse = await requestAs(persona);
      const staffResult = await staffResponse.json();
      expect(staffResponse.status).toBe(200);
      expect(staffResult.data.events[0].metadata.reviewEvidence).toEqual(privateEvidence);
      expect(staffResult.data.events[1].metadata.reviewEvidence).toEqual(privateEvidence);
    }

    expect(fixture.events[0].metadata?.reviewEvidence).toEqual(privateEvidence);
    expect(fixture.events[1].metadata?.reviewEvidence).toEqual(privateEvidence);
  });

  it('continues denying a customer access to another customer’s run', async () => {
    const response = await requestAs('jordan');
    const result = await response.json();
    expect(response.status).toBe(403);
    expect(result.error.code).toBe('UNAUTHORIZED');
  });

  it('keeps not-found run behavior unchanged', async () => {
    mocks.getRun.mockResolvedValueOnce(null);
    const response = await requestAs('maya');
    const result = await response.json();
    expect(response.status).toBe(404);
    expect(result.error.code).toBe('NOT_FOUND');
  });
});
