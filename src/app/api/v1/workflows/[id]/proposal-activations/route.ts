import { AppError, body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { activateWorkflowProposal, proposalActivationWorkflowId, workflowProposalActivationInput } from '../../../../../../server/workflow-proposal-activations';

export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT', 'Workflow proposal activation accepts no query parameters.');
  const id = proposalActivationWorkflowId.parse((await context.params).id);
  return activateWorkflowProposal(principal, id, await body(request, workflowProposalActivationInput));
}, { role: 'manager', mutation: true });
