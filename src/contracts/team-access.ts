export type TeamAccessMember = {
  actorId: string;
  role: 'operator' | 'manager';
  enabled: boolean;
  version: number;
  createdAt: string;
  disabledAt: string | null;
};

export type TeamAccessRoster = {
  asOf: string;
  items: TeamAccessMember[];
  scope: 'single_workspace';
  mode: 'hosted';
};

export type DisableTeamAccessInput = {
  actorId: string;
  expectedVersion: number;
  idempotencyKey: string;
};

export type DisableTeamAccessReceipt = {
  id: string;
  actorId: string;
  enabled: false;
  version: number;
  disabledAt: string;
  disabledBy: string;
  replayed: boolean;
};
