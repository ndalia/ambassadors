import { z } from 'zod';

/** Server-only handoff candidate for Viraj. No public route or frozen wire DTO. */
export const localMemoryProjectionSchema = z.object({
  taskId: z.string().min(1).max(200), version: z.number().int().nonnegative().safe(),
  status: z.enum(['working', 'canceled', 'failed', 'review_required']),
  result: z.object({
    proposals: z.array(z.object({ productId: z.string().min(1).max(200), priceCents: z.number().int().positive().max(99_999_999),
      rationale: z.string().min(1).max(512) }).strict()).max(3),
    requiresCustomerApproval: z.literal(true), simulated: z.literal(true),
  }).strict().optional(),
  actions: z.array(z.object({ name: z.literal('review_recommendations'), taskId: z.string().min(1).max(200) }).strict()).max(1),
  simulated: z.literal(true),
}).strict().superRefine((value, ctx) => {
  if ((value.status === 'review_required') !== Boolean(value.result)
    || value.actions.some(action => action.taskId !== value.taskId)
    || value.actions.length !== (value.result?.proposals.length ? 1 : 0)
    || new Set(value.result?.proposals.map(item => item.productId)).size !== (value.result?.proposals.length ?? 0)) {
    ctx.addIssue({ code: 'custom', message: 'The review projection is inconsistent.' });
  }
});

export type LocalMemoryProjection = z.infer<typeof localMemoryProjectionSchema>;
