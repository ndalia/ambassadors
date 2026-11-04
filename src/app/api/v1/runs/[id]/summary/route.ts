import { AppError, handle } from '../../../../../../server/http';
import { getRunSummary, parseRunSummaryRequest } from '../../../../../../server/repositories/run-history';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, async principal => {
    parseRunSummaryRequest(request);
    const summary = await getRunSummary(principal, id);
    if (!summary) throw new AppError('NOT_FOUND', 'Run not found.');
    return summary;
  });
}
