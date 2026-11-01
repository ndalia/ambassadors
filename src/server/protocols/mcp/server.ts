import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AppError } from '../../errors';
import type { ExternalAgentPrincipal } from '../../policies/external-agent';
import { getCustomer } from '../../repositories/reads';
import { catalogSearch, createSimulatedOrder, inventoryCheck } from '../../tools/commerce';
import { id, idempotencyKey } from '../../validation';

export function createMcpServer(principal: ExternalAgentPrincipal): McpServer {
  const server = new McpServer({ name: 'ambassadors-mcp-server', version: '0.1.0' });
  const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  server.registerResource('customer-profile', 'ambassadors://customer/profile', {
    title: 'Consent-scoped customer profile',
    description: 'Returns allowlisted profile preferences for the authenticated customer delegation.',
    mimeType: 'application/json',
    cacheHint: { ttlMs: 0, cacheScope: 'private' },
  }, async (uri) => {
    if (uri.href !== 'ambassadors://customer/profile') {
      throw new AppError('NOT_FOUND', 'The requested customer profile resource is not available.');
    }
    const customer = await getCustomer(principal.customerId);
    if (!customer?.consented) {
      throw new AppError('UNAUTHORIZED', 'The delegated customer profile is unavailable or has withdrawn consent.');
    }
    const profile = {
      customerId: customer.id,
      preferredStyles: customer.preferredStyles,
      preferredColors: customer.preferredColors,
      size: customer.size,
      budgetCents: customer.budgetCents,
      ...(customer.beauty ? { beauty: customer.beauty } : {}),
    };
    return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(profile) }] };
  });
  const respond = async (action: () => Promise<unknown>) => {
    try {
      const result = { ok: true, data: await action() };
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const typed = error instanceof AppError ? error : new AppError('INTERNAL_ERROR', 'The simulated business tool could not complete.');
      const result = { ok: false, error: { code: typed.code, message: typed.message } };
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result };
    }
  };
  server.registerTool('catalog_search', {
    title: 'Search the simulated catalog',
    description: 'Search the fictional brand catalog by name, category or tags. Returns current server prices; no purchase is made.',
    inputSchema: z.object({ query: z.string().max(120).default(''), limit: z.number().int().min(1).max(30).default(10), offset: z.number().int().min(0).max(10000).default(0) }).strict(),
    annotations: read,
  }, input => respond(() => catalogSearch(input.query, input.limit, input.offset)));
  server.registerTool('inventory_check', {
    title: 'Check simulated inventory',
    description: 'Read current online and reserve-location stock for one product in the configured fictional demo organization.',
    inputSchema: z.object({ productId: id }).strict(), annotations: read,
  }, input => respond(() => inventoryCheck(input.productId)));
  server.registerTool('create_simulated_order', {
    title: 'Create a consented simulated order',
    description: 'Requires an external delegation with purchase scope plus a separate customer-issued scoped consent token. Uses server prices, atomic stock and idempotency. May return a persisted human-required case instead of a completed receipt. Never charges money.',
    inputSchema: z.object({ productId: id, qty: z.number().int().min(1).max(100), authorizationToken: z.string().min(32).max(512), idempotencyKey }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, input => respond(() => createSimulatedOrder({ customerId: principal.customerId, orgId: principal.orgId, actor: 'personal_agent', allowPurchases: principal.allowPurchases, ...(principal.delegationId ? { delegationId: principal.delegationId } : {}) }, input)));
  return server;
}
