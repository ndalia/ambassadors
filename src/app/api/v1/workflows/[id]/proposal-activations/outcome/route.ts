import { AppError, handle } from '../../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../../server/notifications/local-outreach-http';
import { getWorkflowProposalActivationOutcome, proposalActivationWorkflowId, workflowProposalActivationOutcomeQuery } from '../../../../../../../server/workflow-proposal-activations';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  if (query.size !== 2 || query.getAll('expectedRevision').length !== 1 || query.getAll('idempotencyKey').length !== 1) throw new AppError('INVALID_INPUT', 'Activation outcome requires one revision and one idempotency key.');
  const id = proposalActivationWorkflowId.parse((await context.params).id);
  const input = workflowProposalActivationOutcomeQuery.parse({ expectedRevision: query.get('expectedRevision'), idempotencyKey: query.get('idempotencyKey') });
  return getWorkflowProposalActivationOutcome(principal, id, input);
}, { role: 'staff' });
