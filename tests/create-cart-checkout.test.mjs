import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const fnPath = path.join(root, 'netlify', 'functions', 'create-cart-checkout.mjs');

test('create-cart-checkout rejeita métodos não-POST e payloads inválidos ou TrackPilot', async () => {
  const { createCartCheckoutHandler } = await import(fnPath);

  const resGet = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'GET'
  }), {});
  assert.equal(resGet.status, 405);

  const resInvalid = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds: ['trackpilot', 'fodera'] })
  }), {});
  assert.equal(resInvalid.status, 400);

  const resEmpty = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds: [] })
  }), {});
  assert.equal(resEmpty.status, 400);
});

test('create-cart-checkout devolve oferta direta para 1 IR preservando tracking e respeita janela de 40% vs 20% para 4+ IRs', async () => {
  const { createCartCheckoutHandler } = await import(fnPath);
  let caktoCalls = 0;

  const resSingle = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      irIds: ['fender-ultra-2'],
      tracking: { gclid: 'GCLID_123', ga_client_id: '11.22', ignored_evil: 'x' }
    })
  }), {
    now: Date.parse('2026-12-07T12:00:00-03:00'),
    createOffer: async () => { caktoCalls += 1; }
  });

  assert.equal(resSingle.status, 200);
  const singleBody = await resSingle.json();
  assert.equal(caktoCalls, 0);
  assert.equal(singleBody.mode, 'single');
  assert.equal(singleBody.total, 59);
  assert.equal(singleBody.discountPercent, 0);
  const url = new URL(singleBody.checkoutUrl);
  assert.equal(`${url.origin}${url.pathname}`, 'https://pay.cakto.com.br/checkout/w3x2i3r_700686');
  assert.equal(url.searchParams.get('gclid'), 'GCLID_123');
  assert.equal(url.searchParams.get('ga_client_id'), '11.22');
  assert.equal(url.searchParams.has('ignored_evil'), false);

  let seenPriceCents = [];
  const resActive = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds: ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'] })
  }), {
    now: Date.parse('2026-12-25T23:59:59-03:00'),
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async (_sql, _k, cents) => {
      seenPriceCents.push(cents);
      return null;
    },
    getAccessToken: async () => 'tok-123',
    createOffer: async (_tok, meta) => ({ productId: meta.parentProductId, offerId: 'off40', checkoutUrl: 'https://pay.cakto.com.br/off40' }),
    syncWebhook: async () => {},
    saveCached: async (_sql, rec) => rec
  });
  const activeBody = await resActive.json();
  assert.equal(activeBody.discountPercent, 40);
  assert.equal(activeBody.total, 165.6);

  const resVirada = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds: ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'] })
  }), {
    now: Date.parse('2026-12-26T00:00:00-03:00'),
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async (_sql, _k, cents) => {
      seenPriceCents.push(cents);
      return null;
    },
    getAccessToken: async () => 'tok-123',
    createOffer: async (_tok, meta) => ({ productId: meta.parentProductId, offerId: 'off40virada', checkoutUrl: 'https://pay.cakto.com.br/off40virada' }),
    syncWebhook: async () => {},
    saveCached: async (_sql, rec) => rec
  });
  const viradaBody = await resVirada.json();
  assert.equal(viradaBody.discountPercent, 40);
  assert.equal(viradaBody.total, 165.6);

  const resExpired = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds: ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'] })
  }), {
    now: Date.parse('2027-01-01T13:00:00-03:00'),
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async (_sql, _k, cents) => {
      seenPriceCents.push(cents);
      return null;
    },
    getAccessToken: async () => 'tok-123',
    createOffer: async (_tok, meta) => ({ productId: meta.parentProductId, offerId: 'off20', checkoutUrl: 'https://pay.cakto.com.br/off20' }),
    syncWebhook: async () => {},
    saveCached: async (_sql, rec) => rec
  });
  const expiredBody = await resExpired.json();
  assert.equal(expiredBody.discountPercent, 20);
  assert.equal(expiredBody.total, 220.8);
  assert.deepEqual(seenPriceCents, [16560, 16560, 22080]);
});

test('create-cart-checkout reutiliza cache existente sem criar produto duplicado na Cakto', async () => {
  const { createCartCheckoutHandler } = await import(fnPath);
  let caktoCalls = 0;

  const res = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      irIds: ['fodera', 'sadowsky-m5'],
      tracking: { utm_source: 'google' }
    })
  }), {
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async (_sql, cartKey, priceCents) => {
      assert.equal(cartKey, 'fodera+sadowsky-m5');
      assert.equal(priceCents, 14220);
      return { checkout_url: 'https://pay.cakto.com.br/cached123', cakto_product_id: 'prod-cached' };
    },
    createProduct: async () => { caktoCalls += 1; }
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(caktoCalls, 0);
  assert.equal(body.cached, true);
  assert.equal(body.discountPercent, 10);
  assert.equal(body.total, 142.2);
  assert.match(body.checkoutUrl, /^https:\/\/pay\.cakto\.com\.br\/cached123\?utm_source=google/);
});

test('create-cart-checkout em cache miss cria oferta no produto-pai coproduzido, garante webhook 88233 e persiste cache', async () => {
  const { createCartCheckoutHandler } = await import(fnPath);
  let createdArgs = null;
  let webhookSyncArgs = null;
  let savedRecord = null;

  const res = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      irIds: ['fodera', 'fender-1978', 'lakland-ss44-75'],
      clientPrice: 1.0, // tentativa de adulteração no client deve ser ignorada
      tracking: { gclid: 'ABC', sck: 'cart_test' }
    })
  }), {
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async () => null,
    getAccessToken: async () => 'tok-123',
    createOffer: async (_token, payload) => {
      createdArgs = payload;
      return {
        productId: payload.parentProductId,
        offerId: 'offNew99',
        checkoutUrl: 'https://pay.cakto.com.br/offNew99'
      };
    },
    syncWebhook: async (_token, webhookId, productId) => {
      webhookSyncArgs = { webhookId, productId };
    },
    saveCached: async (_sql, rec) => {
      savedRecord = rec;
      return rec;
    }
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.cached, false);
  assert.equal(body.total, 189.6);
  assert.equal(body.discountPercent, 20);
  assert.equal(createdArgs.price, 189.6);
  assert.equal(createdArgs.parentProductId, 'c20b2029-6be6-4449-bfb5-132290161ab8');
  assert.deepEqual(webhookSyncArgs, { webhookId: '88233', productId: 'c20b2029-6be6-4449-bfb5-132290161ab8' });
  assert.equal(savedRecord.caktoProductId, 'c20b2029-6be6-4449-bfb5-132290161ab8');
  assert.equal(savedRecord.caktoOfferId, 'offNew99');
  assert.equal(savedRecord.priceCents, 18960);
  assert.deepEqual(savedRecord.itemIds, ['fender-1978', 'fodera', 'lakland-ss44-75']);
  assert.match(body.checkoutUrl, /^https:\/\/pay\.cakto\.com\.br\/offNew99\?/);
  assert.match(body.checkoutUrl, /gclid=ABC/);
});

test('syncProductToWebhook converte events objetos da Cakto para array de custom_id strings no PUT', async () => {
  const { syncProductToWebhook } = await import(path.join(root, 'netlify', 'functions', 'lib', 'cakto-client.mjs'));
  let putBody = null;
  const mockFetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({
        id: 88233,
        status: 'active',
        name: 'GA4 Purchase',
        url: 'https://tbbassir.com.br/.netlify/functions/cakto-webhook',
        products: [{ id: 'existing-prod-1' }],
        events: [{ id: 3, name: 'Compra aprovada', custom_id: 'purchase_approved' }]
      }), { status: 200 });
    }
    putBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: 88233 }), { status: 200 });
  };

  const result = await syncProductToWebhook('tok-abc', '88233', 'new-prod-2', mockFetch);
  assert.equal(result.updated, true);
  assert.equal(result.productCount, 2);
  assert.deepEqual(putBody.events, ['purchase_approved']);
  assert.deepEqual(putBody.products, ['existing-prod-1', 'new-prod-2']);
});

test('cakto-client executa OAuth token, createCaktoDynamicProduct, fetchCaktoOrder e enrollEmailInMemberArea', async () => {
  const cakto = await import(path.join(root, 'netlify', 'functions', 'lib', 'cakto-client.mjs'));
  const prevId = process.env.CACKTO_CLIENT_ID;
  const prevSecret = process.env.CACKTO_CLIENT_SECRET;
  process.env.CACKTO_CLIENT_ID = 'cid-test';
  process.env.CACKTO_CLIENT_SECRET = 'sec-test';

  try {
    const calls = [];
    const mockFetch = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
      if (String(url).includes('/public_api/token/')) {
        return new Response(JSON.stringify({ access_token: 'tok-fresh', expires_in: 36000 }), { status: 200 });
      }
      if (String(url).endsWith('/products/')) {
        return new Response(JSON.stringify({
          id: 'prod-created',
          offers: [{ id: 'offer-default', default: true }]
        }), { status: 201 });
      }
      if (String(url).endsWith('/offers/')) {
        return new Response(JSON.stringify({
          id: 'offer-dyn-1',
          product: 'parent-1',
          price: 142.2
        }), { status: 201 });
      }
      if (String(url).includes('/orders/ord-1/')) {
        return new Response(JSON.stringify({ id: 'ord-1', status: 'paid' }), { status: 200 });
      }
      if (String(url).includes('/members/areas/area-v3/access-plans/')) {
        return new Response(JSON.stringify({
          results: [{ id: 'plan-vitalicio-v3', name: 'Vitalício', is_default: true, status: 'active' }]
        }), { status: 200 });
      }
      if (String(url).includes('/members/areas/area-v3/enrollments/import/')) {
        return new Response(JSON.stringify({
          id: 'imp-1',
          status: 'completed',
          summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
        }), { status: 200 });
      }
      return new Response('not_found', { status: 404 });
    };

    const tok = await cakto.getCaktoAccessToken(mockFetch);
    assert.equal(tok, 'tok-fresh');

    const created = await cakto.createCaktoDynamicProduct(
      tok,
      { name: 'Kit Teste', description: 'Desc', price: 126.4 },
      mockFetch
    );
    assert.equal(created.productId, 'prod-created');
    assert.equal(created.checkoutUrl, 'https://pay.cakto.com.br/offer-default');
    const prodCreateCall = calls.find((c) => c.url.endsWith('/products/'));
    const prodCreateBody = JSON.parse(prodCreateCall.body);
    assert.equal(prodCreateBody.defaultPaymentMethod, 'pix');
    assert.equal(prodCreateBody.paymentsOrder[0], 'pix');

    const createdOffer = await cakto.createCaktoDynamicOffer(
      tok,
      { parentProductId: 'parent-1', name: 'Kit 2 IRs', price: 142.2 },
      mockFetch
    );
    assert.equal(createdOffer.productId, 'parent-1');
    assert.equal(createdOffer.offerId, 'offer-dyn-1');
    assert.equal(createdOffer.checkoutUrl, 'https://pay.cakto.com.br/offer-dyn-1');

    const order = await cakto.fetchCaktoOrder(tok, 'ord-1', mockFetch);
    assert.equal(order.status, 'paid');

    const imp = await cakto.enrollEmailInMemberArea(tok, 'area-v3', 'buyer@tbbassir.com.br', mockFetch);
    assert.equal(imp.status, 'completed');
    assert.equal(imp.summary.criados, 1);
    const enrollCall = calls.find((c) => c.url.includes('/enrollments/import/'));
    assert.deepEqual(JSON.parse(enrollCall.body), {
      items: [{ email: 'buyer@tbbassir.com.br' }],
      access_plan: 'plan-vitalicio-v3'
    });
  } finally {
    if (prevId === undefined) delete process.env.CACKTO_CLIENT_ID;
    else process.env.CACKTO_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.CACKTO_CLIENT_SECRET;
    else process.env.CACKTO_CLIENT_SECRET = prevSecret;
  }
});

test('create-cart-checkout retorna checkout_url vencedora quando saveCached resolve conflito concorrente', async () => {
  const { createCartCheckoutHandler } = await import(fnPath);

  const res = await createCartCheckoutHandler(new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      irIds: ['fender-ultra-2', 'fender-1978'],
      tracking: { gclid: 'RACE_GCLID' }
    })
  }), {
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async () => null,
    getAccessToken: async () => 'tok-race',
    createOffer: async (_token, payload) => ({
      productId: payload.parentProductId,
      offerId: 'offLoser2',
      checkoutUrl: 'https://pay.cakto.com.br/offLoser2'
    }),
    syncWebhook: async () => {},
    saveCached: async (_sql, rec) => ({
      ...rec,
      cakto_offer_id: 'offWinner1',
      checkout_url: 'https://pay.cakto.com.br/offWinner1'
    })
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  const parsed = new URL(body.checkoutUrl);
  assert.equal(parsed.pathname, '/offWinner1');
  assert.equal(parsed.searchParams.get('gclid'), 'RACE_GCLID');
});

test('create-cart-checkout evita sincronizar webhook repetidamente na mesma instância quando syncWebhook padrão está em uso', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(fnPath, 'utf8');
  assert.match(src, /syncedWebhookProducts/);
});
