import { createTaskNotificationHandler } from '../../../../../../../../server/notifications/customer-task';

export const runtime = 'nodejs';
// No provider binding is installed implicitly. This route fails closed until the
// integrator supplies the reviewed official server adapter and explicit opt-in.
export const POST = createTaskNotificationHandler();
