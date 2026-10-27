import { describe, expect, it } from 'vitest';
import { validateTaskAction, buildTaskSurface, validateTaskSurface, type SurfaceTask } from '../../src/server/protocols/a2ui/task-surface';

const task: SurfaceTask = { id: 'decefd59-cc45-4e27-9175-d0f43339b9f3', version: 2, state: 'running' };
function action(overrides: Record<string, unknown> = {}) {
  const surface = buildTaskSurface(task);
  return { idempotencyKey: 'a2ui-task-action-001', message: { version: 'v0.9.1', action: {
    name: 'resume_task', surfaceId: surface.messages[0].createSurface.surfaceId,
    sourceComponentId: 'resume-task', timestamp: '2026-10-26T18:30:00Z',
    context: { taskId: task.id, expectedVersion: task.version }, ...overrides,
  } } };
}

describe('bounded A2UI task surface', () => {
  it('creates the surface before components using the basic catalog subset', () => {
    const surface = buildTaskSurface(task);
    expect(surface.messages.map(message => Object.keys(message))).toEqual([
      ['version', 'createSurface'], ['version', 'updateComponents'],
    ]);
    expect(surface.messages[0].createSurface.sendDataModel).toBe(false);
    expect(validateTaskSurface(surface.messages)).toEqual(surface.messages);
    expect(validateTaskAction(action(), task).message.action.name).toBe('resume_task');
  });

  it.each(['WebView', 'Script', 'Image'])('rejects the unapproved %s component', name => {
    const surface = buildTaskSurface(task);
    const messages = structuredClone(surface.messages) as unknown as Array<Record<string, any>>;
    messages[1].updateComponents.components.push({ id: 'injected', component: name, url: 'https://example.com' });
    expect(() => validateTaskSurface(messages)).toThrow('Unsupported A2UI');
  });

  it('rejects arbitrary actions, functions, identity, prices and extra data', () => {
    expect(() => validateTaskAction(action({ name: 'create_simulated_order' }), task)).toThrow('Unsupported A2UI');
    expect(() => validateTaskAction(action({ context: { taskId: task.id, expectedVersion: 2, priceCents: 1 } }), task)).toThrow('Unsupported A2UI');
    expect(() => validateTaskAction(action({ agentId: 'jordan' }), task)).toThrow('Unsupported A2UI');
    const messages = structuredClone(buildTaskSurface(task).messages) as unknown as Array<Record<string, any>>;
    const button = messages[1].updateComponents.components.find((item: any) => item.component === 'Button');
    button.action = { functionCall: { call: 'openUrl', args: { url: 'https://example.com' } } };
    expect(() => validateTaskSurface(messages)).toThrow('Unsupported A2UI');
  });

  it('rejects forged surface versions, cross-task actions and forged source components', () => {
    expect(() => validateTaskAction(action({ surfaceId: `task-${task.id}-v3` }), task)).toThrow('versioned task surface');
    expect(() => validateTaskAction(action({ context: { taskId: 'd827d7ce-3fdf-47df-9c09-8c5e49513f93', expectedVersion: 2 } }), task)).toThrow('another task');
    expect(() => validateTaskAction(action({ sourceComponentId: 'title' }), task)).toThrow('not offered');
  });

  it('allows a valid historical handle to reach canonical idempotency and version checks', () => {
    expect(validateTaskAction(action(), { ...task, version: 3, state: 'input_required' })
      .message.action.context.expectedVersion).toBe(2);
  });

  it('never offers a purchase action, and offers no action on canceled tasks', () => {
    const ready = buildTaskSurface({ ...task, state: 'input_required' });
    expect(JSON.stringify(ready)).not.toContain('resume_task');
    expect(JSON.stringify(ready)).not.toContain('create_simulated_order');
    expect(JSON.stringify(buildTaskSurface({ ...task, state: 'canceled' }))).not.toContain('Button');
    expect(() => validateTaskAction(action(), { ...task, state: 'input_required' })).toThrow('not offered');
  });

  it('rejects duplicate ids, missing references and cross-surface updates', () => {
    const messages = structuredClone(buildTaskSurface(task).messages);
    messages[1].updateComponents.surfaceId = 'another-surface';
    expect(() => validateTaskSurface(messages)).toThrow('created surface');
    messages[1].updateComponents.surfaceId = messages[0].createSurface.surfaceId;
    messages[1].updateComponents.components.push(messages[1].updateComponents.components[0]);
    expect(() => validateTaskSurface(messages)).toThrow('references');
  });
});
