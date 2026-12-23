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

  const makeDurableJob = (rec) => ({
    orderId: rec.orderId,
    rawOrderId: rec.rawOrderId,
    customerEmail: rec.customerEmail,
    caktoProductId: rec.caktoProductId,
    itemIds: rec.itemIds,
    areasState: rec.areas.map((area) => ({
      irId: area.irId,
      memberAreaId: area.memberAreaId,
      status: 'pending',
      inviteSent: false,
      inviteSentAt: null,
      inviteId: null,
      inviteExpiresAt: null,
      postDispatchedAt: null,
      importId: null,
      lastError: null,
      updatedAt: rec.nowIso
    })),
    prevStatus: 'processing',
    orderVerifiedPaid: Boolean(rec.orderVerifiedPaid),
    ga4Sent: false,
    legacyLicenseSent: false,
    attemptCount: 0,
    pollCount: 0,
    maxAttempts: 8,
    maxPolls: 12,
    leaseToken: crypto.randomUUID()
  });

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
    claimJob: async (_sql, rec) => {
      const first = claimedFirst;
      claimedFirst = false;
      return first ? { action: 'fresh', job: makeDurableJob(rec) } : { action: 'duplicate', status: 'enrolled_v3' };
    },
    checkpointAreas: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    markSideEffects: async () => ({ saved: true }),
    saveOutcome: async () => ({ saved: true, fencedOut: false }),
    mirrorLegacy: async () => {},
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async (_tok, areaId, email) => {
      enrollments.push({ areaId, email });
      return { status: 'completed', summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
    },
    saveLegacyLicense: async (rec) => {
      savedLicense = rec;
    },
    sendGa4: async (order) => {
      ga4Orders.push(order);
      return { ok: true };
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
    claimJob: async (_sql, rec) => ({
      action: 'fresh',
      job: {
        orderId: rec.orderId,
        rawOrderId: rec.rawOrderId,
        customerEmail: rec.customerEmail,
        caktoProductId: rec.caktoProductId,
        itemIds: rec.itemIds,
        areasState: rec.areas.map((a) => ({ irId: a.irId, memberAreaId: a.memberAreaId, status: 'pending', inviteSent: false, postDispatchedAt: null, updatedAt: rec.nowIso })),
        prevStatus: 'processing',
        orderVerifiedPaid: Boolean(rec.orderVerifiedPaid),
        ga4Sent: false,
        legacyLicenseSent: false,
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID()
      }
    }),
    checkpointAreas: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    markSideEffects: async () => ({ saved: true }),
    saveOutcome: async () => ({ saved: true, fencedOut: false }),
    mirrorLegacy: async () => {},
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async (_tok, areaId, email) => {
      enrollments.push({ areaId, email });
      return { status: 'completed', summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
    },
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

test('processCaktoWebhookEvent falha fechado (500) quando Postgres está indisponível — não matricula sem idempotência', async () => {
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
  let enrollCalls = 0;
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
    fetchOrder: async () => ({ id: '2cac832f-1831-4447-8cdd-6535cf8465be', status: 'paid' }),
    importEmail: async () => { enrollCalls += 1; return { status: 'completed', summary: { criados: 1 } }; },
    saveLegacyLicense: async (rec) => { legacyRec = rec; },
    sendGa4: async () => { ga4Calls += 1; return { ok: true }; }
  });

  assert.equal(res.statusCode, 500);
  assert.equal(enrollCalls, 0);
  assert.equal(legacyRec, null);
  assert.equal(ga4Calls, 0);
  assert.doesNotMatch(res.body, /neondb_owner|phmcz2019/);
});

test('processCaktoWebhookEvent retorna 500 e agenda retry quando todas as matrículas V3 falham', async () => {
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
  let savedOut = null;

  const res = await processCaktoWebhookEvent({
    body: rawBody,
    headers: {
      'x-cakto-timestamp': String(now),
      'x-cakto-signature': signCaktoPayload(rawBody, String(now), secret)
    }
  }, {
    secret,
    nowSeconds: now,
    nowMs: now * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    findOrderItemsByOffer: async () => [],
    claimJob: async (_sql, rec) => ({
      action: 'fresh',
      job: {
        orderId: rec.orderId,
        rawOrderId: rec.rawOrderId,
        customerEmail: rec.customerEmail,
        caktoProductId: rec.caktoProductId,
        itemIds: rec.itemIds,
        areasState: rec.areas.map((a) => ({ irId: a.irId, memberAreaId: a.memberAreaId, status: 'pending', inviteSent: false, postDispatchedAt: null, updatedAt: rec.nowIso })),
        prevStatus: 'processing',
        orderVerifiedPaid: false,
        ga4Sent: false,
        legacyLicenseSent: false,
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID()
      }
    }),
    checkpointAreas: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    markSideEffects: async () => ({ saved: true }),
    saveOutcome: async (_sql, out) => { savedOut = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {},
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: 'order-fail-enroll',
      status: 'paid',
      customer: { email: 'cliente@teste.com' },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' }
    }),
    importEmail: async () => {
      throw Object.assign(new Error('Cakto API 503'), { status: 503 });
    },
    sendGa4: async () => ({ skipped: true })
  });

  assert.equal(res.statusCode, 500);
  assert.equal(savedOut?.overallStatus, 'failed');
  assert.ok(savedOut?.nextRetryAt);
});

test('enrollEmailInMemberArea resolve access_plan Vitalício ativo e matricula direto via /enrollments/import/', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/members/areas/area-import-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [
          { id: 'plan-old', name: 'Antigo', is_default: false, status: 'inactive' },
          { id: 'plan-vitalicio', name: 'Vitalício', is_default: true, status: 'active' }
        ]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-import-1/enrollments/import/')) {
      return new Response(JSON.stringify({
        id: 'imp-1',
        status: 'completed',
        access_plan: { name: 'Vitalício', duration_days: null },
        summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-import-1', ' landcher2@gmail.com ', mockFetch);
  assert.equal(result.id, 'imp-1');
  assert.equal(result.summary.criados, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/members\/areas\/area-import-1\/access-plans\/$/);
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].url, /\/members\/areas\/area-import-1\/enrollments\/import\/$/);
  assert.deepEqual(calls[1].body, {
    items: [{ email: 'landcher2@gmail.com' }],
    access_plan: 'plan-vitalicio'
  });
});

test('enrollEmailInMemberArea reutiliza cache do access_plan default em chamadas seguidas', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let planFetches = 0;
  let importPosts = 0;
  const mockFetch = async (url) => {
    if (String(url).endsWith('/members/areas/area-cache-1/access-plans/')) {
      planFetches += 1;
      return new Response(JSON.stringify({
        results: [{ id: 'plan-cached', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-cache-1/enrollments/import/')) {
      importPosts += 1;
      return new Response(JSON.stringify({
        id: `imp-${importPosts}`,
        status: 'completed',
        summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  await enrollEmailInMemberArea('tok-1', 'area-cache-1', 'um@teste.com', mockFetch, { retryDelayMs: 0 });
  await enrollEmailInMemberArea('tok-1', 'area-cache-1', 'dois@teste.com', mockFetch, { retryDelayMs: 0 });

  assert.equal(planFetches, 1);
  assert.equal(importPosts, 2);
});

test('enrollEmailInMemberArea preserva idempotência quando aluno já possui matrícula ativa (ja_existe: 1)', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let importCalls = 0;
  const mockFetch = async (url) => {
    if (String(url).endsWith('/members/areas/area-idemp-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-idemp', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-idemp-1/enrollments/import/')) {
      importCalls += 1;
      return new Response(JSON.stringify({
        id: 'imp-existing',
        status: 'completed',
        summary: { total: 1, criados: 0, convites: 0, ja_existe: 1, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-idemp-1', 'jaexiste@teste.com', mockFetch, { retryDelayMs: 5 });
  assert.equal(result.id, 'imp-existing');
  assert.equal(result.summary.ja_existe, 1);
  assert.equal(importCalls, 1);
});

test('enrollEmailInMemberArea executa retry único após retryDelayMs quando 1a importação gera convite por conta recém-provisionada', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let importCalls = 0;
  const timestamps = [];
  const mockFetch = async (url) => {
    if (String(url).endsWith('/members/areas/area-retry-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-retry', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-retry-1/enrollments/import/')) {
      importCalls += 1;
      timestamps.push(Date.now());
      if (importCalls === 1) {
        return new Response(JSON.stringify({
          id: 'imp-try-1',
          status: 'completed',
          summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 'imp-try-2',
        status: 'completed',
        summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-retry-1', 'novo@teste.com', mockFetch, { retryDelayMs: 15 });
  assert.equal(importCalls, 2);
  assert.equal(result.id, 'imp-try-2');
  assert.equal(result.summary.criados, 1);
  assert.ok(timestamps[1] - timestamps[0] >= 10);
});

test('enrollEmailInMemberArea trata HTTP 400 ou summary.erros atualizando cache ou verificando matrícula ativa existente', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let planCalls = 0;
  let importCalls = 0;
  const usedPlanIds = [];
  const refreshFetch = async (url, init = {}) => {
    if (String(url).endsWith('/members/areas/area-refresh-1/access-plans/')) {
      planCalls += 1;
      return new Response(JSON.stringify({
        results: [{
          id: planCalls === 1 ? 'plan-stale' : 'plan-fresh',
          name: 'Vitalício',
          is_default: true,
          status: 'active'
        }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-refresh-1/enrollments/import/') && init.method === 'POST') {
      importCalls += 1;
      const body = JSON.parse(init.body);
      usedPlanIds.push(body.access_plan);
      if (body.access_plan === 'plan-stale') {
        return new Response(JSON.stringify({ detail: 'Plano inválido' }), { status: 400 });
      }
      return new Response(JSON.stringify({
        id: 'imp-refreshed',
        status: 'completed',
        summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  // Preenche o cache com plan-stale usando um primeiro aluno que falha com 400 e depois recupera com plan-fresh
  await enrollEmailInMemberArea('tok-1', 'area-refresh-1', 'ok@teste.com', async (url) => {
    if (String(url).endsWith('/access-plans/')) {
      planCalls += 1;
      return new Response(JSON.stringify({
        results: [{ id: 'plan-stale', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: 'imp-seed',
      status: 'completed',
      summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 }
    }), { status: 200 });
  }, { retryDelayMs: 0 });

  const recovered = await enrollEmailInMemberArea('tok-1', 'area-refresh-1', 'recupera@teste.com', refreshFetch, { retryDelayMs: 0 });
  assert.equal(recovered.id, 'imp-refreshed');
  assert.deepEqual(usedPlanIds, ['plan-stale', 'plan-fresh']);

  clearDefaultAccessPlanCache();
  const existingEnrollmentFetch = async (url, init = {}) => {
    if (String(url).endsWith('/members/areas/area-dup-1/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-dup', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-dup-1/enrollments/import/') && init.method === 'POST') {
      return new Response(JSON.stringify({
        id: 'imp-err',
        status: 'completed',
        summary: { total: 1, criados: 0, convites: 0, ja_existe: 0, erros: 1 },
        results: [{ line: 1, email: 'marcos@teste.com', status: 'erro', reason: 'Aluno já matriculado' }]
      }), { status: 200 });
    }
    if (String(url).includes('/members/areas/area-dup-1/enrollments/?')) {
      return new Response(JSON.stringify({
        results: [
          { id: 'enr-other', status: 'active', user: { email: 'outro@teste.com' } },
          { id: 'enr-existing', status: 'active', user: { email: 'Marcos@Teste.com' } }
        ]
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const result = await enrollEmailInMemberArea('tok-1', 'area-dup-1', 'marcos@teste.com', existingEnrollmentFetch, { retryDelayMs: 0 });
  assert.equal(result.id, 'enr-existing');
  assert.equal(result.status, 'active');
  assert.equal(result.alreadyExists, true);
});

test('enrollEmailInMemberArea propaga erro quando não existe access_plan ativo ou falha sem matrícula ativa', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  const noPlanFetch = async () => new Response(JSON.stringify({ results: [] }), { status: 200 });
  await assert.rejects(
    () => enrollEmailInMemberArea('tok-1', 'area-noplan', 'cliente@teste.com', noPlanFetch, { retryDelayMs: 0 }),
    /No active access plan/i
  );

  clearDefaultAccessPlanCache();
  const realErrorFetch = async (url, init = {}) => {
    if (String(url).endsWith('/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-1', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/enrollments/import/') && init.method === 'POST') {
      return new Response(JSON.stringify({
        id: 'imp-fail',
        status: 'failed',
        summary: { total: 1, criados: 0, convites: 0, ja_existe: 0, erros: 1 },
        results: [{ line: 1, email: 'cliente@teste.com', status: 'erro', reason: 'E-mail bloqueado' }]
      }), { status: 200 });
    }
    if (String(url).includes('/enrollments/?')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  await assert.rejects(
    () => enrollEmailInMemberArea('tok-1', 'area-bad-import', 'cliente@teste.com', realErrorFetch, { retryDelayMs: 0 }),
    /E-mail bloqueado|enrollments\/import/i
  );
});

test('enrollEmailInMemberArea usa retryDelayMs = 0 por padrão sem dormir por área', async () => {
  const { enrollEmailInMemberArea, clearDefaultAccessPlanCache } = await import(caktoClientPath);
  clearDefaultAccessPlanCache();

  let importCalls = 0;
  const mockFetch = async (url) => {
    if (String(url).endsWith('/members/areas/area-noretry-default/access-plans/')) {
      return new Response(JSON.stringify({
        results: [{ id: 'plan-nr', name: 'Vitalício', is_default: true, status: 'active' }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/members/areas/area-noretry-default/enrollments/import/')) {
      importCalls += 1;
      return new Response(JSON.stringify({
        id: 'imp-conv-1',
        status: 'completed',
        summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 404 });
  };

  const startedAt = Date.now();
  const res = await enrollEmailInMemberArea('tok-1', 'area-noretry-default', 'novo@teste.com', mockFetch);
  const elapsedMs = Date.now() - startedAt;

  assert.equal(importCalls, 1);
  assert.equal(res.summary.convites, 1);
  assert.ok(elapsedMs < 200, `Esperava retorno rápido sem sleep default, levou ${elapsedMs}ms`);
});

test('processCaktoWebhookEvent matricula áreas em paralelo e classifica convites como invited_pending (sem retry cego duplicado)', async () => {
  const { processCaktoWebhookEvent } = await import(processorPath);
  const secret = 'whsec-prod';
  const now = 1_796_050_500;
  const offerName = 'Kit Personalizado TB-BASS IR (4 IRs - 40% OFF): Bass Mods + Fender Ultra 2 + Fodera + TRB JP2';
  const payload = {
    event: 'purchase_approved',
    data: {
      id: 'order-parallel-1',
      status: 'paid',
      offer: { id: 'offPar1', name: offerName },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' },
      customer: { email: 'comprador@tbbassir.com.br' }
    }
  };
  const rawBody = JSON.stringify(payload);

  const areaFender = '0c617f73-0af3-476c-97a1-7d07e2f9027d';
  const areaBassMods = 'ae33689f-0afd-4f37-9e85-f6e19a56127e';
  const areaFodera = '5e910044-ad31-4c58-8710-400e79b2219c';
  const areaTrb = 'f62966c3-1de2-4829-a4ba-78418f6efe26';

  const callsByArea = new Map();
  let activeInFlight = 0;
  let maxInFlight = 0;
  let savedOutcome = null;

  const res = await processCaktoWebhookEvent({
    body: rawBody,
    headers: {
      'x-cakto-timestamp': String(now),
      'x-cakto-signature': signCaktoPayload(rawBody, String(now), secret)
    }
  }, {
    secret,
    nowSeconds: now,
    nowMs: now * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    findOrderItemsByOffer: async () => [],
    findOrderItems: async () => [],
    getAccessToken: async () => 'oauth-tok',
    fetchOrder: async () => ({
      id: 'order-parallel-1',
      status: 'paid',
      amount: 159.6,
      customer: { email: 'comprador@tbbassir.com.br' },
      product: { id: 'c20b2029-6be6-4449-bfb5-132290161ab8', name: 'Kit Personalizado TB-BASS IR' }
    }),
    claimJob: async (_sql, rec) => ({
      action: 'fresh',
      job: {
        orderId: rec.orderId,
        rawOrderId: rec.rawOrderId,
        customerEmail: rec.customerEmail,
        caktoProductId: rec.caktoProductId,
        itemIds: rec.itemIds,
        areasState: rec.areas.map((a) => ({ irId: a.irId, memberAreaId: a.memberAreaId, status: 'pending', inviteSent: false, postDispatchedAt: null, updatedAt: rec.nowIso })),
        prevStatus: 'processing',
        orderVerifiedPaid: false,
        ga4Sent: false,
        legacyLicenseSent: false,
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID()
      }
    }),
    checkpointAreas: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    markSideEffects: async () => ({ saved: true }),
    saveOutcome: async (_sql, out) => { savedOutcome = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {},
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async (_tok, areaId) => {
      activeInFlight += 1;
      maxInFlight = Math.max(maxInFlight, activeInFlight);
      callsByArea.set(areaId, (callsByArea.get(areaId) || 0) + 1);
      await new Promise((r) => setTimeout(r, 12));
      activeInFlight -= 1;

      if (areaId === areaFender) {
        return { id: 'imp-fender', status: 'completed', summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      }
      return { id: `imp-1-${areaId}`, status: 'completed', summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } };
    },
    sendGa4: async () => ({ ok: true })
  });

  assert.equal(res.statusCode, 200);
  assert.ok(maxInFlight >= 2, `Esperava chamadas concorrentes em paralelo, maxInFlight=${maxInFlight}`);
  assert.equal(callsByArea.get(areaFender), 1);
  assert.equal(callsByArea.get(areaBassMods), 1);
  assert.equal(callsByArea.get(areaFodera), 1);
  assert.equal(callsByArea.get(areaTrb), 1);
  assert.equal(savedOutcome?.overallStatus, 'invited_pending');
  assert.ok(savedOutcome?.nextRetryAt);
  const body = JSON.parse(res.body);
  assert.equal(body.enrolledCount, 1);
  assert.equal(body.invitedCount, 3);
});
