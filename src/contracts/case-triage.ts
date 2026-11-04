import type { HumanCase } from './index';
import type { CaseWorkSeverity, CaseWorkStaff } from './case-work';
import type { PageQuery } from './pagination';

export type CaseTriageQuery = PageQuery & {
  q?: string;
  status?: 'pending' | 'in_progress' | 'resolved' | 'open';
  customerId?: string;
  ownerId?: 'unassigned' | 'operator_demo' | 'manager_demo';
  severity?: CaseWorkSeverity;
  due?: 'overdue' | 'scheduled' | 'none';
};

export type CaseTriageItem = {
  case: HumanCase;
  revision: number;
  severity: CaseWorkSeverity;
  dueAt: string | null;
  assignee: CaseWorkStaff | null;
};
