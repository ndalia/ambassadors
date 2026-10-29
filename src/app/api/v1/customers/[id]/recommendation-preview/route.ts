import { recommendationPreviewRequest } from '../../../../../../server/agents/recommendation-preview';

type Context = { params: Promise<{ id: string }> };
export const GET = (request: Request, context: Context) =>
  recommendationPreviewRequest(request, context.params.then(params => params.id));
