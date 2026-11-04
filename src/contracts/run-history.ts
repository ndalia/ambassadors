import type { AgentEvent, AgentRun, ID } from './index';
import type { Page } from './pagination';

/** Additive run-history reads; the frozen AgentRun DTO remains unchanged. */
export type RunSummary = {
  id: ID;
  customerId: ID;
  state: AgentRun['state'];
  task: string;
  receiptId?: ID;
};

export type RunEventPage = Page<AgentEvent>;
