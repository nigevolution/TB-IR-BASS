import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOciRecoveryStore } from '../netlify/functions/lib/oci-recovery-store.mjs';
import { createBlobJournalStore, verifyAndDecryptJournal } from '../netlify/functions/lib/encrypted-journal.mjs';
import { createPersistentRpcIdempotencyStore } from '../netlify/functions/lib/oracle-rpc-idempotency-store.mjs';
import { createOracleRpcHandlers } from '../netlify/functions/lib/oracle-rpc-handlers.mjs';
import { createOracleRpcServer } from '../netlify/functions/lib/oracle-rpc-server.mjs';
import { createOracleRpcClient } from '../netlify/functions/lib/oracle-rpc-client.mjs';
import { createDeliveryBackendAdapter } from '../netlify/functions/lib/delivery-backend-adapter.mjs';
import { readOwnershipState, withOwnedDeliveryOperation } from '../netlify/functions/lib/ownership-controller.mjs';
import { markDeliveryWake } from '../netlify/functions/lib/delivery-wake-gate.mjs';
import { createCartCheckoutHandler } from '../netlify/functions/create-cart-checkout.mjs';
import { createUsdCartCheckoutHandler } from '../netlify/functions/create-cart-checkout-usd.mjs';
import { handleCaktoWebhookRequest } from '../netlify/functions/cakto-webhook.js';
import { processUsdWebhookRequest } from '../netlify/functions/cakto-webhook-usd.js';
import { handleReconcileBrl } from '../netlify/functions/reconcile-brl-deliveries.mjs';
import { handleReconcileUsd } from '../netlify/functions/reconcile-usd-deliveries.mjs';
import verifyBuyer from '../netlify/functions/verify-buyer.mjs';
import { createShortLinkHandler } from '../netlify/functions/l.mjs';
import { createVaultHandler } from '../netlify/functions/vault.mjs';
import { createMpWebhookHandler } from '../netlify/functions/mp_webhook.js';
import {
  bootstrapOwnership,
  inspectOwnership,
  transitionFailoverToNeon,
  finalizeFailoverToNeon,
  transitionFailbackToOracle,
  finalizeFailbackToOracle,
  reconcileUncertainOperation
} from '../tools/failover-ctl.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_OCI_URL = 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/fake-par-token-e2e/n/fake-ns/b/tb-bass-ir-recovery-private/o/';

function createMemoryOciHarness({ pageSize = 3 } = {}) {
  const objects = new Map();
  let seq = 0;
  let deleteAttempts = 0;
  let listPagesServed = 0;

  const fetchFn = async (target, init = {}) => {
    const u = new URL(target);
    assert.equal(u.hostname, 'objectstorage.sa-saopaulo-1.oraclecloud.com');
    assert.equal(init.redirect, 'error');
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'DELETE') {
      deleteAttempts += 1;
      return new Response(JSON.stringify({ code: 'MethodNotAllowed' }), { status: 405 });
    }
    if (u.searchParams.has('prefix')) {
      const prefix = u.searchParams.get('prefix');
      const start = u.searchParams.get('start');
      const allKeys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const filtered = start ? allKeys.filter((k) => k >= start) : allKeys;
      const slice = filtered.slice(0, pageSize);
      const nextStartWith = filtered.length > pageSize ? filtered[pageSize] : null;
      listPagesServed += 1;
      return new Response(JSON.stringify({
        objects: slice.map((name) => ({ name })),
        ...(nextStartWith ? { nextStartWith } : {})
      }), { status: 200 });
    }
    const key = decodeURIComponent(u.pathname.split('/o/')[1] || '');
    if (method === 'PUT') {
      const headers = new Headers(init.headers);
      const prev = objects.get(key) || null;
      const ifNoneMatch = headers.get('if-none-match');
      const ifMatch = headers.get('if-match');
      if (ifNoneMatch === '*' && prev) return new Response('', { status: 412 });
      if (ifMatch !== null && (!prev || ifMatch !== prev.etag)) return new Response('', { status: 412 });
      const etag = `"oci-e${++seq}"`;
      objects.set(key, { etag, body: String(init.body) });
      return new Response('', { status: 200, headers: { etag } });
    }
    if (method === 'GET') {
      const rec = objects.get(key);
      if (!rec) {
        return new Response(JSON.stringify({ code: 'ObjectNotFound' }), { status: 404 });
      }
      return new Response(rec.body, { status: 200, headers: { etag: rec.etag } });
    }
    return new Response(JSON.stringify({ code: 'MethodNotAllowed' }), { status: 405 });
  };

  return {
    objects,
    fetchFn,
    getDeleteAttempts: () => deleteAttempts,
    getListPagesServed: () => listPagesServed
  };
}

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

function makeFakeRelationalDb() {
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

test('E2E Candidato Completo OCI: BRL/USD, CAS dinamico, failover-ctl, switching 503, failback, idempotencia cifrada e funcoes desacopladas', async () => {
  const prevOwnerSelect = process.env.TB_OWNER_SELECT;
  process.env.TB_OWNER_SELECT = 'cas';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cand-oci-e2e-'));
  const idemPath = path.join(tmpDir, 'rpc-idempotency.ndjson');
  const journalKey = crypto.randomBytes(32);
  const rpcSecret = crypto.randomBytes(32).toString('hex');
  const whSecretBrl = 'brl-wh-cand-secret';
  const whSecretUsd = 'usd-wh-cand-secret';
  const oci = createMemoryOciHarness({ pageSize: 3 });
  const ociOwnerStore = createOciRecoveryStore({
    url: FAKE_OCI_URL,
    name: 'tb-delivery-ownership-v1',
    fetchFn: oci.fetchFn
  });
  const ociJournalBlob = createOciRecoveryStore({
    url: FAKE_OCI_URL,
    name: 'tb-oracle-encrypted-journal-v1',
    fetchFn: oci.fetchFn
  });
  const journalStore = createBlobJournalStore({ blobStore: ociJournalBlob });
  const idemStore = createPersistentRpcIdempotencyStore({
    filePath: idemPath,
    encryptionKey: journalKey,
    encryptionKeyId: 'k1'
  });
  const fakeDb = makeFakeRelationalDb();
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

  try {
    const boot = await bootstrapOwnership({ store: ociOwnerStore, backend: 'oracle-local', epoch: 1 });
    assert.equal(boot.ok, true);
    assert.equal((await bootstrapOwnership({ store: ociOwnerStore, backend: 'neon', epoch: 9 })).ok, false);

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const rpcClient = createOracleRpcClient({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      keyId: 'netlify-v1',
      secret: rpcSecret,
      allowInsecureLoopbackForTest: true
    });
    const forbiddenNeonGetSql = () => {
      neonSqlCalls += 1;
      throw new Error('Neon SQL MUST NOT be called while Oracle owns epoch');
    };
    const withOwnership = (opts) => withOwnedDeliveryOperation({ ...opts, store: ociOwnerStore });
    const now = Date.now();
    const stamp = Math.floor(now / 1000);

    // 1. Checkouts dinâmicos BRL (Silas) e USD (Elbs) + rate limit isolados atravessam RPC assinado + journal OCI
    const brlCo = await createCartCheckoutHandler(
      new Request('https://example.test/api/co-brl', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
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
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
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
    assert.equal(fakeDb.rateLimits.get('checkout-brl:203.0.113.10'), 1);
    assert.equal(fakeDb.rateLimits.get('checkout-usd:203.0.113.10'), 1);

    // 2. Webhooks BRL e USD: fresca entrega 1x, duplicata não re-importa, Cakto 503 persiste pendência
    let brlImports = 0;
    const brlSigned1 = makeSignedWebhook(whSecretBrl, stamp, {
      event: 'purchase_approved',
      data: { id: 'brl-ord-1', status: 'paid', customer: { email: 'silas-buyer@example.invalid' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl' } }
    });
    const brlWh1 = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned1.headers, body: brlSigned1.body }),
      {
        secret: whSecretBrl,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async (opts) => markDeliveryWake('brl', { store: wakeStore, nowMs: now, ...opts }),
        getAccessToken: async () => 'tok-brl',
        fetchOrder: async () => ({ id: 'brl-ord-1', status: 'paid', customer: { email: 'silas-buyer@example.invalid', phone: '11988887777' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl', name: 'Kit BRL' } }),
        importEmail: async () => { brlImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-brl-1' }; },
        checkEnrollment: async () => ({ enrolled: false }),
        checkInvitation: async () => null,
        saveLegacyLicense: async () => ({ ok: true }),
        sendGa4: async () => ({ ok: true, status: 204 })
      }
    );
    assert.equal(brlWh1.status, 200);
    assert.equal(brlImports, 2);

    const brlDup = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned1.headers, body: brlSigned1.body }),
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
        importEmail: async () => { throw new Error('MUST NOT re-import BRL duplicate'); }
      }
    );
    assert.equal(brlDup.status, 200);
    assert.equal((await brlDup.json()).duplicate, true);

    const brlSigned503 = makeSignedWebhook(whSecretBrl, stamp, {
      event: 'purchase_approved',
      data: { id: 'brl-ord-503', status: 'paid', customer: { email: 'silas-retry@example.invalid' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl' } }
    });
    const brlWh503 = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned503.headers, body: brlSigned503.body }),
      {
        secret: whSecretBrl,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async (opts) => markDeliveryWake('brl', { store: wakeStore, nowMs: now, ...opts }),
        getAccessToken: async () => { throw Object.assign(new Error('cakto 503'), { status: 503 }); }
      }
    );
    assert.equal(brlWh503.status, 500);
    assert.ok(['pending_retry', 'failed'].includes(fakeDb.brlJobs.get('brl:brl-ord-503').overallStatus));

    let usdImports = 0;
    const usdSigned1 = makeSignedWebhook(whSecretUsd, stamp, {
      event: 'purchase_approved',
      data: { id: 'usd-ord-1', status: 'paid', customer: { email: 'elbs-buyer@example.invalid' }, offer: { id: 'offUSD1' }, product: { id: 'prod-usd' } }
    });
    const usdWh1 = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd', { method: 'POST', headers: usdSigned1.headers, body: usdSigned1.body }),
      {
        secret: whSecretUsd,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async (opts) => markDeliveryWake('usd', { store: wakeStore, nowMs: now, ...opts }),
        getAccessToken: async () => 'tok-usd',
        checkEnrollment: async () => ({ enrolled: false }),
        checkInvitation: async () => null,
        importEmail: async () => { usdImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-usd-1' }; }
      }
    );
    assert.equal(usdWh1.status, 200);
    assert.equal(usdImports >= 1, true);

    const usdDup = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd', { method: 'POST', headers: usdSigned1.headers, body: usdSigned1.body }),
      {
        secret: whSecretUsd,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async () => true,
        getAccessToken: async () => 'tok-usd',
        importEmail: async () => { throw new Error('MUST NOT re-import USD duplicate'); }
      }
    );
    assert.equal(usdDup.status, 200);
    assert.equal((await usdDup.json()).duplicate, true);

    const usdSigned503 = makeSignedWebhook(whSecretUsd, stamp, {
      event: 'purchase_approved',
      data: { id: 'usd-ord-503', status: 'paid', customer: { email: 'elbs-retry@example.invalid' }, offer: { id: 'offUSD1' }, product: { id: 'prod-usd' } }
    });
    const usdWh503 = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd', { method: 'POST', headers: usdSigned503.headers, body: usdSigned503.body }),
      {
        secret: whSecretUsd,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient,
        getSql: forbiddenNeonGetSql,
        markWake: async (opts) => markDeliveryWake('usd', { store: wakeStore, nowMs: now, ...opts }),
        getAccessToken: async () => { throw Object.assign(new Error('cakto 503'), { status: 503 }); }
      }
    );
    assert.equal(usdWh503.status, 500);
    assert.ok(['pending_retry', 'failed'].includes(fakeDb.usdJobs.get('usd:usd-ord-503').overallStatus));

    // 3. Reconcilers BRL/USD com TB_OWNER_SELECT=cas: idle pula DB; pendente completa via RPC; ZERO Neon
    const idleWakeStore = makeMemoryWakeStore();
    await idleWakeStore.setJSON('brl', { version: 1, nextDueAt: null, lastScanAt: now, armedAt: null, epoch: 1, nonce: 'idle-brl' }, { onlyIfNew: true });
    await idleWakeStore.setJSON('usd', { version: 1, nextDueAt: null, lastScanAt: now, armedAt: null, epoch: 1, nonce: 'idle-usd' }, { onlyIfNew: true });
    const opsBeforeIdle = serverOpsSeen.length;

    const brlIdle = await handleReconcileBrl({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ociOwnerStore,
      wakeStore: idleWakeStore,
      nowMs: now + 1000,
      rpcClient,
      getSql: forbiddenNeonGetSql
    });
    const usdIdle = await handleReconcileUsd({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ociOwnerStore,
      wakeStore: idleWakeStore,
      nowMs: now + 1000,
      rpcClient,
      getSql: forbiddenNeonGetSql
    });
    assert.equal(brlIdle.status, 200);
    assert.equal((await brlIdle.json()).skipped, 'idle');
    assert.equal(usdIdle.status, 200);
    assert.equal((await usdIdle.json()).skipped, 'idle');
    assert.equal(serverOpsSeen.length, opsBeforeIdle);

    // Pendentes completam via RPC
    let brlRecImports = 0;
    const brlRec = await handleReconcileBrl({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ociOwnerStore,
      wakeStore,
      nowMs: now + 2000,
      rpcClient,
      getSql: forbiddenNeonGetSql,
      getAccessToken: async () => 'tok-brl',
      fetchOrder: async () => ({ id: 'brl-ord-503', status: 'paid', customer: { email: 'silas-retry@example.invalid', phone: '11977776666' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl', name: 'Kit BRL' } }),
      checkEnrollment: async () => ({ enrolled: false }),
      checkInvitation: async () => null,
      importEmail: async () => { brlRecImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-brl-503' }; },
      saveLegacyLicense: async () => ({ ok: true }),
      sendGa4: async () => ({ ok: true, status: 204 })
    });
    assert.equal(brlRec.status, 200);
    assert.equal(brlRecImports >= 1, true);
    assert.equal(fakeDb.brlJobs.get('brl:brl-ord-503').overallStatus, 'enrolled_v3');

    let usdRecImports = 0;
    const usdRec = await handleReconcileUsd({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ociOwnerStore,
      wakeStore,
      nowMs: now + 2000,
      rpcClient,
      getSql: forbiddenNeonGetSql,
      getAccessToken: async () => 'tok-usd',
      checkEnrollment: async () => ({ enrolled: false }),
      checkInvitation: async () => null,
      importEmail: async () => { usdRecImports += 1; return { summary: { criados: 1, erros: 0 }, id: 'imp-usd-503' }; }
    });
    assert.equal(usdRec.status, 200);
    assert.equal(usdRecImports >= 1, true);
    assert.equal(fakeDb.usdJobs.get('usd:usd-ord-503').overallStatus, 'enrolled_v3');
    assert.equal(neonSqlCalls, 0);

    // 4. Erros Cakto jamais elegíveis para failover
    for (const status of ['cakto_http_503', 'cakto_timeout', 'cakto_http_401']) {
      const denied = await transitionFailoverToNeon({
        store: ociOwnerStore,
        pendingDeliveries: true,
        now,
        checks: [
          { id: 'ce1', status, at: now - 70_000 },
          { id: 'ce2', status: 'unreachable', at: now - 35_000 },
          { id: 'ce3', status: 'unreachable', at: now }
        ]
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.reason, 'cakto_error_ignored');
    }
    assert.equal((await readOwnershipState(ociOwnerStore)).state.backend, 'oracle-local');

    // 5. Falha incerta trava op em uncertain e bloqueia failover até reconcileUncertainOperation
    const brokenClient = {
      async call(req) {
        if (req.op === 'cart.save') {
          const err = new Error('rpc_transport_uncertain');
          err.code = 'rpc_transport_uncertain';
          err.uncertain = true;
          err.noSideEffect = false;
          throw err;
        }
        return rpcClient.call(req);
      }
    };
    const uncCo = await createCartCheckoutHandler(
      new Request('https://example.test/api/co-unc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.55' },
        body: JSON.stringify({ irIds: ['fender-1978', 'lakland-ss44-75'] })
      }),
      {
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient: brokenClient,
        getSql: forbiddenNeonGetSql,
        getAccessToken: async () => 'fake-tok-brl',
        createOffer: async () => ({ productId: 'prod-brl-unc', offerId: 'offBRLUnc', checkoutUrl: 'https://pay.cakto.com.br/offBRLUnc' }),
        syncWebhook: async () => ({ updated: true })
      }
    );
    assert.equal(uncCo.status, 503);
    assert.equal((await uncCo.json()).skipped, 'ownership_uncertain');
    assert.equal(neonSqlCalls, 0);

    const inspected = await inspectOwnership({ store: ociOwnerStore });
    assert.equal(inspected.uncertainOps.length, 1);
    const blockedFailover = await transitionFailoverToNeon({
      store: ociOwnerStore,
      pendingDeliveries: true,
      now,
      checks: [
        { id: 'u1', status: 'unreachable', at: now - 70_000 },
        { id: 'u2', status: 'unreachable', at: now - 35_000 },
        { id: 'u3', status: 'unreachable', at: now }
      ]
    });
    assert.equal(blockedFailover.ok, false);
    assert.equal(blockedFailover.reason, 'unresolved_uncertain_operations');

    const recOp = await reconcileUncertainOperation({
      store: ociOwnerStore,
      id: inspected.uncertainOps[0].id,
      epoch: 1,
      outcome: 'reconciled'
    });
    assert.equal(recOp.ok, true);

    // 6. Estado switching retorna HTTP 503 em webhooks e reconcilers BRL/USD sem tocar Oracle nem Neon
    const beginFo = await transitionFailoverToNeon({
      store: ociOwnerStore,
      pendingDeliveries: true,
      now,
      checks: [
        { id: 'f1', status: 'unreachable', at: now - 70_000 },
        { id: 'f2', status: 'unreachable', at: now - 35_000 },
        { id: 'f3', status: 'unreachable', at: now }
      ]
    });
    assert.equal(beginFo.ok, true);
    assert.equal(beginFo.state.status, 'switching');

    const opsBeforeSwitch = serverOpsSeen.length;
    const swWhBrl = await handleCaktoWebhookRequest(
      new Request('https://example.test/wh-brl', { method: 'POST', headers: brlSigned1.headers, body: brlSigned1.body }),
      { secret: whSecretBrl, nowSeconds: stamp, routingMode: 'managed', backend: 'oracle-local', withOwnership, rpcClient, getSql: forbiddenNeonGetSql }
    );
    const swWhUsd = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd', { method: 'POST', headers: usdSigned1.headers, body: usdSigned1.body }),
      { secret: whSecretUsd, nowSeconds: stamp, routingMode: 'managed', backend: 'oracle-local', withOwnership, rpcClient, getSql: forbiddenNeonGetSql }
    );
    const swRecBrl = await handleReconcileBrl({ routingMode: 'managed', backend: 'oracle-local', ownershipStore: ociOwnerStore, wakeStore, rpcClient, getSql: forbiddenNeonGetSql });
    const swRecUsd = await handleReconcileUsd({ routingMode: 'managed', backend: 'oracle-local', ownershipStore: ociOwnerStore, wakeStore, rpcClient, getSql: forbiddenNeonGetSql });
    assert.equal(swWhBrl.status, 503);
    assert.equal(swWhUsd.status, 503);
    assert.equal(swRecBrl.status, 503);
    assert.equal(swRecUsd.status, 503);
    assert.equal(serverOpsSeen.length, opsBeforeSwitch);
    assert.equal(neonSqlCalls, 0);

    // 7. Failover CAS oracle-local (1) -> neon (2): TB_OWNER_SELECT=cas roteia para neon-sql com forcePreflight: true
    const endFo = await finalizeFailoverToNeon({
      store: ociOwnerStore,
      epoch: 1,
      sourceFenced: true,
      restored: true,
      reconciled: true,
      checkpointDigest: 'c'.repeat(64),
      now: now + 60_000
    });
    assert.equal(endFo.ok, true);
    assert.equal(endFo.state.epoch, 2);
    assert.equal(endFo.state.backend, 'neon');
    serverEpoch = 2;

    // Adapter explícito para Neon em epoch 2
    let neonAdapterBackend = null;
    const neonAdapter = createDeliveryBackendAdapter({
      mode: 'managed',
      backend: 'neon',
      epoch: 2,
      getSql: (opts) => { neonAdapterBackend = opts?.backend; return async () => []; }
    });
    await neonAdapter.ensureSchema({ market: 'all' });
    assert.equal(neonAdapter.transport, 'neon-sql');
    assert.equal(neonAdapterBackend, 'neon');

    // Reconciler BRL e webhook USD passam backend='oracle-local' mas TB_OWNER_SELECT=cas direciona para Neon sem tocar RPC!
    const opsBeforeNeonRoute = serverOpsSeen.length;
    const brlCallOrder = [];
    let neonRouteUses = 0;
    const neonRecBrl = await handleReconcileBrl({
      routingMode: 'managed',
      backend: 'oracle-local',
      ownershipStore: ociOwnerStore,
      wakeStore,
      nowMs: now + 65_000,
      rpcClient: { call: async () => { throw new Error('MUST NOT call Oracle RPC after failover to Neon'); } },
      getSql: () => { neonRouteUses += 1; return async () => []; },
      ensureSchema: async () => {},
      claimDueJobs: async () => [{
        orderId: 'brl:neon-pf-1',
        rawOrderId: 'neon-pf-1',
        customerEmail: 'neon-brl@example.invalid',
        caktoProductId: 'prod-brl',
        itemIds: ['fodera'],
        areasState: [{ irId: 'fodera', memberAreaId: 'area-fodera', status: 'pending', inviteSent: false, postDispatchedAt: null }],
        prevStatus: 'pending_retry',
        overallStatus: 'processing',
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
        leaseToken: crypto.randomUUID()
      }],
      checkpointAreas: async () => ({ saved: true, fencedOut: false }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      getSideEffectState: async () => ({ found: true, fencedOut: false, ga4Sent: true, ga4Skipped: false, legacyLicenseSent: true, legacyLicenseSkipped: false }),
      markSideEffects: async () => ({ saved: true, fencedOut: false }),
      getAccessToken: async () => 'tok-brl',
      fetchOrder: async () => ({ id: 'neon-pf-1', status: 'paid', customer: { email: 'neon-brl@example.invalid', phone: '11966665555' }, offer: { id: 'offBRL1' }, product: { id: 'prod-brl', name: 'Kit BRL' } }),
      upsertBuyer: async () => {},
      saveLegacyLicense: async () => ({ ok: true }),
      sendGa4: async () => ({ ok: true, status: 204 }),
      checkEnrollment: async () => { brlCallOrder.push('preflight'); return { enrolled: false }; },
      checkInvitation: async () => null,
      importEmail: async () => { brlCallOrder.push('import'); return { summary: { criados: 1, erros: 0 }, id: 'imp-neon-1' }; }
    });
    assert.equal(neonRecBrl.status, 200);
    assert.equal(neonRouteUses >= 1, true);
    assert.equal(serverOpsSeen.length, opsBeforeNeonRoute);
    assert.equal(brlCallOrder[0], 'preflight', 'forcePreflight=true deve checar enrollment antes de importEmail no epoch 2');
    assert.ok(brlCallOrder.includes('import'));

    const usdCallOrder = [];
    const usdSignedNeon = makeSignedWebhook(whSecretUsd, stamp, {
      event: 'purchase_approved',
      data: { id: 'usd-neon-pf-1', status: 'paid', customer: { email: 'neon-usd@example.invalid' }, offer: { id: 'offUSD1' }, product: { id: 'prod-usd' } }
    });
    const neonWhUsd = await processUsdWebhookRequest(
      new Request('https://example.test/wh-usd-neon', {
        method: 'POST',
        headers: usdSignedNeon.headers,
        body: usdSignedNeon.body
      }),
      {
        secret: whSecretUsd,
        nowSeconds: stamp,
        routingMode: 'managed',
        backend: 'oracle-local',
        withOwnership,
        rpcClient: { call: async () => { throw new Error('MUST NOT call Oracle RPC after failover to Neon'); } },
        getSql: () => { neonRouteUses += 1; return async () => []; },
        ensureSchema: async () => {},
        findByOffer: async () => ['fodera'],
        claimJob: async () => ({
          action: 'fresh',
          job: {
            orderId: 'usd:usd-neon-pf-1',
            customerEmail: 'neon-usd@example.invalid',
            caktoProductId: 'prod-usd',
            itemIds: ['fodera'],
            areasState: [{ irId: 'fodera', memberAreaId: 'area-fodera-usd', status: 'pending', inviteSent: false, postDispatchedAt: null }],
            prevStatus: 'processing',
            overallStatus: 'processing',
            attemptCount: 0,
            pollCount: 0,
            maxAttempts: 8,
            maxPolls: 12,
            leaseToken: crypto.randomUUID()
          }
        }),
        checkpointAreas: async () => ({ saved: true, fencedOut: false }),
        saveOutcome: async () => ({ saved: true, fencedOut: false }),
        mirrorLegacy: async () => {},
        markWake: async () => true,
        getAccessToken: async () => 'tok-usd',
        checkEnrollment: async () => { usdCallOrder.push('preflight'); return { enrolled: false }; },
        checkInvitation: async () => null,
        importEmail: async () => { usdCallOrder.push('import'); return { summary: { criados: 1, erros: 0 }, id: 'imp-neon-usd-1' }; }
      }
    );
    assert.equal(neonWhUsd.status, 200);
    assert.equal(usdCallOrder[0], 'preflight');
    assert.ok(usdCallOrder.includes('import'));
    assert.equal(serverOpsSeen.length, opsBeforeNeonRoute);

    // RPC atrasada de epoch 1 recebe 409 epoch_mismatch
    await assert.rejects(
      rpcClient.call({ op: 'health.ping', epoch: 1, market: 'shared', params: {} }),
      (err) => err.status === 409 && err.noSideEffect === true && err.uncertain === false && err.message === 'rpc_epoch_mismatch'
    );

    // 8. Failback CAS neon (2) -> oracle-local (3) exigindo deltaSynced/sourceFenced/restored/reconciled
    const fbBegin = await transitionFailbackToOracle({
      store: ociOwnerStore,
      oracleHealthy: true,
      now: now + 180_000,
      checks: [
        { id: 'r1', status: 'reachable', at: now + 110_000 },
        { id: 'r2', status: 'reachable', at: now + 145_000 },
        { id: 'r3', status: 'reachable', at: now + 180_000 }
      ]
    });
    assert.equal(fbBegin.ok, true);

    for (const missing of [
      { sourceFenced: true, restored: true, reconciled: true, deltaSynced: false },
      { sourceFenced: false, restored: true, reconciled: true, deltaSynced: true },
      { sourceFenced: true, restored: false, reconciled: true, deltaSynced: true },
      { sourceFenced: true, restored: true, reconciled: false, deltaSynced: true }
    ]) {
      const denied = await finalizeFailbackToOracle({
        store: ociOwnerStore,
        epoch: 2,
        ...missing,
        checkpointDigest: 'd'.repeat(64),
        now: now + 240_000
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.reason, 'recovery_proof_missing');
    }

    const fbEnd = await finalizeFailbackToOracle({
      store: ociOwnerStore,
      epoch: 2,
      sourceFenced: true,
      restored: true,
      reconciled: true,
      deltaSynced: true,
      checkpointDigest: 'd'.repeat(64),
      now: now + 240_000
    });
    assert.equal(fbEnd.ok, true);
    assert.equal(fbEnd.state.epoch, 3);
    assert.equal(fbEnd.state.backend, 'oracle-local');
    serverEpoch = 3;

    const pingBack = await rpcClient.call({ op: 'health.ping', epoch: 3, market: 'shared', params: {} });
    assert.equal(pingBack.result.ok, true);

    // 9. Reinício com idempotência persistida cifrada: replay sem reexecutar e sem PII em disco
    const savedBrlCart = [...fakeDb.carts.values()].find((r) => r.cakto_offer_id === 'offBRL1');
    assert.ok(savedBrlCart);
    const persistReqId = 'req-cand-restart-1';
    const firstPersist = await rpcClient.call({
      op: 'cart.find',
      requestId: persistReqId,
      epoch: 3,
      market: 'brl',
      params: { cartKey: savedBrlCart.cart_key, priceCents: savedBrlCart.price_cents }
    });
    assert.equal(firstPersist.ok, true);
    assert.equal(firstPersist.result.checkout_url, 'https://pay.cakto.com.br/offBRL1');
    idemStore.close();

    const rawIdemDisk = fs.readFileSync(idemPath, 'utf8');
    assert.doesNotMatch(rawIdemDisk, /silas-buyer@example\.invalid|elbs-buyer@example\.invalid|11988887777|offBRL1/);
    assert.match(rawIdemDisk, /\\"enc\\":1/);

    let replayExecCount = 0;
    const reloadedIdem = createPersistentRpcIdempotencyStore({
      filePath: idemPath,
      encryptionKey: journalKey,
      encryptionKeyId: 'k1'
    });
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
        op: 'cart.find',
        requestId: persistReqId,
        epoch: 3,
        market: 'brl',
        params: { cartKey: savedBrlCart.cart_key, priceCents: savedBrlCart.price_cents }
      });
      assert.equal(replayed.ok, true);
      assert.equal(replayed.result.checkout_url, 'https://pay.cakto.com.br/offBRL1');
      assert.equal(replayExecCount, 0);
    } finally {
      await new Promise((r) => server2.close(r));
      reloadedIdem.close();
    }

    // 10. Integridade do journal cifrado no OCI simulado (com cursor e zero DELETE) + funções desacopladas
    assert.equal(oci.getDeleteAttempts(), 0);
    const entries = await journalStore.listEntries();
    assert.ok(entries.length >= 6);
    assert.ok(oci.getListPagesServed() >= 2, 'listEntries deve percorrer paginação com cursor no OCI simulado');
    const verified = verifyAndDecryptJournal({ entries, keysById: { k1: journalKey } });
    assert.equal(verified.ok, true);
    const opTypes = new Set(verified.records.map((r) => r.opType));
    assert.ok(opTypes.has('cart_checkout_saved'));
    assert.ok(opTypes.has('webhook_claimed'));
    assert.ok(opTypes.has('webhook_outcome'));
    assert.ok(opTypes.has('buyer_directory_upsert'));
    assert.ok(opTypes.has('side_effect_recorded'));

    const rawOciDump = [...oci.objects.values()].map((x) => x.body).join('\n');
    assert.doesNotMatch(rawOciDump, /silas-buyer@example\.invalid|elbs-buyer@example\.invalid|silas-retry@example\.invalid|11988887777/);
    assert.doesNotMatch(JSON.stringify(rpcLogs), /silas-buyer@example\.invalid|elbs-buyer@example\.invalid|11988887777|fake-par-token-e2e/);

    for (const rel of [
      'netlify/functions/verify-buyer.mjs',
      'netlify/functions/l.mjs',
      'netlify/functions/vault.mjs',
      'netlify/functions/mp_webhook.js'
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      assert.doesNotMatch(src, /backend-ownership|ownership-controller|oci-recovery-store|delivery-backend-adapter|oracle-rpc-|TB_OWNER_SELECT|TB_OCI_RECOVERY_URL/);
    }
    const vbRes = await verifyBuyer(new Request('https://example.test/verify', { method: 'GET' }));
    assert.equal(vbRes.status, 405);
    const lHandler = createShortLinkHandler({
      createClient: () => ({
        from: () => ({
          select: () => ({ eq: () => ({ single: async () => ({ data: { used: false, expires_at: new Date(Date.now() + 60_000).toISOString() }, error: null }) }) })
        })
      })
    });
    assert.equal((await lHandler({ path: '/l/validToken123' })).statusCode, 302);
    const vHandler = createVaultHandler({ createClient: () => { throw new Error('should not run for bad token'); } });
    assert.equal((await vHandler({ queryStringParameters: { token: 'bad' } })).statusCode, 403);
    const mpHandler = createMpWebhookHandler({ fetchFn: async () => { throw new Error('should not run on GET'); } });
    assert.equal((await mpHandler({ httpMethod: 'GET' })).statusCode, 200);
  } finally {
    if (prevOwnerSelect === undefined) delete process.env.TB_OWNER_SELECT;
    else process.env.TB_OWNER_SELECT = prevOwnerSelect;
    await new Promise((r) => server.close(r));
    idemStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
