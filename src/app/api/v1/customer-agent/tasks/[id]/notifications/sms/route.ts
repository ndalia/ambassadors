import { createConfiguredTaskNotificationHandler, smsRouteError } from '../../../../../../../../server/notifications/runtime';

export const runtime = 'nodejs';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try { return await createConfiguredTaskNotificationHandler()(request, context); }
  catch (error) { return smsRouteError(error); }
}
