import type { AgentEvent, HumanCase } from '../../contracts';

export type EventTone = 'failure' | 'human' | 'success' | 'neutral';

/** Visual tone for a run event in the operator trace. */
export function eventTone(type: AgentEvent['type']): EventTone {
  switch (type) {
    case 'tool_failed':
    case 'failed':
      return 'failure';
    case 'human_case_created':
    case 'human_resolved':
      return 'human';
    case 'completed':
    case 'playbook_approved':
      return 'success';
    default:
      return 'neutral';
  }
}

export type CaseFilter = 'open' | 'resolved' | 'all';

/** Filters cases for the inbox tabs, keeping open cases before resolved ones and the API order otherwise. */
export function filterCases(cases: HumanCase[], filter: CaseFilter): HumanCase[] {
  const matches = cases.filter((item) => filter === 'all' || (filter === 'resolved' ? item.state === 'resolved' : item.state !== 'resolved'));
  return matches
    .map((item, index) => ({ item, index }))
    .sort((left, right) => Number(left.item.state === 'resolved') - Number(right.item.state === 'resolved') || left.index - right.index)
    .map(({ item }) => item);
}
