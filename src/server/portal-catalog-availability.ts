import { z } from 'zod';
import type { PortalCatalogAvailability } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID } from './db';
import { AppError } from './errors';
import { getCatalogWithStock } from './repositories/reads';
import { id } from './validation';

const quantity = z.number().int().nonnegative().max(2_147_483_647);
const inventory = z.array(z.object({ product: z.object({ id }), onlineQty: quantity, storeQty: quantity }));

export async function getPortalCatalogAvailability(principal: Principal): Promise<PortalCatalogAvailability> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Current product availability requires the configured database.');
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) {
    throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  }
  const parsed = inventory.safeParse(await getCatalogWithStock());
  if (!parsed.success || new Set(parsed.data.map(row => row.product.id)).size !== parsed.data.length) {
    throw new AppError('INTERNAL_ERROR', 'Current product availability could not be verified.');
  }
  return { customerId: principal.customerId, checkedAt: new Date().toISOString(),
    products: parsed.data.map(row => ({ productId: row.product.id, onlineAvailable: row.onlineQty > 0, storeAvailable: row.storeQty > 0 })) };
}
