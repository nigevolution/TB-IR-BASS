import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const processorPath = path.join(root, 'netlify', 'functions', 'lib', 'cakto-webhook-processor.mjs');
const caktoClientPath = path.join(root, 'netlify', 'functions', 'lib', 'cakto-client.mjs');
const ga4Path = path.join(root, 'netlify', 'functions', 'lib', 'ga4-purchase.mjs');

function signCaktoPayload(rawBody, timestamp, secret) {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `v1=${digest}`;
}

test('verifyCaktoWebhookOrigin valida assinatura HMAC v1, janela de 300s e fallback secret seguro', async () => {
  const { verifyCaktoWebhookOrigin } = await import(processorPath);
  const secret = 'whsec-test-123';
  const rawBody = JSON.stringify({ event: 'purchase_approved', data: { id: 'o1' } });
  const now = 1_796_050_000;
  const sig = signCaktoPayload(rawBody, String(now), secret);

  assert.equal(verifyCaktoWebhookOrigin({
    rawBody,
    headers: { 'x-cakto-timestamp': String(now), 'x-cakto-signature': sig },
    payload: {},
    secret,
    nowSeconds: now + 30
  }), true);

  assert.equal(verifyCaktoWebhookOrigin({
    rawBody,
    headers: { 'x-cakto-timestamp': String(now - 301), 'x-cakto-signature': sig },
    payload: {},
    secret,
    nowSeconds: now
  }), false);

  assert.equal(verifyCaktoWebhookOrigin({
    rawBody,
    headers: { 'x-cakto-timestamp': String(now), 'x-cakto-signature': 'v1=deadbeef' },
    payload: {},
    secret,
    nowSeconds: now
  }), false);

  assert.equal(verifyCaktoWebhookOrigin({
    rawBody,
    headers: {},
    payload: { secret },
    secret,
    nowSeconds: now
  }), true);

  assert.equal(verifyCaktoWebhookOrigin({
    rawBody,
    headers: {},
    payload: { secret: 'wrong' },
    secret,
    nowSeconds: now
  }), false);
});

test('buildGa4PurchasePayload suporta múltiplos items com rateio proporcional e sem vazar PII', async () => {
  const { buildGa4PurchasePayload } = await import(ga4Path);
  const payload = buildGa4PurchasePayload({
    id: 'order-cart-3',
    status: 'paid',
    baseAmount: 237,
    discount: '71.10',
    amount: 165.9,
    paymentMethod: 'pix',
    customer: { email: 'cliente@teste.com', name: 'Cliente Teste' },
    product: { id: 'prod-dyn', name: 'Kit 3 IRs' },
    resolvedItems: [
      { item_id: 'fodera', item_name: 'Fodera IR', listPrice: 89 },
      { item_id: 'fender-1978', item_name: 'Fender 1978 IR', listPrice: 79 },
      { item_id: 'lakland-ss44-75', item_name: 'Lakland SS44-75 IR', listPrice: 69 }
    ]
  });

  const purchase = payload.events.at(-1);
  assert.equal(purchase.name, 'purchase');
  assert.equal(purchase.params.value, 165.9);
  assert.equal(purchase.params.items.length, 3);
  const sumItems = Number(purchase.params.items.reduce((s, it) => s + it.price, 0).toFixed(2));
  assert.equal(sumItems, 165.9);
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /cliente@teste\.com|Cliente Teste/);
});

test('processCaktoWebhookEvent impõe 401 sem assinatura, respeita idempotência e matricula em múltiplas áreas V3', async () => {
  const { processCaktoWebhookEvent } = await import(processorPath);
  const secret = 'whsec-prod';
  const bodyObj = {
    event: 'purchase_approved',
    data: [{
      id: 'order-900',
      status: 'paid',
      product: { id: 'prod-dyn-900', name: 'Kit Dinâmico' },
      customer: { email: 'baixista@tbbassir.com.br' }
    }]
  };
  const rawBody = JSON.stringify(bodyObj);
  const now = 1_796_050_000;

  const resUnauth = await processCaktoWebhookEvent({
    body: rawBody,
    headers: { 'x-cakto-timestamp': String(now), 'x-cakto-signature': 'v1=bad' }
  }, { secret, nowSeconds: now });
  assert.equal(resUnauth.statusCode, 401);

  const enrollments = [];
  let ga4Orders = [];
  let savedLicense = null;
  let claimedFirst = true;

  const deps = {
    secret,
    nowSeconds: now,
    getSql: () => ({}),
    ensureSchema: async () => {},
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: 'order-900',
      status: 'paid',
      amount: 126.4,
      baseAmount: 158,
      discount: '31.60',
      paymentMethod: 'pix',
      customer: { email: 'baixista@tbbassir.com.br' },
      product: { id: 'prod-dyn-900', name: 'Kit Dinâmico' }
    }),
    findOrderItems: async () => ['fodera', 'sadowsky-metroline'],
    memberMapOverride: {
      fodera: 'area-fodera-v3',
      'sadowsky-metroline': 'area-sadowsky-v3'
    },
    claimOrder: async () => {
      const first = claimedFirst;
      claimedFirst = false;
      return first;
    },
    markOrderResult: async () => {},
    enrollInArea: async (_tok, areaId, email) => {
      enrollments.push({ areaId, email });
    },
    saveLegacyLicense: async (rec) => {
      savedLicense = rec;
    },
    sendGa4: async (order) => {
      ga4Orders.push(order);
    }
  };

  const validSig = signCaktoPayload(rawBody, String(now), secret);
  const resOk = await processCaktoWebhookEvent({
    body: rawBody,
    headers: { 'x-cakto-timestamp': String(now), 'x-cakto-signature': validSig }
  }, deps);

  assert.equal(resOk.statusCode, 200);
  assert.deepEqual(enrollments, [
    { areaId: 'area-fodera-v3', email: 'baixista@tbbassir.com.br' },
    { areaId: 'area-sadowsky-v3', email: 'baixista@tbbassir.com.br' }
  ]);
  assert.equal(ga4Orders.length, 1);
  assert.equal(ga4Orders[0].resolvedItems.length, 2);
  assert.ok(savedLicense);

  // Reenvio duplicado (idempotência): não matricula nem envia GA4 novamente
  const resDup = await processCaktoWebhookEvent({
    body: rawBody,
    headers: { 'x-cakto-timestamp': String(now), 'x-cakto-signature': validSig }
  }, deps);
  assert.equal(resDup.statusCode, 200);
  assert.equal(enrollments.length, 2);
  assert.equal(ga4Orders.length, 1);
});

test('processCaktoWebhookEvent resolve kit por offerId ou checkoutUrl em produto-pai compartilhado', async () => {
  const { processCaktoWebhookEvent } = await import(processorPath);
  const secret = 'whsec-prod';
  const now = 1_796_050_100;
  const payload = {
    event: 'purchase_approved',
    data: {
      id: 'order-offer-901',
      status: 'paid',
      checkoutUrl: 'https://pay.cakto.com.br/offKitB_1394092?utm_source=ads',
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' },
      customer: { email: 'aluno@tbbassir.com.br' }
    }
  };
  const rawBody = JSON.stringify(payload);
  const enrollments = [];

  const res = await processCaktoWebhookEvent({
    body: rawBody,
    headers: {
      'x-cakto-timestamp': String(now),
      'x-cakto-signature': signCaktoPayload(rawBody, String(now), secret)
    }
  }, {
    secret,
    nowSeconds: now,
    getSql: () => ({}),
    ensureSchema: async () => {},
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: 'order-offer-901',
      status: 'paid',
      amount: 142.2,
      checkoutUrl: 'https://pay.cakto.com.br/offKitB_1394092',
      customer: { email: 'aluno@tbbassir.com.br' },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' }
    }),
    findOrderItemsByOffer: async (_sql, offerId) => (offerId === 'offKitB' ? ['bass-mods', 'mtd'] : []),
    findOrderItems: async () => {
      throw new Error('Não deve depender de productId quando houver oferta resolvida ou produto-pai compartilhado');
    },
    memberMapOverride: {
      'bass-mods': 'area-bass-mods',
      mtd: 'area-mtd'
    },
    claimOrder: async () => true,
    markOrderResult: async () => {},
    enrollInArea: async (_tok, areaId, email) => enrollments.push({ areaId, email }),
    sendGa4: async () => ({ ok: true })
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(enrollments, [
    { areaId: 'area-bass-mods', email: 'aluno@tbbassir.com.br' },
    { areaId: 'area-mtd', email: 'aluno@tbbassir.com.br' }
  ]);
});

test('sendGa4Purchase envia payload multi-item via fetchImpl e omite quando não configurado', async () => {
  const { sendGa4Purchase } = await import(ga4Path);
  const prevMid = process.env.GA4_MEASUREMENT_ID;
  const prevSec = process.env.GA4_API_SECRET;
  delete process.env.GA4_MEASUREMENT_ID;
  delete process.env.GA4_API_SECRET;

  try {
    const skipped = await sendGa4Purchase({ id: 'ord-skip', amount: 59 });
    assert.equal(skipped.skipped, true);

    let sentUrl = '';
    let sentBody = null;
    const res = await sendGa4Purchase(
      {
        id: 'ord-ok',
        amount: 126.4,
        resolvedItems: [
          { item_id: 'fodera', item_name: 'Fodera IR', listPrice: 89 },
          { item_id: 'sadowsky-m5', item_name: 'Sadowsky M5 IR', listPrice: 69 }
        ]
      },
      {
        measurementId: 'G-TEST123',
        apiSecret: 'sec-ga4',
        fetchImpl: async (url, init) => {
          sentUrl = String(url);
          sentBody = JSON.parse(init.body);
          return new Response(null, { status: 204 });
        }
      }
    );
    assert.equal(res.skipped, false);
    assert.equal(res.ok, true);
    assert.match(sentUrl, /measurement_id=G-TEST123/);
    assert.equal(sentBody.events[0].params.items.length, 2);
  } finally {
    if (prevMid === undefined) delete process.env.GA4_MEASUREMENT_ID;
    else process.env.GA4_MEASUREMENT_ID = prevMid;
    if (prevSec === undefined) delete process.env.GA4_API_SECRET;
    else process.env.GA4_API_SECRET = prevSec;
  }
});

test('processCaktoWebhookEvent sobrevive a erro do Postgres e matricula via offer.name', async () => {
  const { processCaktoWebhookEvent } = await import(processorPath);
  const secret = 'whsec-prod';
  const now = 1_796_050_200;
  const offerName = 'Kit Personalizado TB-BASS IR (4 IRs - 40% OFF): Bass Mods + Fender Ultra 2 + Music Man + Sadowsky Metroline';
  const payload = {
    event: 'purchase_approved',
    data: {
      id: '2cac832f-1831-4447-8cdd-6535cf8465be',
      status: 'paid',
      offer: { id: 'zoptiju', name: offerName, price: 129.6 },
      checkoutUrl: 'https://pay.cakto.com.br/zoptiju?utm_source=organic',
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' },
      customer: { email: 'phmcz2019@gmail.com' }
    }
  };
  const rawBody = JSON.stringify(payload);
  const enrollments = [];
  let legacyRec = null;
  let ga4Calls = 0;

  const res = await processCaktoWebhookEvent({
    body: rawBody,
    headers: {
      'x-cakto-timestamp': String(now),
      'x-cakto-signature': signCaktoPayload(rawBody, String(now), secret)
    }
  }, {
    secret,
    nowSeconds: now,
    getSql: () => ({}),
    ensureSchema: async () => {
      throw new Error("password authentication failed for user 'neondb_owner'");
    },
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: '2cac832f-1831-4447-8cdd-6535cf8465be',
      status: 'paid',
      amount: 130.59,
      baseAmount: 129.6,
      checkoutUrl: 'https://pay.cakto.com.br/zoptiju?utm_source=organic',
      customer: { email: 'phmcz2019@gmail.com' },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' }
    }),
    enrollInArea: async (_tok, areaId, email) => enrollments.push({ areaId, email }),
    saveLegacyLicense: async (rec) => { legacyRec = rec; },
    sendGa4: async () => {
      ga4Calls += 1;
      return { ok: true };
    }
  });

  assert.equal(res.statusCode, 200);
  assert.equal(enrollments.length, 4);
  assert.deepEqual(
    enrollments.map((e) => e.areaId),
    [
      'ae33689f-0afd-4f37-9e85-f6e19a56127e',
      '0c617f73-0af3-476c-97a1-7d07e2f9027d',
      'bf071e2f-b81a-4e3f-b6f3-e812fe5df56b',
      'fea580a0-9c08-4719-a51a-7f269fdfcb51'
    ]
  );
  assert.deepEqual(enrollments.map((e) => e.email), [
    'phmcz2019@gmail.com',
    'phmcz2019@gmail.com',
    'phmcz2019@gmail.com',
    'phmcz2019@gmail.com'
  ]);
  assert.ok(legacyRec);
  assert.equal(ga4Calls, 1);
});

test('processCaktoWebhookEvent retorna 502 quando todas as matrículas V3 falham', async () => {
  const { processCaktoWebhookEvent } = await import(processorPath);
  const secret = 'whsec-prod';
  const now = 1_796_050_300;
  const payload = {
    event: 'purchase_approved',
    data: {
      id: 'order-fail-enroll',
      status: 'paid',
      offer: {
        id: 'offX',
        name: 'Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): Bass Mods + Fender Ultra 2'
      },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' },
      customer: { email: 'cliente@teste.com' }
    }
  };
  const rawBody = JSON.stringify(payload);

  const res = await processCaktoWebhookEvent({
    body: rawBody,
    headers: {
      'x-cakto-timestamp': String(now),
      'x-cakto-signature': signCaktoPayload(rawBody, String(now), secret)
    }
  }, {
    secret,
    nowSeconds: now,
    getSql: () => null,
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: 'order-fail-enroll',
      status: 'paid',
      customer: { email: 'cliente@teste.com' },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' }
    }),
    enrollInArea: async () => {
      throw new Error('Cakto API 503');
    },
    sendGa4: async () => ({ skipped: true })
  });

  assert.equal(res.statusCode, 502);
  assert.match(res.body, /^cakto_enrollment_failed: Cakto API 503/);
});

test('enrollEmailInMemberArea resolve access_plan Vitalício ativo e envia convite em /invitations/', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/members/areas/area-invite-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [
          { id: 'plan-old', name: 'Antigo', is_default: false, status: 'inactive' },
          { id: 'plan-vitalicio', name: 'Vitalício', is_default: true, status: 'active' }
        ]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-invite-1/invitations/')) {
      return new Response(JSON.stringify({
        id: 'inv-1',
        email: 'phmcz2019@gmail.com',
        access_plan: { name: 'Vitalício', duration_days: null },
        status: 'active'
      }), { status: 201 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-invite-1', ' phmcz2019@gmail.com ', mockFetch);
  assert.equal(result.id, 'inv-1');
  assert.equal(result.status, 'active');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/members\/areas\/area-invite-1\/access-plans\/$/);
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].url, /\/members\/areas\/area-invite-1\/invitations\/$/);
  assert.deepEqual(calls[1].body, {
    email: 'phmcz2019@gmail.com',
    access_plan: 'plan-vitalicio'
  });
});

test('enrollEmailInMemberArea reutiliza cache do access_plan default em chamadas seguidas', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let planFetches = 0;
  let invitePosts = 0;
  const mockFetch = async (url) => {
    if (String(url).endsWith('/members/areas/area-cache-1/access-plans/')) {
      planFetches += 1;
      return new Response(JSON.stringify({
        results: [{ id: 'plan-cached', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-cache-1/invitations/')) {
      invitePosts += 1;
      return new Response(JSON.stringify({ id: `inv-${invitePosts}`, status: 'active' }), { status: 201 });
    }
    return new Response('unexpected', { status: 404 });
  };

  await enrollEmailInMemberArea('tok-1', 'area-cache-1', 'um@teste.com', mockFetch);
  await enrollEmailInMemberArea('tok-1', 'area-cache-1', 'dois@teste.com', mockFetch);

  assert.equal(planFetches, 1);
  assert.equal(invitePosts, 2);
});

test('enrollEmailInMemberArea trata HTTP 400 de convite duplicado retornando convite ativo/aceito existente', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  const mockFetch = async (url, init = {}) => {
    if (String(url).endsWith('/members/areas/area-dup-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-dup', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-dup-1/invitations/') && init.method === 'POST') {
      return new Response(JSON.stringify({ detail: 'Já existe um convite ativo para este e-mail.' }), { status: 400 });
    }
    if (String(url).includes('/members/areas/area-dup-1/invitations/?')) {
      return new Response(JSON.stringify({
        results: [
          { id: 'inv-other', email: 'outro@teste.com', status: 'active' },
          { id: 'inv-existing', email: 'Marcos@Teste.com', status: 'accepted' }
        ]
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-dup-1', 'marcos@teste.com', mockFetch);
  assert.equal(result.id, 'inv-existing');
  assert.equal(result.status, 'accepted');
  assert.equal(result.alreadyExists, true);
});

test('enrollEmailInMemberArea propaga erro quando não existe access_plan ativo ou 400 sem convite existente', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  const noPlanFetch = async () => new Response(JSON.stringify({ results: [] }), { status: 200 });
  await assert.rejects(
    () => enrollEmailInMemberArea('tok-1', 'area-noplan', 'cliente@teste.com', noPlanFetch),
    /No active access plan/i
  );

  clearDefaultAccessPlanCache();
  const realErrorFetch = async (url, init = {}) => {
    if (String(url).endsWith('/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-1', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/invitations/') && init.method === 'POST') {
      return new Response(JSON.stringify({ detail: 'Plano inválido' }), { status: 400 });
    }
    if (String(url).includes('/invitations/?')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  await assert.rejects(
    () => enrollEmailInMemberArea('tok-1', 'area-bad-400', 'cliente@teste.com', realErrorFetch),
    /Cakto POST .*\/invitations\/ failed \(400\)/
  );
});
