import { getRun } from '../../../../../server/repositories/reads';
import { AppError, handle } from '../../../../../server/http';
import { isDbConfigured } from '../../../../../server/db';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, async (principal) => {
    const run = await getRun(id);
    if (!run) throw new AppError('NOT_FOUND', 'Run not found.');
    if (isDbConfigured() && principal.role === 'customer' && principal.customerId !== run.customerId) {
      throw new AppError('UNAUTHORIZED', 'Customers can only view their own run history.');
    }
    return run;
  });
}
