import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';

import {
  createDeliveryBackendAdapter,
  createOracleRpcClientFromEnv,
  resolveDeliveryAdapter
} from '../netlify/functions/lib/delivery-backend-adapter.mjs';
import { getSqlClient, closeSqlClient } from '../netlify/functions/lib/db.mjs';
import { handleCaktoWebhookRequest } from '../netlify/functions/cakto-webhook.js';
import { processUsdWebhookRequest } from '../netlify/functions/cakto-webhook-usd.js';
import { createCartCheckoutHandler } from '../netlify/functions/create-cart-checkout.mjs';
import { createUsdCartCheckoutHandler } from '../netlify/functions/create-cart-checkout-usd.mjs';
import {
  handleReconcileBrl,
  reconcileBrlDeliveries
} from '../netlify/functions/reconcile-brl-deliveries.mjs';
import {
  handleReconcileUsd,
  reconcileUsdDeliveries
} from '../netlify/functions/reconcile-usd-deliveries.mjs';
import { createMemoryOwnershipStore } from '../netlify/functions/lib/ownership-controller.mjs';

const REQ_ID_RE = /^[a-zA-Z0-9:._-]{1,128}$/;
const KIT_PRODUCT_ID = 'c20b2029-6be6-4449-bfb5-132290161ab8';
const KIT_OFFER_2 = 'Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): Sadowsky Metroline + TRB JP2';
const USD_OFFER_2 = 'Custom Bundle TB-BASS IR USD (2 IRs - 10% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz';
const AREA_1 = 'fea580a0-9c08-4719-a51a-7f269fdfcb51';

function makeSignedHeaders(rawBody, secret = 'wh-secret-rpc', nowSec = 1_798_000_000) {
  const sig = `v1=${crypto.createHmac('sha256', secret).update(`${nowSec}.${rawBody}`).digest('hex')}`;
  return {
    'content-type': 'application/json',
    'x-cakto-timestamp': String(nowSec),
    'x-cakto-signature': sig
  };
}

function makeOwnerStore(backend = 'oracle-local', epoch = 3) {
  return createMemoryOwnershipStore({
    version: 1,
    epoch,
    status: 'active',
    backend,
    operations: {}
  });
}

function makeWakeStore(initial = null) {
  let data = initial;
  let etag = initial ? 'e1' : null;
  let seq = 1;
  return {
    async getWithMetadata() {
      return data === null ? null : { data: structuredClone(data), etag };
    },
    async setJSON(_k, value, opts = {}) {
      if ((opts.onlyIfMatch && opts.onlyIfMatch !== etag) || (opts.onlyIfNew && data !== null)) {
        return { modified: false };
      }
      data = structuredClone(value);
      etag = `e${++seq}`;
      return { modified: true, etag };
    },
    get data() {
      return data;
    }
  };
}

function withEnv(overrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function makeRpcError(message, { status = null, noSideEffect = false, uncertain = true } = {}) {
  const err = new Error(message);
  if (status !== null) err.status = status;
  err.noSideEffect = noSideEffect;
  err.uncertain = uncertain;
  return err;
}

test('createOracleRpcClientFromEnv falha fechado sem envs e exige https fora de teste', () => {
  const envMap = (obj) => (name, fallback = '') => (name in obj ? obj[name] : fallback);

  assert.throws(
    () => createOracleRpcClientFromEnv({ getEnvFn: envMap({ NETLIFY_DB_URL: 'postgres://ignored/db' }) }),
    (err) => err.code === 'rpc_not_configured' && err.noSideEffect === true && err.uncertain === false
  );
  assert.throws(
    () => createOracleRpcClientFromEnv({
      getEnvFn: envMap({ TB_ORACLE_SERVICE_URL: 'https://rpc.example.com', TB_ORACLE_RPC_KEY_ID: 'k1' })
    }),
    (err) => err.code === 'rpc_not_configured' && err.noSideEffect === true
  );
  assert.throws(
    () => createOracleRpcClientFromEnv({
      getEnvFn: envMap({
        TB_ORACLE_SERVICE_URL: 'http://127.0.0.1:8787',
        TB_ORACLE_RPC_KEY_ID: 'k1',
        TB_ORACLE_RPC_SECRET: 's1'
      })
    }),
    /https/i
  );

  const client = createOracleRpcClientFromEnv({
    getEnvFn: envMap({
      TB_ORACLE_SERVICE_URL: 'http://127.0.0.1:8787',
      TB_ORACLE_RPC_KEY_ID: 'k1',
      TB_ORACLE_RPC_SECRET: 's1'
    }),
    fetchFn: async () => new Response(JSON.stringify({ ok: true, requestId: 'x', result: null })),
    allowInsecureLoopbackForTest: true
  });
  assert.equal(typeof client.call, 'function');
});

test('createDeliveryBackendAdapter roteia todas as 25 ops de domínio via RPC em managed+oracle-local sem tocar getSql', async () => {
  const calls = [];
  const rpcClient = {
    async call(envelope) {
      calls.push(envelope);
      if (envelope.op === 'webhook.brl.legacyClaim') return { ok: true, requestId: envelope.requestId, result: { claimed: true } };
      if (envelope.op === 'webhook.brl.nextDue' || envelope.op === 'webhook.usd.nextDue') {
        return { ok: true, requestId: envelope.requestId, result: { nextDueMs: 123456 } };
      }
      if (envelope.op.endsWith('resolveOffer') || envelope.op.endsWith('resolveProduct')) {
        return { ok: true, requestId: envelope.requestId, result: ['fodera'] };
      }
      if (envelope.op.endsWith('claimDue')) {
        return { ok: true, requestId: envelope.requestId, result: [{ orderId: 'j1' }] };
      }
      if (envelope.op === 'rateLimit.consume') {
        return { ok: true, requestId: envelope.requestId, result: { allowed: true, count: 1, retryAfterSeconds: 600 } };
      }
      return { ok: true, requestId: envelope.requestId, result: { ok: true, saved: true, fencedOut: false } };
    }
  };

  let sqlTouched = 0;
  const adapter = createDeliveryBackendAdapter({
    mode: 'managed',
    backend: 'oracle-local',
    epoch: 7,
    rpcClient,
    getSql: () => {
      sqlTouched += 1;
      throw new Error('must not touch sql');
    }
  });

  assert.equal(adapter.transport, 'oracle-rpc');
  assert.equal(adapter.backend, 'oracle-local');
  assert.equal(adapter.epoch, 7);

  await adapter.ensureSchema();
  await adapter.findCached('k', 100);
  await adapter.saveCached({
    cartKey: 'k',
    priceCents: 100,
    caktoProductId: 'p',
    caktoOfferId: 'o',
    checkoutUrl: 'https://pay.cakto.com.br/o',
    itemIds: ['fodera']
  });
  await adapter.checkRateLimit({ bucket: 'checkout-brl', ip: '1.2.3.4', windowSeconds: 600, maxRequests: 15 });

  assert.deepEqual(await adapter.brl.resolveOffer('o1'), ['fodera']);
  assert.deepEqual(await adapter.brl.resolveProduct('p1'), ['fodera']);
  await adapter.brl.claim({ orderId: 'brl:1', rawOrderId: '1', customerEmail: 'a@b.com', areas: [] });
  await adapter.brl.checkpoint({ orderId: 'brl:1', leaseToken: 'lt', areasState: [] });
  await adapter.brl.markPaid({ orderId: 'brl:1', leaseToken: 'lt' });
  await adapter.brl.updateEmail({ orderId: 'brl:1', leaseToken: 'lt', customerEmail: 'c@d.com' });
  await adapter.brl.getSideEffects({ orderId: 'brl:1', leaseToken: 'lt' });
  await adapter.brl.markSideEffects({
    orderId: 'brl:1',
    leaseToken: 'lt',
    ga4Sent: true,
    ga4Skipped: false,
    legacyLicenseSent: false,
    legacyLicenseSkipped: true
  });
  await adapter.brl.saveOutcome({ orderId: 'brl:1', leaseToken: 'lt', areasState: [], overallStatus: 'enrolled_v3', attemptCount: 0, pollCount: 0 });
  await adapter.brl.mirrorLegacy({ rawOrderId: '1', customerEmail: 'a@b.com', caktoProductId: 'p', itemIds: [], outcome: {}, ga4Sent: true });
  assert.equal(await adapter.brl.legacyClaim({ orderId: '1', customerEmail: 'a@b.com', caktoProductId: 'p', itemIds: [] }), true);
  await adapter.brl.legacyMarkResult({ orderId: '1', enrollmentStatus: { status: 'legacy_only' }, ga4Sent: true });
  await adapter.brl.buyerUpsert({ orderId: '1', customerEmail: 'a@b.com', orderStatus: 'paid' });
  assert.deepEqual(await adapter.brl.claimDue({ limit: 5, leaseSeconds: 90 }), [{ orderId: 'j1' }]);
  assert.equal(await adapter.brl.nextDue(), 123456);

  assert.deepEqual(await adapter.usd.resolveOffer('ou1'), ['fodera']);
  await adapter.usd.claim({ orderId: 'usd:1', customerEmail: 'a@b.com', areas: [] });
  await adapter.usd.checkpoint({ orderId: 'usd:1', leaseToken: 'lt', areasState: [] });
  await adapter.usd.saveOutcome({ orderId: 'usd:1', leaseToken: 'lt', areasState: [], overallStatus: 'enrolled_v3', attemptCount: 0, pollCount: 0 });
  await adapter.usd.mirrorLegacy({ orderId: 'usd:1', customerEmail: 'a@b.com', caktoProductId: 'p', itemIds: [], outcome: {} });
  assert.deepEqual(await adapter.usd.claimDue({ limit: 5, leaseSeconds: 90 }), [{ orderId: 'j1' }]);
  assert.equal(await adapter.usd.nextDue(), 123456);

  assert.equal(sqlTouched, 0);
  const ops = calls.map((c) => c.op);
  assert.equal(ops.length, 25);
  assert.equal(new Set(ops).size, 25);
  for (const call of calls) {
    assert.equal(call.epoch, 7);
    assert.match(call.requestId, REQ_ID_RE);
    if (call.op.startsWith('webhook.brl.')) assert.equal(call.market, 'brl');
    else if (call.op.startsWith('webhook.usd.')) assert.equal(call.market, 'usd');
    else assert.equal(call.market, 'shared');
  }
});

test('createDeliveryBackendAdapter valida epoch, combinações inválidas, neon lazy e checkRateLimit failClosed vs epoch_mismatch', async () => {
  assert.throws(
    () => createDeliveryBackendAdapter({ mode: 'managed', backend: 'oracle-local', epoch: 0, rpcClient: { call: async () => ({}) } }),
    /epoch/i
  );
  assert.throws(
    () => createDeliveryBackendAdapter({ mode: 'legacy', backend: 'oracle-local' }),
    /Invalid delivery backend routing/
  );
  assert.throws(
    () => createDeliveryBackendAdapter({ mode: 'weird', backend: 'neon' }),
    /Invalid delivery backend routing/
  );

  // neon-sql is lazy and never touches TB_ORACLE_SERVICE_URL
  let sqlCalls = 0;
  const neonAdapter = createDeliveryBackendAdapter({
    mode: 'managed',
    backend: 'neon',
    epoch: 2,
    getSql: () => {
      sqlCalls += 1;
      return async () => [];
    }
  });
  assert.equal(neonAdapter.transport, 'neon-sql');
  assert.equal(sqlCalls, 0);

  // checkRateLimit degrades only on transient non-auth/non-ownership/non-uncertain counting errors
  const transientAdapter = createDeliveryBackendAdapter({
    mode: 'managed',
    backend: 'oracle-local',
    epoch: 2,
    rpcClient: {
      async call() {
        throw makeRpcError('rate_limit_store_busy', { status: 500, uncertain: false, noSideEffect: true });
      }
    }
  });
  const rlOpen = await transientAdapter.checkRateLimit({ bucket: 'checkout-brl', ip: '1.1.1.1' });
  assert.equal(rlOpen.allowed, true);
  assert.equal(rlOpen.degraded, true);
  const rlClosed = await transientAdapter.checkRateLimit({ bucket: 'checkout-brl', ip: '1.1.1.1', failClosed: true });
  assert.equal(rlClosed.allowed, false);
  assert.equal(rlClosed.failedClosed, true);

  // checkRateLimit rethrows uncertain errors (fail-closed on ownership/transport ambiguity)
  const uncertainAdapter = createDeliveryBackendAdapter({
    mode: 'managed',
    backend: 'oracle-local',
    epoch: 2,
    rpcClient: {
      async call() {
        throw makeRpcError('rpc_transport_uncertain', { uncertain: true, noSideEffect: false });
      }
    }
  });
  await assert.rejects(
    () => uncertainAdapter.checkRateLimit({ bucket: 'checkout-brl', ip: '1.1.1.1' }),
    (err) => err.uncertain === true
  );

  await assert.rejects(
    () => uncertainAdapter.findCached('k', 100),
    (err) => err.uncertain === true
  );

  const epochMismatchAdapter = createDeliveryBackendAdapter({
    mode: 'managed',
    backend: 'oracle-local',
    epoch: 2,
    rpcClient: {
      async call() {
        throw makeRpcError('rpc_epoch_mismatch', { status: 409, noSideEffect: true, uncertain: false });
      }
    }
  });
  await assert.rejects(
    () => epochMismatchAdapter.checkRateLimit({ bucket: 'checkout-brl', ip: '1.1.1.1' }),
    (err) => err.status === 409 && err.noSideEffect === true && err.message === 'rpc_epoch_mismatch'
  );
});

test('db.mjs impede loopback PG quando oracle-local está sob TB_ORACLE_SERVICE_URL ou NETLIFY sem allowLocalPg', async () => {
  const OriginalPool = pg.Pool;
  let created = 0;
  pg.Pool = class FakePool {
    constructor() { created += 1; }
    on() {}
    async query() { return { rows: [] }; }
    async end() {}
  };
  try {
    await withEnv({
      TB_SQL_BACKEND: 'oracle-local',
      TB_ORACLE_PG_URL: 'postgresql://u:p@127.0.0.1:5432/tb',
      TB_ORACLE_SERVICE_URL: 'https://rpc.example.com',
      NETLIFY: undefined
    }, async () => {
      assert.throws(() => getSqlClient(), /oracle-local requires authenticated HTTPS RPC/i);
      assert.equal(created, 0);
      const allowed = getSqlClient({ allowLocalPg: true });
      assert.equal(typeof allowed, 'function');
      assert.equal(created, 1);
      await closeSqlClient();
    });

    await withEnv({
      TB_SQL_BACKEND: 'oracle-local',
      TB_ORACLE_PG_URL: 'postgresql://u:p@127.0.0.1:5432/tb',
      TB_ORACLE_SERVICE_URL: undefined,
      NETLIFY: 'true'
    }, async () => {
      assert.throws(() => getSqlClient(), /oracle-local requires authenticated HTTPS RPC/i);
      assert.equal(created, 1);
    });
  } finally {
    pg.Pool = OriginalPool;
    await closeSqlClient();
  }
});

test('cakto-webhook (BRL) executa fluxo RPC completo, propaga uncertain em mutação e libera opId em 409/401 noSideEffect', async () => {
  const secret = 'wh-secret-rpc';
  const nowSec = 1_798_000_000;
  const body = JSON.stringify({
    event: 'purchase_approved',
    data: {
      id: 'brl-rpc-1',
      status: 'paid',
      amount: 142.2,
      customer: { email: 'buyer@example.com', phone: '75981787763', name: 'Buyer' },
      offer: { id: 'off-1', name: KIT_OFFER_2 },
      product: { id: KIT_PRODUCT_ID, name: 'Kit 2' }
    }
  });

  await withEnv({
    TB_ROUTING_MODE: 'managed',
    TB_SQL_BACKEND: 'oracle-local',
    TB_ORACLE_SERVICE_URL: undefined,
    NETLIFY_DB_URL: undefined,
    NETLIFY_DATABASE_URL: undefined
  }, async () => {
    // Missing RPC env fails closed 503 rpc_not_configured without touching PG/Neon
    const storeMissing = makeOwnerStore('oracle-local', 3);
    const resMissing = await handleCaktoWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: storeMissing,
        opId: 'brl-missing-rpc',
        markWake: async () => {}
      }
    );
    assert.equal(resMissing.status, 503);
    const jsonMissing = await resMissing.json();
    assert.equal(jsonMissing.failureKind, 'rpc_not_configured');
    assert.equal(jsonMissing.noSideEffect, true);
    assert.equal(Object.keys((await storeMissing.getWithMetadata('owner')).data.operations).length, 0);

    // Full happy path via rpcClient (including buyerUpsert even without sql function!)
    const seenOps = [];
    const storeOk = makeOwnerStore('oracle-local', 4);
    const rpcClient = {
      async call(env) {
        seenOps.push(env.op);
        assert.equal(env.epoch, 4);
        assert.equal(env.market, 'brl');
        if (env.op === 'webhook.brl.resolveOffer') return { ok: true, requestId: env.requestId, result: [] };
        if (env.op === 'webhook.brl.claim') {
          return {
            ok: true,
            requestId: env.requestId,
            result: {
              action: 'fresh',
              job: {
                orderId: 'brl:brl-rpc-1',
                rawOrderId: 'brl-rpc-1',
                customerEmail: 'buyer@example.com',
                caktoProductId: KIT_PRODUCT_ID,
                itemIds: ['sadowsky-metroline'],
                areasState: [{ irId: 'sadowsky-metroline', memberAreaId: AREA_1, status: 'pending' }],
                prevStatus: 'processing',
                orderVerifiedPaid: true,
                ga4Sent: false,
                ga4Skipped: false,
                legacyLicenseSent: false,
                legacyLicenseSkipped: false,
                sideEffectsAttempts: 0,
                attemptCount: 0,
                pollCount: 0,
                maxAttempts: 8,
                maxPolls: 12,
                leaseToken: '00000000-0000-4000-8000-000000000099'
              }
            }
          };
        }
        return { ok: true, requestId: env.requestId, result: { saved: true, fencedOut: false, ok: true } };
      }
    };
    const resOk = await handleCaktoWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: storeOk,
        opId: 'brl-ok-rpc',
        rpcClient,
        markWake: async () => {},
        getAccessToken: async () => 'tok',
        fetchOrder: async (_t, id) => ({ id, status: 'paid', amount: 142.2, customer: { email: 'buyer@example.com', phone: '75981787763' }, offer: { name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
        checkEnrollment: async () => ({ found: false }),
        checkInvitation: async () => ({ found: false }),
        importEmail: async () => ({ status: 'completed', summary: { criados: 1 } }),
        saveLegacyLicense: async () => ({ ok: true }),
        sendGa4: async () => ({ ok: true })
      }
    );
    assert.equal(resOk.status, 200);
    assert.ok(seenOps.includes('webhook.brl.resolveOffer'));
    assert.ok(seenOps.includes('webhook.brl.claim'));
    assert.ok(seenOps.includes('webhook.brl.checkpoint'));
    assert.ok(seenOps.includes('webhook.brl.buyerUpsert'));
    assert.ok(seenOps.includes('webhook.brl.markSideEffects'));
    assert.ok(seenOps.includes('webhook.brl.saveOutcome'));
    assert.ok(seenOps.includes('webhook.brl.mirrorLegacy'));
    assert.equal(Object.keys((await storeOk.getWithMetadata('owner')).data.operations).length, 0);

    // Uncertain error on claim marks ownership opId uncertain
    const storeUnc = makeOwnerStore('oracle-local', 4);
    const resUnc = await handleCaktoWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: storeUnc,
        opId: 'brl-claim-unc',
        markWake: async () => {},
        rpcClient: {
          async call(env) {
            if (env.op === 'webhook.brl.resolveOffer') return { ok: true, requestId: env.requestId, result: [] };
            if (env.op === 'webhook.brl.claim') throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
            return { ok: true, requestId: env.requestId, result: {} };
          }
        }
      }
    );
    assert.equal(resUnc.status, 503);
    assert.equal((await resUnc.json()).skipped, 'ownership_uncertain');
    assert.equal((await storeUnc.getWithMetadata('owner')).data.operations['brl-claim-unc']?.state, 'uncertain');

    // noSideEffect 409 epoch_mismatch on resolveOffer releases opId cleanly
    const store409 = makeOwnerStore('oracle-local', 4);
    const res409 = await handleCaktoWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: store409,
        opId: 'brl-409-clean',
        markWake: async () => {},
        rpcClient: {
          async call() {
            throw makeRpcError('rpc_epoch_mismatch', { status: 409, noSideEffect: true, uncertain: false });
          }
        }
      }
    );
    assert.equal(res409.status, 503);
    assert.equal((await res409.json()).noSideEffect, true);
    assert.equal(Object.keys((await store409.getWithMetadata('owner')).data.operations).length, 0);
  });
});

test('cakto-webhook-usd executa via RPC, marca uncertain em mutação e libera opId em 409 noSideEffect', async () => {
  const secret = 'wh-secret-rpc';
  const nowSec = 1_798_000_000;
  const body = JSON.stringify({
    event: 'purchase_approved',
    data: {
      id: 'usd-rpc-1',
      status: 'paid',
      customer: { email: 'u@example.com' },
      offer: { id: 'ou-1', name: USD_OFFER_2 },
      product: { id: 'usd-prod-1' }
    }
  });

  await withEnv({
    TB_ROUTING_MODE: 'managed',
    TB_SQL_BACKEND: 'oracle-local',
    TB_ORACLE_SERVICE_URL: undefined
  }, async () => {
    const storeUnc = makeOwnerStore('oracle-local', 5);
    const resUnc = await processUsdWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: storeUnc,
        opId: 'usd-save-unc',
        markWake: async () => {},
        getAccessToken: async () => 'tok',
        checkEnrollment: async () => ({ found: false }),
        checkInvitation: async () => ({ found: false }),
        importEmail: async () => ({ status: 'completed', summary: { criados: 1 } }),
        rpcClient: {
          async call(env) {
            if (env.op === 'webhook.usd.resolveOffer') return { ok: true, requestId: env.requestId, result: [] };
            if (env.op === 'webhook.usd.claim') {
              return {
                ok: true,
                requestId: env.requestId,
                result: {
                  action: 'fresh',
                  job: {
                    orderId: 'usd:usd-rpc-1',
                    customerEmail: 'u@example.com',
                    caktoProductId: 'usd-prod-1',
                    itemIds: ['fender-ultra-2'],
                    areasState: [{ irId: 'fender-ultra-2', memberAreaId: AREA_1, status: 'pending' }],
                    prevStatus: 'processing',
                    attemptCount: 0,
                    pollCount: 0,
                    maxAttempts: 8,
                    maxPolls: 12,
                    leaseToken: '00000000-0000-4000-8000-000000000088'
                  }
                }
              };
            }
            if (env.op === 'webhook.usd.saveOutcome') {
              throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
            }
            return { ok: true, requestId: env.requestId, result: { saved: true, fencedOut: false } };
          }
        }
      }
    );
    assert.equal(resUnc.status, 503);
    assert.equal((await storeUnc.getWithMetadata('owner')).data.operations['usd-save-unc']?.state, 'uncertain');

    const store409 = makeOwnerStore('oracle-local', 5);
    const res409 = await processUsdWebhookRequest(
      new Request('https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd', {
        method: 'POST',
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      {
        secret,
        nowSeconds: nowSec,
        ownershipStore: store409,
        opId: 'usd-409-clean',
        markWake: async () => {},
        rpcClient: {
          async call() {
            throw makeRpcError('rpc_epoch_mismatch', { status: 409, noSideEffect: true, uncertain: false });
          }
        }
      }
    );
    assert.equal(res409.status, 503);
    assert.equal((await res409.json()).noSideEffect, true);
    assert.equal(Object.keys((await store409.getWithMetadata('owner')).data.operations).length, 0);
  });
});

test('create-cart-checkout BRL e USD usam RPC em oracle-local, mantêm uncertain em saveCached e usam neon-sql em failover', async () => {
  const mkReq = (url, irIds) => new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ irIds })
  });

  await withEnv({
    TB_ROUTING_MODE: 'managed',
    TB_SQL_BACKEND: 'oracle-local',
    TB_ORACLE_SERVICE_URL: undefined
  }, async () => {
    // BRL happy path
    const brlOps = [];
    const storeBrl = makeOwnerStore('oracle-local', 6);
    const resBrl = await createCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', ['fodera', 'sadowsky-m5']),
      {
        ownershipStore: storeBrl,
        opId: 'chk-brl-ok',
        getAccessToken: async () => 'tok',
        createOffer: async (_t, meta) => ({ productId: meta.parentProductId, offerId: 'o1', checkoutUrl: 'https://pay.cakto.com.br/o1' }),
        syncWebhook: async () => {},
        rpcClient: {
          async call(env) {
            brlOps.push(env.op);
            if (env.op === 'cart.find') return { ok: true, requestId: env.requestId, result: null };
            if (env.op === 'rateLimit.consume') return { ok: true, requestId: env.requestId, result: { allowed: true, count: 1, retryAfterSeconds: 600 } };
            return { ok: true, requestId: env.requestId, result: { checkout_url: 'https://pay.cakto.com.br/o1' } };
          }
        }
      }
    );
    assert.equal(resBrl.status, 200);
    assert.deepEqual(brlOps, ['cart.find', 'rateLimit.consume', 'cart.save']);
    assert.equal(Object.keys((await storeBrl.getWithMetadata('owner')).data.operations).length, 0);

    // BRL saveCached uncertain keeps opId uncertain
    const storeBrlUnc = makeOwnerStore('oracle-local', 6);
    const resBrlUnc = await createCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', ['fodera', 'sadowsky-m5']),
      {
        ownershipStore: storeBrlUnc,
        opId: 'chk-brl-save-unc',
        getAccessToken: async () => 'tok',
        createOffer: async (_t, meta) => ({ productId: meta.parentProductId, offerId: 'o2', checkoutUrl: 'https://pay.cakto.com.br/o2' }),
        syncWebhook: async () => {},
        rpcClient: {
          async call(env) {
            if (env.op === 'cart.find') return { ok: true, requestId: env.requestId, result: null };
            if (env.op === 'rateLimit.consume') return { ok: true, requestId: env.requestId, result: { allowed: true, count: 1, retryAfterSeconds: 600 } };
            throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
          }
        }
      }
    );
    assert.equal(resBrlUnc.status, 503);
    assert.equal((await storeBrlUnc.getWithMetadata('owner')).data.operations['chk-brl-save-unc']?.state, 'uncertain');

    // BRL rateLimit 409 epoch_mismatch releases opId cleanly (pre-effect)
    const storeBrl409 = makeOwnerStore('oracle-local', 6);
    const resBrl409 = await createCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', ['fodera', 'sadowsky-m5']),
      {
        ownershipStore: storeBrl409,
        opId: 'chk-brl-rl-409',
        rpcClient: {
          async call(env) {
            if (env.op === 'cart.find') return { ok: true, requestId: env.requestId, result: null };
            throw makeRpcError('rpc_epoch_mismatch', { status: 409, noSideEffect: true, uncertain: false });
          }
        }
      }
    );
    assert.equal(resBrl409.status, 503);
    assert.equal((await resBrl409.json()).noSideEffect, true);
    assert.equal(Object.keys((await storeBrl409.getWithMetadata('owner')).data.operations).length, 0);

    // USD happy path + saveCached uncertain
    const storeUsdUnc = makeOwnerStore('oracle-local', 6);
    const resUsdUnc = await createUsdCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd', ['fender-ultra-2', 'sadowsky-metroline']),
      {
        ownershipStore: storeUsdUnc,
        opId: 'chk-usd-save-unc',
        webhookId: 'wh-usd-1',
        getAccessToken: async () => 'tok',
        createOffer: async (_t, meta) => ({ productId: meta.parentProductId, offerId: 'ou1', checkoutUrl: 'https://pay.cakto.com.br/ou1' }),
        syncWebhook: async () => {},
        rpcClient: {
          async call(env) {
            if (env.op === 'cart.find') return { ok: true, requestId: env.requestId, result: null };
            if (env.op === 'rateLimit.consume') return { ok: true, requestId: env.requestId, result: { allowed: true, count: 1, retryAfterSeconds: 600 } };
            throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
          }
        }
      }
    );
    assert.equal(resUsdUnc.status, 503);
    assert.equal((await storeUsdUnc.getWithMetadata('owner')).data.operations['chk-usd-save-unc']?.state, 'uncertain');

    // Missing RPC env fails closed 503 rpc_not_configured
    const storeNoRpc = makeOwnerStore('oracle-local', 6);
    const resNoRpc = await createUsdCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd', ['fender-ultra-2', 'sadowsky-metroline']),
      { ownershipStore: storeNoRpc, opId: 'chk-usd-norpc', webhookId: 'wh-usd-1' }
    );
    assert.equal(resNoRpc.status, 503);
    assert.equal((await resNoRpc.json()).failureKind, 'rpc_not_configured');
    assert.equal(Object.keys((await storeNoRpc.getWithMetadata('owner')).data.operations).length, 0);
  });

  // Failover managed+neon uses neon-sql and ignores TB_ORACLE_SERVICE_URL
  await withEnv({
    TB_ROUTING_MODE: 'managed',
    TB_SQL_BACKEND: 'neon',
    TB_ORACLE_SERVICE_URL: undefined
  }, async () => {
    const storeNeon = makeOwnerStore('neon', 9);
    let neonCalled = false;
    const resNeon = await createCartCheckoutHandler(
      mkReq('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', ['fodera', 'sadowsky-m5']),
      {
        ownershipStore: storeNeon,
        opId: 'chk-brl-neon-fo',
        getSql: () => {
          neonCalled = true;
          return async () => [];
        },
        ensureSchema: async () => {},
        findCached: async () => ({ checkout_url: 'https://pay.cakto.com.br/neon-cached' })
      }
    );
    assert.equal(resNeon.status, 200);
    assert.equal(neonCalled, true);
    assert.match((await resNeon.json()).checkoutUrl, /neon-cached/);
  });
});

test('reconcilers BRL e USD usam RPC em claimDue e nextDue dentro do handler e propagam uncertain', async () => {
  await withEnv({
    TB_ROUTING_MODE: 'managed',
    TB_SQL_BACKEND: 'oracle-local',
    TB_ORACLE_SERVICE_URL: undefined
  }, async () => {
    const brlOps = [];
    const brlRes = await handleReconcileBrl({
      ownershipStore: makeOwnerStore('oracle-local', 8),
      wakeStore: makeWakeStore(null),
      nowMs: 1_798_000_000_000,
      rpcClient: {
        async call(env) {
          brlOps.push(env.op);
          if (env.op === 'webhook.brl.claimDue') return { ok: true, requestId: env.requestId, result: [] };
          if (env.op === 'webhook.brl.nextDue') return { ok: true, requestId: env.requestId, result: { nextDueMs: null } };
          return { ok: true, requestId: env.requestId, result: { saved: true } };
        }
      }
    });
    assert.equal(brlRes.status, 200);
    assert.deepEqual(brlOps, ['webhook.brl.claimDue', 'webhook.brl.nextDue']);

    const usdOps = [];
    const usdRes = await handleReconcileUsd({
      ownershipStore: makeOwnerStore('oracle-local', 8),
      wakeStore: makeWakeStore(null),
      nowMs: 1_798_000_000_000,
      rpcClient: {
        async call(env) {
          usdOps.push(env.op);
          if (env.op === 'webhook.usd.claimDue') return { ok: true, requestId: env.requestId, result: [] };
          if (env.op === 'webhook.usd.nextDue') return { ok: true, requestId: env.requestId, result: { nextDueMs: null } };
          return { ok: true, requestId: env.requestId, result: { saved: true } };
        }
      }
    });
    assert.equal(usdRes.status, 200);
    assert.deepEqual(usdOps, ['webhook.usd.claimDue', 'webhook.usd.nextDue']);

    // Missing RPC env returns 503 rpc_not_configured
    const missingBrl = await handleReconcileBrl({
      ownershipStore: makeOwnerStore('oracle-local', 8),
      wakeStore: makeWakeStore(null)
    });
    assert.equal(missingBrl.status, 503);
    assert.equal((await missingBrl.json()).failureKind, 'rpc_not_configured');

    // Uncertain error in reconcile saveOutcome propagates uncertain: true
    const uncBrl = await reconcileBrlDeliveries({
      routingMode: 'managed',
      backend: 'oracle-local',
      epoch: 8,
      nowMs: 1_798_000_000_000,
      getAccessToken: async () => 'tok',
      fetchOrder: async (_t, id) => ({ id, status: 'paid', customer: { email: 'a@b.com' } }),
      checkEnrollment: async () => ({ found: true, status: 'active' }),
      checkInvitation: async () => ({ found: false }),
      saveLegacyLicense: null,
      sendGa4: null,
      rpcClient: {
        async call(env) {
          if (env.op === 'webhook.brl.claimDue') {
            return {
              ok: true,
              requestId: env.requestId,
              result: [{
                orderId: 'brl:r-unc',
                rawOrderId: 'r-unc',
                customerEmail: 'a@b.com',
                itemIds: ['sadowsky-metroline'],
                areasState: [{ irId: 'sadowsky-metroline', memberAreaId: AREA_1, status: 'pending' }],
                prevStatus: 'pending_retry',
                orderVerifiedPaid: true,
                ga4Skipped: true,
                legacyLicenseSkipped: true,
                leaseToken: '00000000-0000-4000-8000-000000000077'
              }]
            };
          }
          if (env.op === 'webhook.brl.saveOutcome') {
            throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
          }
          return { ok: true, requestId: env.requestId, result: { saved: true, fencedOut: false } };
        }
      }
    });
    assert.equal(uncBrl.uncertain, true);

    const uncUsd = await reconcileUsdDeliveries({
      routingMode: 'managed',
      backend: 'oracle-local',
      epoch: 8,
      nowMs: 1_798_000_000_000,
      getAccessToken: async () => 'tok',
      checkEnrollment: async () => ({ found: true, status: 'active' }),
      checkInvitation: async () => ({ found: false }),
      rpcClient: {
        async call(env) {
          if (env.op === 'webhook.usd.claimDue') {
            return {
              ok: true,
              requestId: env.requestId,
              result: [{
                orderId: 'usd:r-unc',
                customerEmail: 'a@b.com',
                itemIds: ['fender-ultra-2'],
                areasState: [{ irId: 'fender-ultra-2', memberAreaId: AREA_1, status: 'pending' }],
                prevStatus: 'pending_retry',
                leaseToken: '00000000-0000-4000-8000-000000000066'
              }]
            };
          }
          if (env.op === 'webhook.usd.saveOutcome') {
            throw makeRpcError('rpc_transport_uncertain', { uncertain: true });
          }
          return { ok: true, requestId: env.requestId, result: { saved: true, fencedOut: false } };
        }
      }
    });
    assert.equal(uncUsd.uncertain, true);
  });
});

test('Final Polish B: checkRateLimit relança 401/409/503/uncertain e resolveDeliveryAdapter bloqueia mock parcial sem getSql em managed oracle-local', async () => {
  for (const injectedErr of [
    makeRpcError('rpc_invalid_signature', { status: 401, noSideEffect: true, uncertain: false }),
    makeRpcError('rpc_request_in_flight', { status: 409, noSideEffect: false, uncertain: true }),
    makeRpcError('rpc_epoch_unavailable', { status: 503, noSideEffect: false, uncertain: true }),
    makeRpcError('rpc_transport_uncertain', { uncertain: true })
  ]) {
    const adp = createDeliveryBackendAdapter({
      mode: 'managed',
      backend: 'oracle-local',
      epoch: 2,
      rpcClient: { call: async () => { throw injectedErr; } }
    });
    await assert.rejects(
      () => adp.checkRateLimit({ bucket: 'checkout-brl', ip: '1.2.3.4', failClosed: false }),
      (err) => err === injectedErr
    );
  }

  // Mock parcial sem getSql nem rpcClient em managed+oracle-local NÃO deve cair em null/getSqlClient()
  assert.throws(
    () => resolveDeliveryAdapter({
      deps: { saveOutcome: async () => ({ saved: true }) },
      mode: 'managed',
      backend: 'oracle-local',
      epoch: 2,
      hasInjectedSqlMocks: true,
      getSql: () => { throw new Error('must not call getSql'); }
    }),
    (err) => err?.code === 'rpc_not_configured' || /rpc_not_configured|Oracle RPC/i.test(err?.message || '')
  );
});
