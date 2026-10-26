import { z } from 'zod';
export const id = z.string().min(1).max(120);
export const idempotencyKey = z.string().min(8).max(160);
export const consentInput = z.object({ customerId: id, productId: id, maxPriceCents: z.number().int().positive().max(1_000_000), idempotencyKey });
export const orderInput = z.object({ customerId: id, productId: id, qty: z.number().int().positive().max(100), authorizationToken: z.string().min(32).max(512), idempotencyKey });
export const resolveInput = z.object({ operatorId: id, resolution: z.string().trim().min(10).max(2000), storeId: z.literal('SF-STORE'), evidence: z.string().trim().min(10).max(2000), idempotencyKey });
export const approveInput = z.object({ approverId: id, decision: z.enum(['approve', 'reject']), notes: z.string().trim().min(10).max(2000), idempotencyKey });
