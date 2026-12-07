import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const core = require(path.join(root, 'public', 'js', 'cart-core.js'));

const catalogPath = path.join(root, 'netlify', 'functions', 'lib', 'cart-catalog.mjs');
const dbPath = path.join(root, 'netlify', 'functions', 'lib', 'db.mjs');

test('cart-catalog mantém paridade 1:1 com front-end, preços corretos e mapeia combos + pacote completo', async () => {
  const catalog = await import(catalogPath);
  const items = Object.values(catalog.IR_CATALOG_BY_ID);
  assert.equal(items.length, core.IR_CATALOG_ITEMS.length);

  for (const frontItem of core.IR_CATALOG_ITEMS) {
    const srvItem = catalog.IR_CATALOG_BY_ID[frontItem.irId];
    assert.ok(srvItem, `missing ${frontItem.irId} on server`);
    assert.equal(srvItem.preco, frontItem.preco);
    assert.equal(srvItem.link, frontItem.link);
    assert.match(srvItem.caktoProductId, /^[0-9a-f-]{36}$/);
  }

  const sadowskyMetro = catalog.IR_CATALOG_BY_ID['sadowsky-metroline'];
  assert.equal(sadowskyMetro.memberAreaId, 'fea580a0-9c08-4719-a51a-7f269fdfcb51');
  assert.equal(catalog.CAKTO_CART_PARENT_PRODUCT_ID, 'c20b2029-6be6-4449-bfb5-132290161ab8');
  assert.equal(catalog.getCartParentProductId(), 'c20b2029-6be6-4449-bfb5-132290161ab8');

  const quoteDynamic = catalog.resolveServerCartQuote(['fodera', 'fender-1978', 'lakland-ss44-75'], {
    now: Date.parse('2026-12-07T12:00:00-03:00')
  });
  assert.equal(quoteDynamic.mode, 'dynamic');
  assert.equal(quoteDynamic.discountPercent, 20);
  assert.equal(quoteDynamic.finalTotal, 189.6);
  assert.equal(quoteDynamic.priceCents, 18960);

  const quoteQuadActive = catalog.resolveServerCartQuote(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'], {
    now: Date.parse('2026-12-13T23:59:59-03:00')
  });
  assert.equal(quoteQuadActive.mode, 'dynamic');
  assert.equal(quoteQuadActive.discountPercent, 40);
  assert.equal(quoteQuadActive.finalTotal, 165.6);
  assert.equal(quoteQuadActive.priceCents, 16560);

  const quoteQuadExpired = catalog.resolveServerCartQuote(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'], {
    now: Date.parse('2026-12-14T00:00:00-03:00')
  });
  assert.equal(quoteQuadExpired.mode, 'dynamic');
  assert.equal(quoteQuadExpired.discountPercent, 20);
  assert.equal(quoteQuadExpired.finalTotal, 220.8);
  assert.equal(quoteQuadExpired.priceCents, 22080);

  const quotePair = catalog.resolveServerCartQuote(['sadowsky-metroline', 'fender-ultra-2'], {
    now: Date.parse('2026-12-07T12:00:00-03:00')
  });
  assert.equal(quotePair.mode, 'dynamic');
  assert.equal(quotePair.discountPercent, 10);
  assert.equal(quotePair.finalTotal, 88.2);

  assert.throws(() => catalog.resolveServerCartQuote(['trackpilot']), /inválido/i);
  assert.throws(() => catalog.resolveServerCartQuote([]), /vazio/i);

  // Pacote Completo resolve todos os 20 IRs para matrícula V3
  assert.equal(
    catalog.resolveStaticIrIdsForProduct('008e2d74-8f8d-456f-93cc-add06435279a').length,
    20
  );
  // Combo BF 1 resolve fender-ultra-2 + sadowsky-metroline
  assert.deepEqual(
    catalog.resolveStaticIrIdsForProduct('712d427f-dffc-4013-99a6-5b12b53aaa54'),
    ['fender-ultra-2', 'sadowsky-metroline']
  );

  // Fallback por nome da oferta dinâmica do Kit Personalizado
  assert.equal(typeof catalog.resolveIrIdsFromOfferName, 'function');
  assert.deepEqual(
    catalog.resolveIrIdsFromOfferName('Kit Personalizado TB-BASS IR (4 IRs - 40% OFF): Bass Mods + Fender Ultra 2 + Music Man + Sadowsky Metroline'),
    ['bass-mods', 'fender-ultra-2', 'music-man', 'sadowsky-metroline']
  );
  assert.deepEqual(
    catalog.resolveIrIdsFromOfferName('Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): G&L L-2500 Americano + Fender American Elite Jazz Bass 2018'),
    ['fender-american-elite-2018', 'gl-l2500']
  );
  assert.deepEqual(catalog.resolveIrIdsFromOfferName('Simulação Fender Ultra'), []);
  assert.deepEqual(catalog.resolveIrIdsFromOfferName(''), []);
});

test('db.mjs executa queries parametrizadas para schema, cache e idempotência de webhook', async () => {
  const db = await import(dbPath);
  const queries = [];
  const fakeSql = async (strings, ...values) => {
    queries.push({ sql: strings.join('?'), values });
    if (strings[0].includes('FROM cart_checkouts')) {
      return [{
        cart_key: 'fodera+sadowsky-m5',
        cakto_product_id: 'prod-123',
        checkout_url: 'https://pay.cakto.com.br/abc_1',
        item_ids: ['fodera', 'sadowsky-m5'],
        price_cents: 12640
      }];
    }
    if (strings[0].includes('INSERT INTO cakto_webhook_orders')) {
      return [{ order_id: 'order-1' }];
    }
    return [];
  };

  await db.ensureCartSchema(fakeSql);
  assert.equal(queries.length >= 2, true);

  const cached = await db.findCachedCheckout(fakeSql, 'fodera+sadowsky-m5', 12640);
  assert.equal(cached.checkout_url, 'https://pay.cakto.com.br/abc_1');

  const claimed = await db.claimWebhookOrder(fakeSql, {
    orderId: 'order-1',
    customerEmail: 'buyer@example.com',
    caktoProductId: 'prod-123',
    itemIds: ['fodera', 'sadowsky-m5']
  });
  assert.equal(claimed, true);

  const saved = await db.saveCachedCheckout(fakeSql, {
    cartKey: 'fodera+sadowsky-m5',
    priceCents: 12640,
    caktoProductId: 'prod-123',
    caktoOfferId: 'off-1',
    checkoutUrl: 'https://pay.cakto.com.br/abc_1',
    itemIds: ['fodera', 'sadowsky-m5']
  });
  assert.equal(saved.caktoProductId, 'prod-123');

  const itemsEmpty = await db.findOrderItemsByProductId(fakeSql, '');
  assert.deepEqual(itemsEmpty, []);

  const itemsByOffer = await db.findOrderItemsByOfferId(fakeSql, 'off-1');
  assert.deepEqual(itemsByOffer, ['fodera', 'sadowsky-m5']);
  assert.deepEqual(await db.findOrderItemsByOfferId(fakeSql, ''), []);

  await db.markWebhookOrderResult(fakeSql, 'order-1', {
    enrollmentStatus: { status: 'enrolled_v3', enrolledAreas: ['area-1'] },
    ga4Sent: true
  });
  assert.equal(queries.some((q) => q.sql.includes('UPDATE cakto_webhook_orders')), true);
});

test('db.mjs prioriza NETLIFY_DB_URL via @netlify/database e valida ausência de env', async () => {
  const db = await import(dbPath);
  const prevDbUrl = process.env.NETLIFY_DB_URL;
  const prevLegacyUrl = process.env.NETLIFY_DATABASE_URL;
  const prevDriver = process.env.NETLIFY_DB_DRIVER;

  try {
    delete process.env.NETLIFY_DB_URL;
    delete process.env.NETLIFY_DATABASE_URL;
    assert.throws(() => db.getSqlClient(), /NETLIFY_DB_URL/);

    process.env.NETLIFY_DB_DRIVER = 'serverless';
    process.env.NETLIFY_DB_URL = 'postgresql://user:pass@localhost:5432/mydb';
    const sqlClient = db.getSqlClient();
    assert.equal(typeof sqlClient, 'function');
  } finally {
    if (prevDbUrl === undefined) delete process.env.NETLIFY_DB_URL;
    else process.env.NETLIFY_DB_URL = prevDbUrl;
    if (prevLegacyUrl === undefined) delete process.env.NETLIFY_DATABASE_URL;
    else process.env.NETLIFY_DATABASE_URL = prevLegacyUrl;
    if (prevDriver === undefined) delete process.env.NETLIFY_DB_DRIVER;
    else process.env.NETLIFY_DB_DRIVER = prevDriver;
  }
});
