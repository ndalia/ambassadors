import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  getDb: mocks.getDb,
  isDbConfigured: () => true,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));

import { catalogSearch } from '../../src/server/tools/commerce';
import { searchCatalogPage } from '../../src/server/repositories/reads';

const product = {
  id: 'sku-1',
  name: 'Literal% Product',
  category: 'Basics',
  color: 'black',
  tags: ['tag_1'],
  priceCents: 1200,
  isSale: false,
  imageHint: 'black Basics',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getDb.mockReturnValue({});
  mocks.rpc.mockImplementation(async (name: string) => name === 'ambassadors_catalog_search_page'
    ? { products: [product], total: 1, offset: 0, hasMore: false, simulated: true }
    : 'event-id');
});

describe('bounded catalog search adapter', () => {
  it('passes the tenant-scoped page request to the internal RPC and verifies the result', async () => {
    await expect(searchCatalogPage('Literal%_', 10, 0)).resolves.toMatchObject({ products: [product], total: 1, offset: 0, hasMore: false, simulated: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_catalog_search_page', {
      p_org: 'northline', p_query: 'literal%_', p_limit: 10, p_offset: 0,
    });
  });

  it('normalizes JavaScript whitespace and verifies nontrivial page metadata', async () => {
    const pageProducts = Array.from({ length: 10 }, (_, index) => ({ ...product, id: `sku-${index + 1}` }));
    mocks.rpc.mockResolvedValueOnce({ products: pageProducts, total: 100, offset: 10, hasMore: true, simulated: true });
    await expect(searchCatalogPage('\tLiteral%_\n', 10, 10)).resolves.toMatchObject({ total: 100, offset: 10, hasMore: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_catalog_search_page', {
      p_org: 'northline', p_query: 'literal%_', p_limit: 10, p_offset: 10,
    });
  });

  it.each([
    ['limit 0', 'query', 0, 0],
    ['limit 31', 'query', 31, 0],
    ['offset 10001', 'query', 1, 10001],
    ['query too long', 'x'.repeat(121), 1, 0],
  ])('rejects %s before making a database call', async (_label, query, limit, offset) => {
    await expect(searchCatalogPage(query, limit, offset)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('retains the exact MCP result shape and emits the existing governed read event', async () => {
    await expect(catalogSearch('  Literal%_  ', 10, 0)).resolves.toEqual({ products: [product], total: 1, offset: 0, hasMore: false, simulated: true });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
      'ambassadors_catalog_search_page',
      'ambassadors_emit_event',
    ]);
    expect(mocks.rpc.mock.calls[1]?.[1]).toMatchObject({ p_tool_name: 'catalog_search', p_org: 'northline' });
  });

  it('fails closed when the RPC returns an unbounded or malformed page', async () => {
    mocks.rpc.mockImplementationOnce(async () => ({ products: [product, product], total: 2, offset: 0, hasMore: false, simulated: true }));
    await expect(searchCatalogPage('query', 1, 0)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    mocks.rpc.mockImplementationOnce(async () => ({ products: [product], total: 100, offset: 10, hasMore: false, simulated: true }));
    await expect(searchCatalogPage('query', 10, 10)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
