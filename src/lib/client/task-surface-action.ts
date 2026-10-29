import type { CustomerTaskSurface } from '../api-client';

type Component = CustomerTaskSurface['messages'][1]['updateComponents']['components'][number];
export type TaskSurfaceButton = Extract<Component, { component: 'Button' }>;
export type CustomerTaskActionInput = {
  idempotencyKey: string;
  message: { version: 'v0.9.1'; action: {
    name: 'resume_task' | 'cancel_task'; surfaceId: string; sourceComponentId: string;
    timestamp: string; context: { taskId: string; expectedVersion: number };
  } };
};

export function taskSurfaceComponents(surface: CustomerTaskSurface): Component[] {
  const [created, updated] = surface.messages;
  if (created.version !== 'v0.9.1' || updated.version !== 'v0.9.1'
    || created.createSurface.catalogId !== 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json'
    || created.createSurface.surfaceId !== updated.updateComponents.surfaceId) throw new Error('Unsupported task surface.');
  const components = updated.updateComponents.components;
  const byId = new Map(components.map((item) => [item.id, item]));
  const root = byId.get('root');
  if (components.length > 20 || byId.size !== components.length || root?.component !== 'Column'
    || components.some((item) => !['Text', 'Column', 'Button'].includes(item.component))
    || components.filter((item) => item.component === 'Column').length !== 1
    || root.children.some((id) => id === 'root' || !byId.has(id))) throw new Error('Unsupported task surface components.');
  for (const item of components) if (item.component === 'Button') {
    const event = item.action.event;
    if (!['resume_task', 'cancel_task'].includes(event.name) || byId.get(item.child)?.component !== 'Text'
      || event.context.taskId !== surface.taskId || event.context.expectedVersion !== surface.expectedVersion) throw new Error('Invalid task surface action.');
  }
  return root.children.map((id) => byId.get(id)!);
}

export function taskSurfaceAction(surface: CustomerTaskSurface, buttonId: string, idempotencyKey: string, timestamp: string): CustomerTaskActionInput {
  const button = taskSurfaceComponents(surface).find((item) => item.id === buttonId);
  if (button?.component !== 'Button') throw new Error('This task action is unavailable.');
  return { idempotencyKey, message: { version: 'v0.9.1', action: {
    ...button.action.event, surfaceId: surface.messages[0].createSurface.surfaceId,
    sourceComponentId: button.id, timestamp,
  } } };
}
