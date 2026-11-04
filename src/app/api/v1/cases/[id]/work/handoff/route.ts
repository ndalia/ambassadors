import { handoffCaseWork } from '../../../../../../../server/case-work';
import { body, handle } from '../../../../../../../server/http';
import { caseWorkJson } from '../input';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(request, async principal => handoffCaseWork(principal, (await context.params).id, await body(request, caseWorkJson)), { role: 'staff', mutation: true });
}
