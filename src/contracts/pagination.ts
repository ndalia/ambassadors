/** Additive read contract; existing list endpoints retain their original shapes. */
export type Page<T> = {
  items: T[];
  total: number;
  nextCursor: string | null;
  limit: number;
};

export type PageQuery = { limit?: number; cursor?: string };
export type CustomerPageQuery = PageQuery & { q?: string };
export type CasePageQuery = PageQuery & { q?: string; status?: 'pending' | 'in_progress' | 'resolved' | 'open'; customerId?: string; id?: string };
export type PlaybookPageQuery = PageQuery & { status?: 'proposed' | 'approved' | 'rejected'; sourceCaseId?: string };
