import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMemoryOwnershipStore,
  withOwnedDeliveryOperation,
  beginNeonFailover,
  completeNeonFailover,
  beginOracleFailback,
  completeOracleFailback
} from '../netlify/functions/lib/ownership-controller.mjs';
import { createFileJournalStore, verifyAndDecryptJournal } from '../netlify/functions/lib/encrypted-journal.mjs';
import { createPersistentRpcIdempotencyStore } from '../netlify/functions/lib/oracle-rpc-idempotency-store.mjs';
import { createOracleRpcHandlers } from '../netlify/functions/lib/oracle-rpc-handlers.mjs';
import { createOracleRpcServer } from '../netlify/functions/lib/oracle-rpc-server.mjs';
import { createOracleRpcClient } from '../netlify/functions/lib/oracle-rpc-client.mjs';
import { createDeliveryBackendAdapter } from '../netlify/functions/lib/delivery-backend-adapter.mjs';
import { handleCaktoWebhookRequest } from '../netlify/functions/cakto-webhook.js';
import { processUsdWebhookRequest } from '../netlify/functions/cakto-webhook-usd.js';
import { createCartCheckoutHandler } from '../netlify/functions/create-cart-checkout.mjs';
import { createUsdCartCheckoutHandler } from '../netlify/functions/create-cart-checkout-usd.mjs';
import { handleReconcileBrl } from '../netlify/functions/reconcile-brl-deliveries.mjs';
import { handleReconcileUsd } from '../netlify/functions/reconcile-usd-deliveries.mjs';
import { buildDaemonConfig, createDaemonRuntime } from '../tools/oracle-rpc-daemon.mjs';

function makeSignedWebhook(secret, stamp, payloadObj) {
  const body = JSON.stringify(payloadObj);
  const sig = 'v1=' + crypto.createHmac('sha256', secret).update(`${stamp}.${body}`).digest('hex');
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'x-cakto-timestamp': String(stamp),
      'x-cakto-signature': sig
    }
  };
}

function makeMemoryWakeStore() {
  const map = new Map();
  let seq = 0;
  return {
    async getWithMetadata(k) {
      const rec = map.get(k);
      return rec ? { data: structuredClone(rec.data), etag: rec.etag } : null;
    },
    async setJSON(k, v, opts = {}) {
      const cur = map.get(k);
      if (opts.onlyIfNew && cur) return { modified: false };
      if (opts.onlyIfMatch && (!cur || cur.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = String(++seq);
      map.set(k, { data: structuredClone(v), etag });
      return { modified: true, etag };
    }
  };
}

function makeFakeOracleDb() {
  const carts = new Map();
  const rateLimits = new Map();
  const brlJobs = new Map();
  const usdJobs = new Map();
  const legacyOrders = new Map();
  const buyers = new Map();
  return {
    carts,
    rateLimits,
    brlJobs,
    usdJobs,
    legacyOrders,
    buyers,
    dbModule: {
      findCachedCheckout: async (_sql, cartKey, priceCents) => carts.get(`${cartKey}:${priceCents}`) || null,
      saveCachedCheckout: async (_sql, rec) => {
        const key = `${rec.cartKey}:${rec.priceCents}`;
        const existing = carts.get(key);
        if (existing) return existing;
        const row = {
          cart_key: rec.cartKey,
          price_cents: rec.priceCents,
          cakto_product_id: rec.caktoProductId,
          cakto_offer_id: rec.caktoOfferId || null,
          checkout_url: rec.checkoutUrl,
          item_ids: rec.itemIds
        };
        carts.set(key, row);
        return row;
      },
      findOrderItemsByOfferId: async (_sql, offerId) => {
        for (const r of carts.values()) {
          if (r.cakto_offer_id === offerId) return r.item_ids;
        }
        return [];
      },
      findOrderItemsByProductId: async (_sql, prodId) => {
        for (const r of carts.values()) {
          if (r.cakto_product_id === prodId) return r.item_ids;
        }
        return [];
      },
      claimWebhookOrder: async (_sql, rec) => {
        if (legacyOrders.has(rec.orderId)) return false;
        legacyOrders.set(rec.orderId, { ...rec, enrollment_status: null, ga4_sent: false });
        return true;
      },
      markWebhookOrderResult: async (_sql, orderId, res) => {
        const cur = legacyOrders.get(orderId) || { orderId };
        legacyOrders.set(orderId, { ...cur, enrollment_status: res.enrollmentStatus, ga4_sent: Boolean(res.ga4Sent) });
      },
      upsertBuyerDirectoryRecord: async (_sql, rec) => {
        buyers.set(rec.orderId, { ...rec });
      }
    },
    rateLimitModule: {
      consumeRateLimit: async (_sql, { bucket, ip }) => {
        const key = `${bucket}:${ip}`;
        const count = (rateLimits.get(key) || 0) + 1;
        rateLimits.set(key, count);
        return { allowed: count <= 15, count, retryAfterSeconds: 600 };
      }
    },
    brlStore: {
      claimBrlJobForWebhook: async (_sql, args) => {
        const existing = brlJobs.get(args.orderId);
        if (existing) {
          if (existing.overallStatus === 'enrolled_v3') return { action: 'duplicate', status: 'enrolled_v3' };
          if (existing.overallStatus === 'processing') return { action: 'in_progress', status: 'processing' };
          const next = { ...existing, leaseToken: crypto.randomUUID(), prevStatus: existing.overallStatus, overallStatus: 'processing' };
          brlJobs.set(args.orderId, next);
          return { action: 'resume', job: structuredClone(next) };
        }
        const job = {
          orderId: args.orderId,
          rawOrderId: args.rawOrderId,
          customerEmail: args.customerEmail,
          caktoProductId: args.caktoProductId,
          itemIds: args.itemIds,
          areasState: args.areas.map((a) => ({ irId: a.irId, memberAreaId: a.memberAreaId, status: 'pending', inviteSent: false, postDispatchedAt: null })),
          prevStatus: 'processing',
          overallStatus: 'processing',
          orderVerifiedPaid: Boolean(args.orderVerifiedPaid),
          ga4Sent: false,
          ga4Skipped: false,
          legacyLicenseSent: false,
          legacyLicenseSkipped: false,
          sideEffectsAttempts: 0,
          attemptCount: 0,
          pollCount: 0,
          maxAttempts: 8,
          maxPolls: 12,
          leaseToken: crypto.randomUUID()
        };
        brlJobs.set(args.orderId, job);
        return { action: 'fresh', job: structuredClone(job) };
      },
      checkpointBrlAreasState: async (_sql, { orderId, leaseToken, areasState }) => {
        const j = brlJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { saved: false, fencedOut: true };
        j.areasState = areasState;
        return { saved: true, fencedOut: false };
      },
      markBrlOrderVerifiedPaid: async (_sql, { orderId, leaseToken }) => {
        const j = brlJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { saved: false, fencedOut: true };
        j.orderVerifiedPaid = true;
        return { saved: true, fencedOut: false };
      },
      updateBrlJobCustomerEmail: async (_sql, { orderId, leaseToken, customerEmail }) => {
        const j = brlJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { saved: false, fencedOut: true };
        j.customerEmail = customerEmail;
        return { saved: true, fencedOut: false };
      },
      getBrlJobSideEffectState: async (_sql, { orderId, leaseToken }) => {
        const j = brlJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { found: false, fencedOut: true };
        return { found: true, fencedOut: false, ga4Sent: j.ga4Sent, ga4Skipped: j.ga4Skipped, legacyLicenseSent: j.legacyLicenseSent, legacyLicenseSkipped: j.legacyLicenseSkipped };
      },
      markBrlSideEffects: async (_sql, { orderId, leaseToken, ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped }) => {
        const j = brlJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { saved: false, fencedOut: true };
        j.ga4Sent = j.ga4Sent || Boolean(ga4Sent);
        j.ga4Skipped = j.ga4Skipped || Boolean(ga4Skipped);
        j.legacyLicenseSent = j.legacyLicenseSent || Boolean(legacyLicenseSent);
        j.legacyLicenseSkipped = j.legacyLicenseSkipped || Boolean(legacyLicenseSkipped);
        return { saved: true, fencedOut: false };
      },
      saveBrlJobOutcome: async (_sql, out) => {
        const j = brlJobs.get(out.orderId);
        if (!j || j.leaseToken !== out.leaseToken) return { saved: false, fencedOut: true };
        j.areasState = out.areasState;
        j.overallStatus = out.overallStatus;
        j.attemptCount = out.attemptCount;
        j.pollCount = out.pollCount;
        j.nextRetryAt = out.nextRetryAt;
        j.lastError = out.lastError;
        j.ga4Sent = j.ga4Sent || Boolean(out.ga4Sent);
        j.ga4Skipped = j.ga4Skipped || Boolean(out.ga4Skipped);
        j.legacyLicenseSent = j.legacyLicenseSent || Boolean(out.legacyLicenseSent);
        j.legacyLicenseSkipped = j.legacyLicenseSkipped || Boolean(out.legacyLicenseSkipped);
        j.sideEffectsAttempts = out.sideEffectsAttempts || j.sideEffectsAttempts;
        j.sideEffectsNextRetryAt = out.sideEffectsNextRetryAt ?? null;
        j.leaseToken = null;
        return { saved: true, fencedOut: false };
      },
      mirrorLegacyBrlOrderSummary: async (_sql, rec) => {
        legacyOrders.set(rec.rawOrderId, { orderId: rec.rawOrderId, enrollment_status: { status: rec.outcome?.overallStatus }, ga4_sent: Boolean(rec.ga4Sent) });
      },
      claimDueBrlJobsForReconcile: async () => {
        const due = [];
        for (const j of brlJobs.values()) {
          if (['pending_retry', 'partial_error', 'failed', 'invited_pending'].includes(j.overallStatus)) {
            j.prevStatus = j.overallStatus;
            j.overallStatus = 'processing';
            j.leaseToken = crypto.randomUUID();
            due.push(structuredClone(j));
          }
        }
        return due;
      }
    },
    usdStore: {
      claimJobForWebhook: async (_sql, args) => {
        const existing = usdJobs.get(args.orderId);
        if (existing) {
          if (existing.overallStatus === 'enrolled_v3') return { action: 'duplicate', status: 'enrolled_v3' };
          if (existing.overallStatus === 'processing') return { action: 'in_progress', status: 'processing' };
          const next = { ...existing, leaseToken: crypto.randomUUID(), prevStatus: existing.overallStatus, overallStatus: 'processing' };
          usdJobs.set(args.orderId, next);
          return { action: 'resume', job: structuredClone(next) };
        }
        const job = {
          orderId: args.orderId,
          customerEmail: args.customerEmail,
          caktoProductId: args.caktoProductId,
          itemIds: args.itemIds,
          areasState: args.areas.map((a) => ({ irId: a.irId, memberAreaId: a.memberAreaId, status: 'pending', inviteSent: false, postDispatchedAt: null })),
          prevStatus: 'processing',
          overallStatus: 'processing',
          attemptCount: 0,
          pollCount: 0,
          maxAttempts: 8,
          maxPolls: 12,
          leaseToken: crypto.randomUUID()
        };
        usdJobs.set(args.orderId, job);
        return { action: 'fresh', job: structuredClone(job) };
      },
      checkpointAreasState: async (_sql, { orderId, leaseToken, areasState }) => {
        const j = usdJobs.get(orderId);
        if (!j || j.leaseToken !== leaseToken) return { saved: false, fencedOut: true };
        j.areasState = areasState;
        return { saved: true, fencedOut: false };
      },
      saveJobOutcome: async (_sql, out) => {
        const j = usdJobs.get(out.orderId);
        if (!j || j.leaseToken !== out.leaseToken) return { saved: false, fencedOut: true };
        j.areasState = out.areasState;
        j.overallStatus = out.overallStatus;
        j.attemptCount = out.attemptCount;
        j.pollCount = out.pollCount;
        j.nextRetryAt = out.nextRetryAt;
        j.lastError = out.lastError;
        j.leaseToken = null;
        return { saved: true, fencedOut: false };
      },
      mirrorLegacyOrderSummary: async (_sql, rec) => {
        legacyOrders.set(rec.orderId, { orderId: rec.orderId, enrollment_status: { status: rec.outcome?.overallStatus }, ga4_sent: false });
      },
      claimDueJobsForReconcile: async () => {
        const due = [];
        for (const j of usdJobs.values()) {
          if (['pending_retry', 'partial_error', 'failed', 'invited_pending'].includes(j.overallStatus)) {
            j.prevStatus = j.overallStatus;
            j.overallStatus = 'processing';
            j.leaseToken = crypto.randomUUID();
            due.push(structuredClone(j));
          }
        }
        return due;
      }
    },
    nextDueModule: {
      nextBrlDeliveryDue: async () => {
        const hasPending = [...brlJobs.values()].some((j) => ['pending_retry', 'partial_error', 'failed', 'invited_pending'].includes(j.overallStatus));
        return hasPending ? Date.now() - 1000 : null;
      },
      nextUsdDeliveryDue: async () => {
        const hasPending = [...usdJobs.values()].some((j) => ['pending_retry', 'partial_error', 'failed', 'invited_pending'].includes(j.overallStatus));
        return hasPending ? Date.now() - 1000 : null;
      }
    }
  };
}

test('E2E HTTP assinado: checkouts, webhooks BRL/USD, reconcilers, journal cifrado, zero Neon, queda incerta, failover e failback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-e2e-'));
  const journalPath = path.join(tmpDir, 'journal.ndjson');
  const idemPath = path.join(tmpDir, 'rpc-idempotency.ndjson');
  const journalKey = crypto.randomBytes(32);
  const rpcSecret = crypto.randomBytes(32).toString('hex');
  const whSecretBrl = 'brl-wh-secret-test';
  const whSecretUsd = 'usd-wh-secret-test';
  const fakeDb = makeFakeOracleDb();
  const journalStore = createFileJournalStore(journalPath);
  const idemStore = createPersistentRpcIdempotencyStore({ filePath: idemPath });
  const ownerStore = createMemoryOwnershipStore({
    version: 1,
    epoch: 1,
    status: 'active',
    backend: 'oracle-local',
    operations: {}
  });
  const wakeStore = makeMemoryWakeStore();
  let neonSqlCalls = 0;
  let serverEpoch = 1;
  const serverOpsSeen = [];
  const rpcLogs = [];

  const handlers = createOracleRpcHandlers({
    sql: async () => { throw new Error('unexpected direct SQL'); },
    journalStore,
    journalKey,
    journalKeyId: 'k1',
    requireJournal: true,
    dbModule: fakeDb.dbModule,
    brlStore: fakeDb.brlStore,
    usdStore: fakeDb.usdStore,
    rateLimitModule: fakeDb.rateLimitModule,
    nextDueModule: fakeDb.nextDueModule,
    logger: (ev) => rpcLogs.push(ev)
  });

  const wrappedHandlers = Object.fromEntries(
    Object.entries(handlers).map(([op, fn]) => [
      op,
      async (ctx) => {
        serverOpsSeen.push({ op, epoch: ctx.epoch, market: ctx.market });
        return fn(ctx);
      }
    ])
  );

  const server = createOracleRpcServer({
    handlers: wrappedHandlers,
    keysById: { 'netlify-v1': rpcSecret },
    getOwnershipEpoch: () => serverEpoch,
    idempotencyCache: idemStore,
    logger: (ev) => rpcLogs.push(ev)
  });

  let rpcClient;
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    rpcClient = createOracleRpcClient({
      baseUrl: `http://127.0.0.1:${port}`,
      keyId: 'netlify-v1',
      secret: rpcSecret,
      allowInsecureLoopbackForTest: true
    });
    const forbiddenNeonGetSql = () => {
      neonSqlCalls += 1;
      throw new Error('Neon SQL MUST NOT be called while Oracle is active');
    };
    const withOwnership = (opts) => withOwnedDeliveryOperation({ ...opts, store: ownerStore });
    const now = Date.now();
    const stamp = Math.floor(now / 1000);

    // 1. Dynamic checkouts BRL & USD traverse real signed HTTP RPC and write encrypted journal
    const brlCo = await createCartCheckoutHandler(
      new Request('https://example.test/api/co-brl', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ irIds: ['fodera', 'sadowsky-m5'] })
      }),
      {
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        getAccessToken: async () => 'fake-tok-brl',
        createOffer: async () => ({ productId: 'prod-brl', offerId: 'offBRL1', checkoutUrl: 'https://pay.cakto.com.br/offBRL1' }),
        syncWebhook: async () => ({ updated: true })
      }
    );
    assert.equal(brlCo.status, 200);
    assert.equal((await brlCo.json()).checkoutUrl, 'https://pay.cakto.com.br/offBRL1');

    const usdCo = await createUsdCartCheckoutHandler(
      new Request('https://example.test/api/co-usd', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ irIds: ['fodera', 'sadowsky-m5'] })
      }),
      {
        routingMode: 'managed',
        backend: 'oracle-local',
        webhookId: 'wh-usd-1',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        getAccessToken: async () => 'fake-tok-usd',
        createOffer: async () => ({ productId: 'prod-usd', offerId: 'offUSD1', checkoutUrl: 'https://pay.cakto.com.br/offUSD1' }),
        syncWebhook: async () => ({ updated: true })
      }
    );
    assert.equal(usdCo.status, 200);
    assert.equal((await usdCo.json()).checkoutUrl, 'https://pay.cakto.com.br/offUSD1');

    // 2. Webhooks BRL & USD: one completes, duplicate does NOT re-import
    let brlImports = 0;
    const brlWhPayload = {
      event: 'purchase_approved',
      data: { id: 'brl-ord-1', status: 'paid', customer: { email: 'buyer-brl@example.invalid' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl' } }
    };
    const brlSigned = makeSignedWebhook(whSecretBrl, stamp, brlWhPayload);
    const brlWhRes = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned.headers, body: brlSigned.body }),
      {
        secret: whSecretBrl,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async () => true,
        getAccessToken: async () => 'tok-brl',
        fetchOrder: async () => ({ id: 'brl-ord-1', status: 'paid', customer: { email: 'buyer-brl@example.invalid', phone: '11999990000' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl', name: 'Kit' } }),
        importEmail: async () => { brlImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-1' }; },
        checkEnrollment: async () => ({ enrolled: false }),
        checkInvitation: async () => null,
        saveLegacyLicense: async () => ({ ok: true }),
        sendGa4: async () => ({ ok: true, status: 204 })
      }
    );
    assert.equal(brlWhRes.status, 200);
    assert.equal(brlImports, 2);

    // Duplicate webhook MUST return duplicate without calling importEmail again
    const brlDupRes = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned.headers, body: brlSigned.body }),
      {
        secret: whSecretBrl,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async () => true,
        getAccessToken: async () => 'tok-brl',
        importEmail: async () => { throw new Error('MUST NOT re-import completed order'); }
      }
    );
    assert.equal(brlDupRes.status, 200);
    assert.equal((await brlDupRes.json()).duplicate, true);

    // USD webhook fails Cakto transiently -> persisted as pending_retry on Oracle via RPC
    const usdWhPayload = {
      event: 'purchase_approved',
      data: { id: 'usd-ord-1', status: 'paid', customer: { email: 'buyer-usd@example.invalid' }, offer: { id: 'offUSD1' }, product: { id: 'prod-usd' } }
    };
    const usdSigned = makeSignedWebhook(whSecretUsd, stamp, usdWhPayload);
    const usdWhRes = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd', { method: 'POST', headers: usdSigned.headers, body: usdSigned.body }),
      {
        secret: whSecretUsd,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async () => true,
        getAccessToken: async () => { throw Object.assign(new Error('cakto 503'), { status: 503 }); }
      }
    );
    assert.equal(usdWhRes.status, 500);
    assert.ok(['pending_retry', 'failed'].includes(fakeDb.usdJobs.get('usd:usd-ord-1').overallStatus));
    assert.deepEqual(
      rpcLogs.filter((l) => l.op?.endsWith('.mirrorLegacy') && l.status !== 200),
      [],
      'mirrorLegacy RPC must succeed without 4xx/5xx'
    );

    // 3. Reconciler USD traverses real signed HTTP RPC and completes pending job
    let usdReconcileImports = 0;
    const recUsdRes = await handleReconcileUsd({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ownerStore,
      wakeStore,
      wakeUrl: 'https://oracle.example.invalid',
      rpcClient,
      getSql: forbiddenNeonGetSql,
      getAccessToken: async () => 'tok-usd',
      checkEnrollment: async () => ({ enrolled: false }),
      checkInvitation: async () => null,
      importEmail: async () => { usdReconcileImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-usd-1' }; }
    });
    assert.equal(recUsdRes.status, 200);
    assert.equal(usdReconcileImports >= 1, true);
    assert.equal(fakeDb.usdJobs.get('usd:usd-ord-1').overallStatus, 'enrolled_v3');

    // 4. Zero Neon queries while Oracle was active and EVERY mirrorLegacy RPC succeeded (no DAG false positive!)
    assert.equal(neonSqlCalls, 0);
    assert.ok(serverOpsSeen.some((x) => x.op === 'webhook.brl.mirrorLegacy'));
    assert.ok(serverOpsSeen.some((x) => x.op === 'webhook.usd.mirrorLegacy'));
    assert.deepEqual(
      rpcLogs.filter((l) => l.op?.endsWith('.mirrorLegacy') && l.status !== 200),
      []
    );

    // 5. Verify encrypted journal captured all real mutations cleanly
    const entries = await journalStore.listEntries();
    assert.ok(entries.length >= 6);
    const verified = verifyAndDecryptJournal({ entries, keysById: { k1: journalKey } });
    assert.equal(verified.ok, true);
    const opTypes = new Set(verified.records.map((r) => r.opType));
    assert.ok(opTypes.has('cart_checkout_saved'));
    assert.ok(opTypes.has('webhook_claimed'));
    assert.ok(opTypes.has('webhook_outcome'));
    assert.ok(opTypes.has('buyer_directory_upsert'));
    assert.ok(opTypes.has('side_effect_recorded'));

    // 6. Verify RPC logs contain zero customer email PII
    const logBlob = JSON.stringify(rpcLogs);
    assert.doesNotMatch(logBlob, /buyer-brl@example\.invalid|buyer-usd@example\.invalid|11999990000/);

    // 7. Uncertain transport failure during checkout saveCached MUST lock op as uncertain (NO Neon fallback)
    const brokenSaveClient = {
      async call(req) {
        if (req.op === 'cart.save') {
          const err = new Error('rpc_transport_uncertain');
          err.uncertain = true;
          err.noSideEffect = false;
          throw err;
        }
        return rpcClient.call(req);
      }
    };
    const uncertainCo = await createCartCheckoutHandler(
      new Request('https://example.test/api/co-unc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ irIds: ['fender-1978', 'lakland-ss44-75'] })
      }),
      {
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient: brokenSaveClient,
        getSql: forbiddenNeonGetSql,
        getAccessToken: async () => 'fake-tok-brl',
        createOffer: async () => ({ productId: 'prod-brl-2', offerId: 'offBRL2', checkoutUrl: 'https://pay.cakto.com.br/offBRL2' }),
        syncWebhook: async () => ({ updated: true })
      }
    );
    assert.equal(uncertainCo.status, 503);
    assert.equal((await uncertainCo.json()).skipped, 'ownership_uncertain');
    assert.equal(neonSqlCalls, 0);
    const opsAfterUncertain = (await ownerStore.getWithMetadata('owner')).data.operations;
    assert.equal(Object.keys(opsAfterUncertain).length, 1);
    const [uncertainOpId, uncertainOp] = Object.entries(opsAfterUncertain)[0];
    assert.equal(uncertainOp.state, 'uncertain');

    // Reconcile uncertain op manually -> failover -> neon -> failback -> oracle-local
    const curState = await ownerStore.getWithMetadata('owner');
    const opsClean = { ...curState.data.operations };
    delete opsClean[uncertainOpId];
    const cleanState = { ...curState.data, operations: opsClean };
    const switching = beginNeonFailover(cleanState, {
      pending: true,
      now,
      checks: [
        { id: 'u1', status: 'unreachable', at: now - 65000 },
        { id: 'u2', status: 'unreachable', at: now - 32000 },
        { id: 'u3', status: 'unreachable', at: now }
      ]
    });
    const neonActive = completeNeonFailover(switching, {
      epoch: 1, sourceFenced: true, restored: true, reconciled: true, checkpointDigest: 'c'.repeat(64), now: now + 60000
    });
    await ownerStore.setJSON('owner', neonActive, { onlyIfMatch: curState.etag });
    serverEpoch = 2;

    // Stale epoch 1 RPC call rejected with 409 epoch_mismatch & noSideEffect
    await assert.rejects(
      rpcClient.call({ op: 'health.ping', epoch: 1, market: 'shared', params: {} }),
      (err) => err.status === 409 && err.noSideEffect === true && err.uncertain === false
    );

    // Oracle-local reconciler now returns standby without calling RPC
    const opsBeforeStandby = serverOpsSeen.length;
    const oracleStandby = await handleReconcileBrl({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ownerStore,
      rpcClient,
      getSql: forbiddenNeonGetSql
    });
    assert.equal(oracleStandby.status, 200);
    assert.equal((await oracleStandby.json()).skipped, 'standby');
    assert.equal(serverOpsSeen.length, opsBeforeStandby);

    // Neon standby now owns epoch 2 -> uses neon-sql (NOT Oracle RPC!)
    let neonUsed = 0;
    const neonReconcile = await handleReconcileBrl({
      routingMode: 'managed',
      backend: 'neon',
      ownershipStore: ownerStore,
      wakeStore,
      wakeUrl: 'postgresql://fake@neon.example.invalid/db',
      rpcClient: { call: async () => { throw new Error('Must NOT call Oracle RPC when Neon owns epoch 2'); } },
      getSql: () => { neonUsed += 1; return async () => []; },
      ensureSchema: async () => {},
      claimDueJobs: async () => []
    });
    assert.equal(neonReconcile.status, 200);
    assert.equal(neonUsed >= 1, true);

    // Failback neon (epoch 2) -> oracle-local (epoch 3)
    const curNeon = await ownerStore.getWithMetadata('owner');
    const fbStart = beginOracleFailback(curNeon.data, {
      oracleHealthy: true,
      now: now + 180000,
      checks: [
        { id: 'r1', status: 'reachable', at: now + 115000 },
        { id: 'r2', status: 'reachable', at: now + 148000 },
        { id: 'r3', status: 'reachable', at: now + 180000 }
      ]
    });
    const oracleBack = completeOracleFailback(fbStart, {
      epoch: 2, sourceFenced: true, restored: true, reconciled: true, deltaSynced: true, checkpointDigest: 'd'.repeat(64), now: now + 240000
    });
    await ownerStore.setJSON('owner', oracleBack, { onlyIfMatch: curNeon.etag });
    serverEpoch = 3;

    const pingBack = await rpcClient.call({ op: 'health.ping', epoch: 3, market: 'shared', params: {} });
    assert.equal(pingBack.result.ok, true);

    // 8. Persistent idempotency survives daemon store restart (replay without double-execution)
    const restartReqId = 'req-persist-e2e-1';
    const firstPersist = await rpcClient.call({
      op: 'cart.find', requestId: restartReqId, epoch: 3, market: 'brl', params: { cartKey: 'fodera+sadowsky-m5', priceCents: 12640 }
    });
    assert.equal(firstPersist.ok, true);
    idemStore.close();

    let replayExecCount = 0;
    const reloadedIdem = createPersistentRpcIdempotencyStore({ filePath: idemPath });
    const server2 = createOracleRpcServer({
      handlers: {
        'cart.find': async () => { replayExecCount += 1; return { shouldNotRun: true }; }
      },
      keysById: { 'netlify-v1': rpcSecret },
      getOwnershipEpoch: () => 3,
      idempotencyCache: reloadedIdem
    });
    try {
      await new Promise((r) => server2.listen(0, '127.0.0.1', r));
      const client2 = createOracleRpcClient({
        baseUrl: `http://127.0.0.1:${server2.address().port}`,
        keyId: 'netlify-v1',
        secret: rpcSecret,
        allowInsecureLoopbackForTest: true
      });
      const replayed = await client2.call({
        op: 'cart.find', requestId: restartReqId, epoch: 3, market: 'brl', params: { cartKey: 'fodera+sadowsky-m5', priceCents: 12640 }
      });
      assert.equal(replayed.ok, true);
      assert.equal(replayExecCount, 0);
    } finally {
      await new Promise((r) => server2.close(r));
      reloadedIdem.close();
    }

    // 9. Adapter refuses accidental missing RPC config with explicit error (no loopback/Neon fallback)
    assert.throws(
      () => createDeliveryBackendAdapter({
        mode: 'managed',
        backend: 'oracle-local',
        epoch: 3,
        getEnvFn: () => ''
      }),
      (err) => err?.code === 'rpc_not_configured' && err?.noSideEffect === true
    );
  } finally {
    await new Promise((r) => server.close(r));
    idemStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('oracle-rpc-daemon buildDaemonConfig + createDaemonRuntime boots on loopback and rejects 0.0.0.0', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-daemon-'));
  const epochFile = path.join(tmpDir, 'owner.json');
  fs.writeFileSync(epochFile, JSON.stringify({ version: 1, epoch: 1, status: 'active', backend: 'oracle-local' }), { mode: 0o600 });
  const envBase = {
    TB_ORACLE_PG_URL: 'postgresql://app:fake@127.0.0.1:5432/tb',
    TB_ORACLE_RPC_PORT: '8787',
    TB_ORACLE_RPC_KEYS_JSON: JSON.stringify({ 'netlify-v1': 's'.repeat(32) }),
    TB_JOURNAL_KEY_B64: crypto.randomBytes(32).toString('base64'),
    TB_STATE_DIR: tmpDir,
    TB_ORACLE_EPOCH_SOURCE: 'file',
    TB_OWNERSHIP_EPOCH_FILE: epochFile
  };
  assert.throws(
    () => buildDaemonConfig({ ...envBase, TB_ORACLE_RPC_HOST: '0.0.0.0' }),
    /loopback/i
  );

  const cfg = buildDaemonConfig(envBase);
  const runtime = await createDaemonRuntime(cfg, {
    getSqlClientFn: () => (async () => []),
    ensureCartSchemaFn: async () => {},
    ensureBrlDeliverySchemaFn: async () => {},
    ensureUsdDeliverySchemaFn: async () => {},
    closeSqlClientFn: async () => {},
    port: 0
  });
  try {
    const addr = await runtime.start();
    const health = await fetch(`http://127.0.0.1:${addr.port}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, backend: 'oracle-local' });
  } finally {
    await runtime.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
