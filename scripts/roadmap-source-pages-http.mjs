import { randomUUID } from 'node:crypto';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function validateOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('The source-pages HTTP proof requires a valid origin.'); }
  check(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && !parsed.username && !parsed.password
    && !parsed.pathname.replace(/\/$/, '') && !parsed.search && !parsed.hash
    && Number.isInteger(parsed.port ? Number(parsed.port) : 80),
  'The source-pages HTTP proof requires a loopback HTTP origin.');
  return parsed.origin;
}

function sourceMetadata(value, label) {
  check(value && typeof value === 'object', `${label} returned no source metadata.`);
  const keys = ['enabled', 'configured', 'endpoint', 'revisionEndpointTemplate'];
  for (const key of keys) check(Object.prototype.hasOwnProperty.call(value, key), `${label} omitted ${key}.`);
  check(typeof value.enabled === 'boolean' && typeof value.configured === 'boolean', `${label} returned invalid source flags.`);
  check(typeof value.endpoint === 'string' && typeof value.revisionEndpointTemplate === 'string', `${label} returned invalid source templates.`);
  return Object.fromEntries(keys.map(key => [key, value[key]]));
}

function assertNoPrivateFields(value, secret, label) {
  const serialized = JSON.stringify(value);
  check(!serialized.includes(secret), `${label} leaked private source metadata.`);
  for (const key of ['fingerprint', 'inventoryId', 'orgId', 'updatedAt', 'token', 'secret', 'privateNote']) {
    check(!new RegExp(`"${key}"\\s*:`).test(serialized), `${label} leaked private ${key}.`);
  }
}

function validateCatalogPage(page, expectedLimit, label) {
  check(page && typeof page === 'object', `${label} returned no page.`);
  check(Number.isInteger(page.total) && page.total >= 0, `${label} returned an invalid total.`);
  check(page.limit === expectedLimit, `${label} did not preserve the requested limit.`);
  check(Array.isArray(page.products) && page.products.length <= expectedLimit, `${label} exceeded its requested bound.`);
  check(page.nextCursor === null || typeof page.nextCursor === 'string', `${label} returned an invalid next cursor.`);
  if (typeof page.nextCursor === 'string') check(page.nextCursor.length <= 4096, `${label} returned an oversized next cursor.`);
  check(new Set(page.products.map(item => item?.product?.id)).size === page.products.length, `${label} repeated a product identity.`);
  for (const item of page.products) {
    check(item && item.product && typeof item.product.id === 'string' && typeof item.product.name === 'string', `${label} returned an invalid product mapping.`);
    check(Number.isInteger(item.revision) && item.revision >= 0, `${label} returned an invalid catalog revision.`);
    check(item.lastSourceAt === null || typeof item.lastSourceAt === 'string', `${label} returned an invalid catalog source timestamp.`);
  }
  return page;
}

function validateStockPage(page, expectedLimit, label) {
  check(page && typeof page === 'object', `${label} returned no page.`);
  check(Number.isInteger(page.total) && page.total >= 0, `${label} returned an invalid total.`);
  check(page.limit === expectedLimit, `${label} did not preserve the requested limit.`);
  check(Array.isArray(page.rows) && page.rows.length <= expectedLimit, `${label} exceeded its requested bound.`);
  check(page.nextCursor === null || typeof page.nextCursor === 'string', `${label} returned an invalid next cursor.`);
  if (typeof page.nextCursor === 'string') check(page.nextCursor.length <= 4096, `${label} returned an oversized next cursor.`);
  const identities = page.rows.map(item => `${item?.productId}:${item?.locationId}`);
  check(new Set(identities).size === identities.length, `${label} repeated a stock identity.`);
  for (const item of page.rows) {
    check(item && typeof item.productId === 'string' && typeof item.productName === 'string', `${label} returned an invalid stock mapping.`);
    check(item.locationId === 'ONLINE' || item.locationId === 'SF-STORE', `${label} returned a non-canonical stock location.`);
    check(Number.isInteger(item.quantity) && item.quantity >= 0 && Number.isInteger(item.revision) && item.revision >= 0, `${label} returned invalid stock state.`);
    check(item.lastSourceAt === null || typeof item.lastSourceAt === 'string', `${label} returned an invalid stock source timestamp.`);
  }
  return page;
}

function sourceSnapshot(sql, target) {
  return sql(`select jsonb_build_object(
    'catalog',md5(coalesce((select string_agg(product_id||':'||revision::text||':'||coalesce(last_source_at::text,'')||':'||fingerprint,'|' order by product_id) from ambassadors_local_catalog.products where org_id='northline'),'')),
    'catalogReceipts',md5(coalesce((select string_agg(id::text||':'||event_id||':'||product_id||':'||status,'|' order by id) from ambassadors_local_catalog.receipts where org_id='northline'),'')),
    'stock',md5(coalesce((select string_agg(inventory_id||':'||product_id||':'||location_id||':'||revision::text||':'||coalesce(last_source_at::text,''),'|' order by inventory_id) from ambassadors_local_stock.inventory where org_id='northline'),'')),
    'stockReceipts',md5(coalesce((select string_agg(id::text||':'||event_id||':'||inventory_id||':'||status,'|' order by id) from ambassadors_local_stock.receipts where org_id='northline'),''))
  );`, target);
}

function commerceSnapshot(sql, target) {
  return sql(`select jsonb_build_object(
    'orders',(select count(*) from public.orders),
    'consents',(select count(*) from public.demo_consents),
    'receipts',(select count(*) from public.action_receipts),
    'inventory',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory),''))
  );`, target);
}

/**
 * Verifies the bounded staff source pages against the caller's newly owned
 * rehearsal database. Only the marked products, inventory mappings and source
 * receipt rows created here are removed by this helper.
 */
export async function verifySourcePagesHttp({
  origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders,
  sql, quoteLiteral, ownedDatabase, postgresPort,
}) {
  check(typeof origin === 'string' && typeof jsonRequest === 'function' && typeof dataOf === 'function'
    && typeof staffHeaders === 'object' && typeof managerHeaders === 'object' && typeof customerHeaders === 'object'
    && typeof sql === 'function' && typeof quoteLiteral === 'function', 'Source-pages HTTP proof inputs are incomplete.');
  const baseOrigin = validateOrigin(origin);
  check(typeof ownedDatabase === 'string' && /^ambassadors_roadmap_http_\d+_\d+_[0-9a-f]{6}$/.test(ownedDatabase), 'The source-pages proof requires the exact newly owned rehearsal database.');
  check(Number.isInteger(postgresPort) && postgresPort >= 1 && postgresPort <= 65535, 'The source-pages proof requires a valid PostgreSQL port.');
  check(sql(`select current_database()=${quoteLiteral(ownedDatabase)} and coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) and inet_server_port()=${postgresPort};`, ownedDatabase) === 't', 'The source-pages proof refused a non-loopback or unexpected database connection.');

  const endpoint = path => `${baseOrigin}/api/v1${path}`;
  const request = (path, headers = staffHeaders) => jsonRequest(endpoint(path), { headers: { ...headers, origin: baseOrigin } });
  const marker = `source-page-${randomUUID().replaceAll('-', '')}`;
  const privateMarker = `${marker}-private-source-metadata`;
  const fixtureProducts = Array.from({ length: 1003 }, (_, index) => {
    const ordinal = String(index).padStart(4, '0');
    const name = index < 2 ? `${marker} tie` : index === 2 ? `${marker}% literal` : index === 3 ? `${marker}_ literal` : `${marker} product ${ordinal}`;
    return { id: `${marker}-p-${ordinal}`, name };
  });
  const fixtureProductIds = fixtureProducts.map(item => item.id);
  const missingCatalogId = fixtureProducts[4].id;
  const unmappedStockProductId = fixtureProducts[5].id;
  const fixtureInventory = fixtureProducts.map((product, index) => ({
    id: `${product.id}-online`, productId: product.id, locationId: 'ONLINE', quantity: index === 0 || index === 2 ? 0 : 3,
  }));
  fixtureInventory.push(
    { id: `${fixtureProducts[0].id}-store`, productId: fixtureProducts[0].id, locationId: 'SF-STORE', quantity: 3 },
    { id: `${fixtureProducts[1].id}-store`, productId: fixtureProducts[1].id, locationId: 'SF-STORE', quantity: 3 },
    { id: `${fixtureProducts[2].id}-store`, productId: fixtureProducts[2].id, locationId: 'SF-STORE', quantity: 0 },
  );
  const fixtureInventoryIds = fixtureInventory.map(item => item.id);
  const catalogIdsSql = fixtureProductIds.map(quoteLiteral).join(',');
  const inventoryIdsSql = fixtureInventoryIds.map(quoteLiteral).join(',');
  const legacyCatalogResult = await request('/catalog-source');
  const legacyCatalog = dataOf(legacyCatalogResult, 'legacy catalog source');
  const legacyStockResult = await request('/stock-source');
  const legacyStock = dataOf(legacyStockResult, 'legacy stock source');
  const catalogMetadata = sourceMetadata(legacyCatalog, 'legacy catalog source');
  const stockMetadata = sourceMetadata(legacyStock, 'legacy stock source');
  check(legacyCatalogResult.response.headers.get('cache-control')?.includes('no-store') === true, 'The legacy catalog source did not expose its no-store boundary.');
  check(legacyStockResult.response.headers.get('cache-control')?.includes('no-store') === true, 'The legacy stock source did not expose its no-store boundary.');
  let productsInserted = false;
  try {
    const productValues = fixtureProducts.map(product => `(${quoteLiteral(product.id)},'northline',${quoteLiteral(product.name)},'Source Fixture','black',array['source-page']::text[],1200,false)`).join(',');
    sql(`insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values ${productValues};`, ownedDatabase);
    productsInserted = true;
    const inventoryValues = fixtureInventory.map(item => `(${quoteLiteral(item.id)},'northline',${quoteLiteral(item.productId)},${quoteLiteral(item.locationId)},${item.quantity})`).join(',');
    sql(`insert into public.inventory(id,org_id,product_id,location_id,qty) values ${inventoryValues};`, ownedDatabase);
    sql(`update ambassadors_local_catalog.products set revision=7,last_source_at='2026-11-03T00:00:00.123Z'::timestamptz(3),fingerprint=${quoteLiteral(privateMarker)} where org_id='northline' and product_id in (${catalogIdsSql}) and product_id<>${quoteLiteral(missingCatalogId)};
      delete from ambassadors_local_catalog.products where org_id='northline' and product_id=${quoteLiteral(missingCatalogId)};
      update ambassadors_local_stock.inventory set revision=7,last_source_at='2026-11-03T00:00:00.456Z'::timestamptz(3) where org_id='northline' and inventory_id in (${inventoryIdsSql}) and inventory_id<>${quoteLiteral(`${unmappedStockProductId}-online`)};
      delete from ambassadors_local_stock.inventory where org_id='northline' and inventory_id=${quoteLiteral(`${unmappedStockProductId}-online`)};`, ownedDatabase);
    const catalogReceiptValues = fixtureProducts.slice(0, 20).map((product, index) => `('northline',${quoteLiteral(`${marker}-catalog-receipt-${String(index).padStart(2, '0')}`)},${quoteLiteral(product.id)},${quoteLiteral(`${privateMarker}-catalog-${index}`)},'applied',null,0,1,array['priceCents']::text[],'2026-11-03T00:00:00.001Z'::timestamptz,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '1 hour')`).join(',');
    sql(`insert into ambassadors_local_catalog.receipts(org_id,event_id,product_id,fingerprint,status,reason,expected_revision,revision,applied_fields,occurred_at,received_at,applied_at) values ${catalogReceiptValues};`, ownedDatabase);
    const stockReceiptValues = fixtureInventory.slice(0, 20).map((inventory, index) => {
      const quantityBefore = inventory.quantity;
      return `('northline',${quoteLiteral(`${marker}-stock-receipt-${String(index).padStart(2, '0')}`)},${quoteLiteral(inventory.id)},${quoteLiteral(inventory.productId)},'ONLINE',${quoteLiteral(`${privateMarker}-stock-${index}`)},'applied',null,1,0,1,${quantityBefore},${quantityBefore + 1},'2026-11-03T00:00:00.002Z'::timestamptz,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '1 hour')`;
    }).join(',');
    sql(`insert into ambassadors_local_stock.receipts(org_id,event_id,inventory_id,product_id,location_id,fingerprint,status,reason,adjustment,expected_revision,revision,quantity_before,quantity_after,occurred_at,received_at,applied_at) values ${stockReceiptValues};`, ownedDatabase);

    const baselineSource = sourceSnapshot(sql, ownedDatabase);
    const baselineCommerce = commerceSnapshot(sql, ownedDatabase);
    const expectedCatalogTotal = Number(sql(`select count(*) from public.products p where p.org_id='northline' and (strpos(lower(p.name),lower(${quoteLiteral(marker)}))>0 or strpos(lower(p.id),lower(${quoteLiteral(marker)}))>0);`, ownedDatabase));
    check(expectedCatalogTotal === fixtureProducts.length, 'The source-pages catalog fixture did not produce its expected exact total.');
    const stockScope = `p.org_id='northline' and i.org_id='northline' and s.org_id='northline' and s.inventory_id=i.id and s.product_id=i.product_id and s.location_id=i.location_id and i.location_id in ('ONLINE','SF-STORE') and (strpos(lower(p.name),lower(${quoteLiteral(marker)}))>0 or strpos(lower(p.id),lower(${quoteLiteral(marker)}))>0)`;
    const expectedStockTotal = Number(sql(`select count(*) from public.inventory i join public.products p on p.id=i.product_id and p.org_id=i.org_id join ambassadors_local_stock.inventory s on s.inventory_id=i.id where ${stockScope};`, ownedDatabase));
    const expectedOnlineRows = Number(sql(`select count(*) from public.inventory i join public.products p on p.id=i.product_id and p.org_id=i.org_id join ambassadors_local_stock.inventory s on s.inventory_id=i.id where ${stockScope} and i.location_id='ONLINE';`, ownedDatabase));
    const expectedStoreRows = Number(sql(`select count(*) from public.inventory i join public.products p on p.id=i.product_id and p.org_id=i.org_id join ambassadors_local_stock.inventory s on s.inventory_id=i.id where ${stockScope} and i.location_id='SF-STORE';`, ownedDatabase));
    const expectedOutOfStock = Number(sql(`select count(*) from public.inventory i join public.products p on p.id=i.product_id and p.org_id=i.org_id join ambassadors_local_stock.inventory s on s.inventory_id=i.id where ${stockScope} and i.qty=0;`, ownedDatabase));

    const catalogPath = `/catalog-source/page?q=${encodeURIComponent(marker)}&limit=50`;
    const catalogFirstResult = await request(catalogPath);
    const catalogFirst = validateCatalogPage(dataOf(catalogFirstResult, 'first catalog source page'), 50, 'first catalog source page');
    check(catalogFirstResult.response.headers.get('cache-control')?.includes('no-store') === true, 'The catalog source page did not expose no-store.');
    check(catalogFirst.total === expectedCatalogTotal && catalogFirst.products.length === 50 && catalogFirst.nextCursor, 'The catalog source page was not bounded or exact-counted.');
    check(JSON.stringify(sourceMetadata(catalogFirst, 'catalog source page')) === JSON.stringify(catalogMetadata), 'The catalog source page lost source configuration metadata.');
    check(Array.isArray(catalogFirst.receipts) && catalogFirst.receipts.length === 20
      && catalogFirst.receipts.every(receipt => receipt.eventId.startsWith(`${marker}-catalog-receipt-`) && fixtureProductIds.includes(receipt.productId)
        && receipt.status === 'applied' && receipt.reason === null && receipt.appliedAt !== null && receipt.revision === receipt.expectedRevision + 1), 'The catalog source page did not preserve its newest 20 receipt mappings.');
    const catalogSecondResult = await request(`${catalogPath}&cursor=${encodeURIComponent(catalogFirst.nextCursor)}`);
    const catalogSecond = validateCatalogPage(dataOf(catalogSecondResult, 'second catalog source page'), 50, 'second catalog source page');
    check(catalogSecond.total === expectedCatalogTotal && catalogSecond.products.length === 50 && new Set(catalogSecond.products.map(item => item.product.id)).isDisjointFrom(new Set(catalogFirst.products.map(item => item.product.id))), 'The catalog cursor repeated or changed its filtered total.');
    const catalogTie = validateCatalogPage(dataOf(await request(`/catalog-source/page?q=${encodeURIComponent(`${marker} tie`)}&limit=50`), 'catalog tie page'), 50, 'catalog tie page');
    check(catalogTie.total === 2 && catalogTie.products.length === 2 && catalogTie.products[0].product.name === catalogTie.products[1].product.name && catalogTie.products[0].product.id < catalogTie.products[1].product.id && catalogTie.nextCursor === null, 'The catalog name/id tie order was not stable.');
    const literalPercent = validateCatalogPage(dataOf(await request(`/catalog-source/page?q=${encodeURIComponent(`${marker}%`)}&limit=20`), 'literal percent catalog page'), 20, 'literal percent catalog page');
    check(literalPercent.total === 1 && literalPercent.products.length === 1 && literalPercent.products[0].product.id === fixtureProducts[2].id, 'Catalog percent search was not literal.');
    const literalUnderscore = validateCatalogPage(dataOf(await request(`/catalog-source/page?q=${encodeURIComponent(`${marker}_`)}&limit=20`), 'literal underscore catalog page'), 20, 'literal underscore catalog page');
    check(literalUnderscore.total === 1 && literalUnderscore.products.length === 1 && literalUnderscore.products[0].product.id === fixtureProducts[3].id, 'Catalog underscore search was not literal.');
    const missingCatalog = validateCatalogPage(dataOf(await request(`/catalog-source/page?q=${encodeURIComponent(missingCatalogId)}&limit=20`), 'missing catalog metadata page'), 20, 'missing catalog metadata page');
    check(missingCatalog.total === 1 && missingCatalog.products.length === 1 && missingCatalog.products[0].revision === 0 && missingCatalog.products[0].lastSourceAt === null, 'A missing catalog source mapping did not retain revision zero semantics.');
    const changedCatalogCursor = await request(`/catalog-source/page?q=${encodeURIComponent(`${marker} tie`)}&limit=50&cursor=${encodeURIComponent(catalogFirst.nextCursor)}`);
    check(changedCatalogCursor.response.status === 400, 'A catalog cursor was accepted under a different search scope.');
    const invalidCatalogParams = await request('/catalog-source/page?unknown=1');
    check(invalidCatalogParams.response.status === 400, 'The catalog source page accepted an unknown parameter.');

    const stockPath = `/stock-source/page?q=${encodeURIComponent(marker)}&location=all&outOfStock=false&limit=50`;
    const stockFirstResult = await request(stockPath);
    const stockFirst = validateStockPage(dataOf(stockFirstResult, 'first stock source page'), 50, 'first stock source page');
    check(stockFirstResult.response.headers.get('cache-control')?.includes('no-store') === true, 'The stock source page did not expose no-store.');
    check(stockFirst.total === expectedStockTotal && stockFirst.rows.length === 50 && stockFirst.nextCursor, 'The stock source page was not bounded or exact-counted.');
    check(JSON.stringify(sourceMetadata(stockFirst, 'stock source page')) === JSON.stringify(stockMetadata), 'The stock source page lost source configuration metadata.');
    check(Array.isArray(stockFirst.receipts) && stockFirst.receipts.length === 20
      && stockFirst.receipts.every(receipt => receipt.eventId.startsWith(`${marker}-stock-receipt-`) && fixtureInventoryIds.includes(`${receipt.productId}-online`)
        && receipt.status === 'applied' && receipt.reason === null && receipt.appliedAt !== null && receipt.quantityAfter === receipt.quantityBefore + receipt.adjustment), 'The stock source page did not preserve its newest 20 receipt mappings.');
    const stockSecondResult = await request(`${stockPath}&cursor=${encodeURIComponent(stockFirst.nextCursor)}`);
    const stockSecond = validateStockPage(dataOf(stockSecondResult, 'second stock source page'), 50, 'second stock source page');
    check(stockSecond.total === stockFirst.total && new Set(stockSecond.rows.map(item => `${item.productId}:${item.locationId}`)).isDisjointFrom(new Set(stockFirst.rows.map(item => `${item.productId}:${item.locationId}`))), 'The stock cursor repeated or changed its filtered total.');
    const onlinePage = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(marker)}&location=ONLINE&outOfStock=false&limit=50`), 'online stock page'), 50, 'online stock page');
    check(onlinePage.total === expectedOnlineRows && onlinePage.rows.every(item => item.locationId === 'ONLINE'), 'The online stock filter was not exact.');
    const storePage = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(marker)}&location=SF-STORE&outOfStock=false&limit=50`), 'store stock page'), 50, 'store stock page');
    check(storePage.total === expectedStoreRows && storePage.rows.length === expectedStoreRows && storePage.rows.every(item => item.locationId === 'SF-STORE'), 'The store stock filter was not exact.');
    const stockIdPage = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(fixtureProducts[6].id)}&limit=20`), 'stock product-id page'), 20, 'stock product-id page');
    check(stockIdPage.total === 1 && stockIdPage.rows.length === 1 && stockIdPage.rows[0].productId === fixtureProducts[6].id, 'Stock search did not match a product ID literally.');
    const stockPercent = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(`${marker}%`)}&limit=20`), 'literal percent stock page'), 20, 'literal percent stock page');
    check(stockPercent.total === 2 && stockPercent.rows.every(item => item.productId === fixtureProducts[2].id), 'Stock percent search was not literal.');
    const stockUnderscore = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(`${marker}_`)}&limit=20`), 'literal underscore stock page'), 20, 'literal underscore stock page');
    check(stockUnderscore.total === 1 && stockUnderscore.rows.every(item => item.productId === fixtureProducts[3].id), 'Stock underscore search was not literal.');
    const outOfStockPage = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(marker)}&location=all&outOfStock=true&limit=50`), 'out-of-stock page'), 50, 'out-of-stock page');
    check(outOfStockPage.total === expectedOutOfStock && outOfStockPage.rows.length === expectedOutOfStock && outOfStockPage.rows.every(item => item.quantity === 0), 'The out-of-stock filter was not exact.');
    const unmappedStock = validateStockPage(dataOf(await request(`/stock-source/page?q=${encodeURIComponent(unmappedStockProductId)}&limit=20`), 'unmapped stock page'), 20, 'unmapped stock page');
    check(unmappedStock.total === 0 && unmappedStock.rows.length === 0, 'A stock row without source metadata was not excluded.');
    const changedStockCursor = await request(`/stock-source/page?q=${encodeURIComponent(marker)}&location=ONLINE&outOfStock=false&limit=50&cursor=${encodeURIComponent(stockFirst.nextCursor)}`);
    check(changedStockCursor.response.status === 400, 'A stock cursor was accepted under a different filter scope.');
    const invalidStockParams = await request('/stock-source/page?unknown=1');
    check(invalidStockParams.response.status === 400, 'The stock source page accepted an unknown parameter.');

    const foreignCatalog = await request(`/catalog-source/page?q=${encodeURIComponent(marker)}&limit=1`, customerHeaders);
    const foreignStock = await request(`/stock-source/page?q=${encodeURIComponent(marker)}&limit=1`, customerHeaders);
    check(foreignCatalog.response.status === 403 && foreignStock.response.status === 403, 'A customer unexpectedly read staff source pages.');
    assertNoPrivateFields(catalogFirst, privateMarker, 'catalog source page');
    assertNoPrivateFields(stockFirst, privateMarker, 'stock source page');
    const sourceAfterReads = sourceSnapshot(sql, ownedDatabase);
    const commerceAfterReads = commerceSnapshot(sql, ownedDatabase);
    check(sourceAfterReads === baselineSource && commerceAfterReads === baselineCommerce, 'Source-page reads changed persisted source or commerce state.');
    return {
      status: 'PASS_SOURCE_PAGES_HTTP', boundedCatalogPages: true, boundedStockPages: true,
      exactFilteredCounts: true, stableNameIdOrdering: true, literalPercent: true, literalUnderscore: true,
      locationFilters: true, outOfStockFilter: true, cursorScoped: true, metadataAndReceiptsPreserved: true,
      catalogRevisionZeroPreserved: true, stockUnmappedExcluded: true, templateMetadata: true,
      privacyRedacted: true, noStore: true, readsDoNotMutate: true,
      totalCatalogRows: expectedCatalogTotal, totalStockRows: expectedStockTotal,
      ownership: { customerCatalogStatus: foreignCatalog.response.status, customerStockStatus: foreignStock.response.status },
    };
  } finally {
    if (productsInserted) {
      sql(`delete from public.inventory where id in (${inventoryIdsSql});
        delete from public.products where id in (${catalogIdsSql});`, ownedDatabase, true);
    }
  }
}

