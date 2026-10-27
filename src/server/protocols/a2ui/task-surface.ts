import { z } from 'zod';
import { AppError } from '../../errors';
import { idempotencyKey } from '../../validation';

export const A2UI_VERSION = 'v0.9.1' as const;
export const A2UI_CATALOG = 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json';
const componentId = z.string().min(1).max(120);
const taskId = z.uuid();
const version = z.number().int().nonnegative().max(2_147_483_647);
const actionName = z.enum(['resume_task', 'cancel_task']);
const context = z.object({ taskId, expectedVersion: version }).strict();
const event = z.object({ name: actionName, context }).strict();
const component = z.discriminatedUnion('component', [
  z.object({ id: componentId, component: z.literal('Text'), text: z.string().max(2000) }).strict(),
  z.object({ id: componentId, component: z.literal('Column'), children: z.array(componentId).max(20) }).strict(),
  z.object({ id: componentId, component: z.literal('Button'), child: componentId,
    action: z.object({ event }).strict() }).strict(),
]);
const create = z.object({ version: z.literal(A2UI_VERSION), createSurface: z.object({
  surfaceId: componentId, catalogId: z.literal(A2UI_CATALOG), sendDataModel: z.literal(false),
}).strict() }).strict();
const update = z.object({ version: z.literal(A2UI_VERSION), updateComponents: z.object({
  surfaceId: componentId, components: z.array(component).min(1).max(20),
}).strict() }).strict();
const surfaceSchema = z.tuple([create, update]);

export const taskActionInput = z.object({
  idempotencyKey,
  message: z.object({ version: z.literal(A2UI_VERSION), action: z.object({
    name: actionName, surfaceId: componentId, sourceComponentId: componentId,
    timestamp: z.iso.datetime({ offset: true }), context,
  }).strict() }).strict(),
}).strict();

export type SurfaceTask = {
  id: string;
  version: number;
  state: 'queued' | 'running' | 'input_required' | 'canceled';
};
export type TaskSurface = { taskId: string; expectedVersion: number; messages: z.infer<typeof surfaceSchema> };

function surfaceId(task: SurfaceTask): string { return `task-${task.id}-v${task.version}`; }
function buttonId(name: z.infer<typeof actionName>): string { return name === 'resume_task' ? 'resume-task' : 'cancel-task'; }
function allowedActions(task: SurfaceTask): Array<z.infer<typeof actionName>> {
  if (task.state === 'canceled') return [];
  return task.state === 'input_required' ? ['cancel_task'] : ['resume_task', 'cancel_task'];
}

export function validateTaskSurface(value: unknown): TaskSurface['messages'] {
  const parsed = surfaceSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Unsupported A2UI message or component.');
  const [created, updated] = parsed.data;
  if (created.createSurface.surfaceId !== updated.updateComponents.surfaceId) {
    throw new AppError('INVALID_INPUT', 'A2UI components must target their created surface.');
  }
  const components = updated.updateComponents.components;
  const byId = new Map(components.map(item => [item.id, item]));
  const root = byId.get('root');
  if (byId.size !== components.length || root?.component !== 'Column'
    || components.filter(item => item.component === 'Column').length !== 1
    || root.children.some(id => id === 'root' || !byId.has(id))) {
    throw new AppError('INVALID_INPUT', 'A2UI component references are invalid.');
  }
  for (const item of components) {
    if (item.component === 'Button' && byId.get(item.child)?.component !== 'Text') {
      throw new AppError('INVALID_INPUT', 'A2UI buttons require a text child.');
    }
    if (item.component === 'Button') {
      const { name, context } = item.action.event;
      const expected = surfaceId({ id: context.taskId, version: context.expectedVersion, state: 'running' });
      if (created.createSurface.surfaceId !== expected || item.id !== buttonId(name)) {
        throw new AppError('INVALID_INPUT', 'A2UI action bindings do not match their surface.');
      }
    }
  }
  return parsed.data;
}

// Restricted producer for the v0.9.1 envelope/basic catalog; renderer interoperability is verified separately.
export function buildTaskSurface(task: SurfaceTask): TaskSurface {
  taskId.parse(task.id);
  version.parse(task.version);
  const actions = allowedActions(task);
  const components: z.infer<typeof component>[] = [
    { id: 'root', component: 'Column', children: ['title', 'status', ...actions.map(buttonId)] },
    { id: 'title', component: 'Text', text: 'Your recommendation task' },
    { id: 'status', component: 'Text', text: task.state === 'input_required'
      ? 'Recommendations are ready. A purchase still needs your separate approval.'
      : task.state === 'canceled' ? 'This task is canceled.' : 'Continue preparing your personalized recommendations.' },
  ];
  for (const name of actions) {
    const id = buttonId(name);
    components.push({ id: `${id}-label`, component: 'Text', text: name === 'resume_task' ? 'Continue recommendations' : 'Cancel task' });
    components.push({ id, component: 'Button', child: `${id}-label`, action: { event: {
      name, context: { taskId: task.id, expectedVersion: task.version },
    } } });
  }
  const id = surfaceId(task);
  const messages = validateTaskSurface([
    { version: A2UI_VERSION, createSurface: { surfaceId: id, catalogId: A2UI_CATALOG, sendDataModel: false } },
    { version: A2UI_VERSION, updateComponents: { surfaceId: id, components } },
  ]);
  return { taskId: task.id, expectedVersion: task.version, messages };
}

export function validateTaskAction(value: unknown, task: SurfaceTask): z.infer<typeof taskActionInput> {
  const parsed = taskActionInput.safeParse(value);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Unsupported A2UI task action.');
  const action = parsed.data.message.action;
  if (action.context.taskId !== task.id) throw new AppError('UNAUTHORIZED', 'The action targets another task.');
  if (action.surfaceId !== surfaceId({ ...task, version: action.context.expectedVersion })) {
    throw new AppError('CONFLICT', 'The action does not match its versioned task surface.');
  }
  // The canonical mutation checks receipt replay before version/state CAS, so valid old handles can replay safely.
  if ((action.context.expectedVersion === task.version && !allowedActions(task).includes(action.name))
    || action.sourceComponentId !== buttonId(action.name)) {
    throw new AppError('INVALID_INPUT', 'That action is not offered by the current task surface.');
  }
  return parsed.data;
}
