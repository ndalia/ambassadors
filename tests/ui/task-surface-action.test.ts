import { expect, it } from 'vitest';
import { buildTaskSurface } from '../../src/server/protocols/a2ui/task-surface';
import { taskSurfaceAction, taskSurfaceComponents } from '../../src/lib/client/task-surface-action';

const task = { id: 'decefd59-cc45-4e27-9175-d0f43339b9f3', version: 1, state: 'running' as const };

it('uses the existing canonical producer and preserves its exact button action binding', () => {
  const surface = buildTaskSurface(task);
  const action = taskSurfaceAction(surface, 'resume-task', 'a2ui-click-001', '2026-10-28T20:00:00.000Z');
  expect(action).toEqual({ idempotencyKey: 'a2ui-click-001', message: { version: 'v0.9.1', action: {
    name: 'resume_task', surfaceId: surface.messages[0].createSurface.surfaceId,
    sourceComponentId: 'resume-task', timestamp: '2026-10-28T20:00:00.000Z', context: { taskId: task.id, expectedVersion: task.version },
  } } });
  expect(taskSurfaceComponents(surface).map((item) => item.component)).toEqual(['Text', 'Text', 'Button', 'Button']);
});

it('rejects mismatched context and does not offer a purchase action', () => {
  const surface = buildTaskSurface(task);
  expect(() => taskSurfaceAction(surface, 'create_simulated_order', 'a2ui-click-001', '2026-10-28T20:00:00.000Z')).toThrow('unavailable');
  surface.expectedVersion++;
  expect(() => taskSurfaceAction(surface, 'resume-task', 'a2ui-click-001', '2026-10-28T20:00:00.000Z')).toThrow('Invalid task surface action');
});
