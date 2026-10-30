import { z } from 'zod';
import { AppError, body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { decideWorkflowProposal, workflowProposalDecisionInput } from '../../../../../../server/workflows';

export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT', 'Workflow proposal decisions accept no query parameters.');
  const id = z.enum(['purchase_confirmation', 'personalized_followup']).parse((await context.params).id);
  return decideWorkflowProposal(principal, id, await body(request, workflowProposalDecisionInput));
}, { role: 'manager', mutation: true });
