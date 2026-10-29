'use client';

import { useRef } from 'react';
import type { CustomerTaskSurface } from '@/lib/api-client';
import { createIdempotencyKey } from '@/lib/api-client';
import { taskSurfaceAction, taskSurfaceComponents, type CustomerTaskActionInput } from '@/lib/client/task-surface-action';

type Props = { surface: CustomerTaskSurface; disabled: boolean; onAction: (input: CustomerTaskActionInput) => Promise<void> };

export function A2UITaskSurface({ surface, disabled, onAction }: Props) {
  const keys = useRef(new Map<string, string>());
  let components;
  try { components = taskSurfaceComponents(surface); }
  catch { return <div className="error-banner" role="alert">The server returned an unsupported task card. Refresh the task before continuing.</div>; }
  const byId = new Map(surface.messages[1].updateComponents.components.map((item) => [item.id, item]));

  async function activate(id: string) {
    const scope = surface.taskId + '-v' + surface.expectedVersion + '-' + id;
    let key = keys.current.get(scope);
    if (!key) { key = createIdempotencyKey('a2ui'); keys.current.set(scope, key); }
    await onAction(taskSurfaceAction(surface, id, key, new Date().toISOString()));
  }

  return <section className="a2ui-task-card" aria-label="Interactive task card">
    <div className="eyebrow">A2UI TASK CARD · v0.9.1</div>
    {components.map((component) => {
      if (component.component === 'Text') return component.id === 'title'
        ? <h3 key={component.id}>{component.text}</h3> : <p key={component.id}>{component.text}</p>;
      if (component.component === 'Button') {
        const label = byId.get(component.child);
        return <button key={component.id} className={'button ' + (component.action.event.name === 'resume_task' ? 'button-primary' : 'button-secondary')}
          type="button" disabled={disabled} onClick={() => void activate(component.id)}>{label?.component === 'Text' ? label.text : 'Unavailable action'}</button>;
      }
      return null;
    })}
  </section>;
}
