import type { AgentRun, Playbook } from '../../contracts';

export const learningStages = ['AI attempt failed', 'Human resolved', 'Rule proposed', 'Manager approved', 'Automatic reuse'] as const;

/**
 * Index (0–4) of the furthest learning-loop stage backed by persisted data, or -1 when nothing is known.
 * Reuse is only claimed when the API reports at least one recorded reuse and the playbook is approved and enabled.
 */
export function learningStage(playbook: Pick<Playbook, 'status' | 'enabled'>, sourceRun: Pick<AgentRun, 'events'> | undefined, reuseCount: number): number {
  if (playbook.status === 'rejected') return -1;
  if (playbook.status === 'approved') return playbook.enabled && reuseCount > 0 ? 4 : 3;
  const events = sourceRun?.events ?? [];
  if (events.some((event) => event.type === 'playbook_proposed') || playbook.status === 'proposed') return 2;
  if (events.some((event) => event.type === 'human_resolved')) return 1;
  if (events.some((event) => event.type === 'tool_failed' || event.type === 'human_case_created')) return 0;
  return -1;
}
