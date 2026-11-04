import { getCaseWork, parseCaseWorkPage } from '../../../../../../server/case-work';
import { handle } from '../../../../../../server/http';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  const { id } = await context.params;
  return getCaseWork(principal, id, parseCaseWorkPage(request));
}, { role: 'staff' });
