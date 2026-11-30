import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const processorPath = path.join(root, 'netlify', 'functions', 'lib', 'cakto-webhook-processor.mjs');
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
