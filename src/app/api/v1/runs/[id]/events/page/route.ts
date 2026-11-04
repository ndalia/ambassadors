import { AppError, handle } from '../../../../../../../server/http';
import { getRunEventPage, parseRunEventPage } from '../../../../../../../server/repositories/run-history';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, async principal => {
    const page = await getRunEventPage(principal, id, parseRunEventPage(request, id));
    if (!page) throw new AppError('NOT_FOUND', 'Run not found.');
    return page;
  });
}
