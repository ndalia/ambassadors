import type { ID } from './index';

export type CaseWorkSeverity = 'low' | 'normal' | 'high' | 'urgent';
export type CaseWorkAction = 'claim' | 'handoff' | 'note' | 'triage';
export type CaseWorkStaffRole = 'operator' | 'manager';

export type CaseWorkStaff = { actorId: ID; role: CaseWorkStaffRole };

export type CaseWorkAuditEntry = {
  id: ID;
  caseId: ID;
  revision: number;
  action: CaseWorkAction;
  actorId: ID;
  targetActorId: ID | null;
  severity: CaseWorkSeverity | null;
  dueAt: string | null;
  note: string | null;
  createdAt: string;
};

export type CaseWorkWorkspace = {
  asOf: string;
  caseId: ID;
  state: 'pending' | 'in_progress' | 'resolved';
  revision: number;
  severity: CaseWorkSeverity;
  dueAt: string | null;
  assignee: CaseWorkStaff | null;
  staff: CaseWorkStaff[];
  audit: CaseWorkAuditEntry[];
  auditCount: number;
  nextCursor: string | null;
};

export type CaseWorkMutationReceipt = {
  id: ID;
  action: CaseWorkAction;
  caseId: ID;
  actorId: ID;
  version: number;
  idempotencyKey: string;
  createdAt: string;
};

export type CaseWorkMutation = {
  receipt: CaseWorkMutationReceipt;
  workspace: CaseWorkWorkspace;
};

export type CaseWorkClaimInput = {
  expectedActorId: ID;
  expectedVersion: number;
  idempotencyKey: string;
};

export type CaseWorkHandoffInput = {
  targetActorId: ID | null;
  expectedActorId: ID;
  expectedVersion: number;
  idempotencyKey: string;
};

export type CaseWorkNoteInput = {
  note: string;
  expectedActorId: ID;
  expectedVersion: number;
  idempotencyKey: string;
};

export type CaseWorkTriageInput = {
  severity: CaseWorkSeverity;
  dueAt: string | null;
  expectedActorId: ID;
  expectedVersion: number;
  idempotencyKey: string;
};
