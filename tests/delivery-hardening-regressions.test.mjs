import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import * as brlWebhookMod from "../netlify/functions/cakto-webhook.js";
const handleCaktoWebhookRequest = brlWebhookMod.handleCaktoWebhookRequest || brlWebhookMod.default;
import { processUsdWebhookRequest } from "../netlify/functions/cakto-webhook-usd.js";
import { processCaktoWebhookEvent } from "../netlify/functions/lib/cakto-webhook-processor.mjs";
import { createCartCheckoutHandler } from "../netlify/functions/create-cart-checkout.mjs";
import { createUsdCartCheckoutHandler } from "../netlify/functions/create-cart-checkout-usd.mjs";
import { reconcileBrlDeliveries } from "../netlify/functions/reconcile-brl-deliveries.mjs";
import { reconcileUsdDeliveries } from "../netlify/functions/reconcile-usd-deliveries.mjs";
import {
  buildInitialBrlAreasState,
  executeBrlDeliveryJob
} from "../netlify/functions/lib/brl-delivery-engine.mjs";
import {
  buildInitialAreasState,
  executeDeliveryJob
} from "../netlify/functions/lib/usd-delivery-engine.mjs";
import {
  claimBrlJobForWebhook,
  checkpointBrlAreasState,
  markBrlOrderVerifiedPaid,
  updateBrlJobCustomerEmail,
  getBrlJobSideEffectState,
  markBrlSideEffects,
  saveBrlJobOutcome
} from "../netlify/functions/lib/brl-delivery-store.mjs";
import {
  checkpointAreasState,
  saveJobOutcome
} from "../netlify/functions/lib/usd-delivery-store.mjs";
import {
  withTimeout,
  createDefaultBrlLegacyLicenseWriter,
  runBrlOrderSideEffects
} from "../netlify/functions/lib/brl-side-effects.mjs";
import { checkUsdMemberInvitation } from "../netlify/functions/lib/usd-cakto-client.mjs";
import { createMemoryOwnershipStore } from "../netlify/functions/lib/ownership-controller.mjs";
import { sendGa4Purchase } from "../netlify/functions/lib/ga4-purchase.mjs";
import { evaluateCheckoutRateLimit } from "../netlify/functions/lib/rate-limit.mjs";

const KIT_OFFER_2 = "Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): Sadowsky Metroline + TRB JP2";
const USD_OFFER_2 = "Custom Bundle TB-BASS IR USD (2 IRs - 10% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz";
const KIT_PRODUCT_ID = "c20b2029-6be6-4449-bfb5-132290161ab8";
const AREA_1 = "fea580a0-9c08-4719-a51a-7f269fdfcb51";
const AREA_2 = "f62966c3-1de2-4829-a4ba-78418f6efe26";

function signPayload(rawBody, timestamp, secret) {
  return `v1=${crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

function makeSignedHeaders(rawBody, secret = "wh-secret-hardening", nowSec = 1_798_000_000) {
  return {
    "content-type": "application/json",
    "x-cakto-timestamp": String(nowSec),
    "x-cakto-signature": signPayload(rawBody, String(nowSec), secret)
  };
}

function makeBrlJob(rec, over = {}) {
  return {
    orderId: rec.orderId,
    rawOrderId: rec.rawOrderId || String(rec.orderId).replace(/^brl:/, ""),
    customerEmail: rec.customerEmail,
    caktoProductId: rec.caktoProductId || KIT_PRODUCT_ID,
    itemIds: rec.itemIds || ["sadowsky-metroline"],
    areasState: over.areasState || buildInitialBrlAreasState(rec.areas || [{ irId: "sadowsky-metroline", memberAreaId: AREA_1 }]),
    prevStatus: over.prevStatus || "processing",
    orderVerifiedPaid: Boolean(over.orderVerifiedPaid ?? false),
    ga4Sent: Boolean(over.ga4Sent ?? false),
    ga4Skipped: Boolean(over.ga4Skipped ?? false),
    legacyLicenseSent: Boolean(over.legacyLicenseSent ?? false),
    legacyLicenseSkipped: Boolean(over.legacyLicenseSkipped ?? false),
    sideEffectsAttempts: Number(over.sideEffectsAttempts ?? 0),
    attemptCount: Number(over.attemptCount ?? 0),
    pollCount: Number(over.pollCount ?? 0),
    maxAttempts: 8,
    maxPolls: 12,
    leaseToken: over.leaseToken || crypto.randomUUID()
  };
}

function captureConsole(method = "error") {
  const logs = [];
  const orig = console[method];
  console[method] = (...args) => { logs.push(args.join(" ")); };
  return {
    logs,
    restore() { console[method] = orig; }
  };
}

test("P0-1: webhooks BRL/USD e checkouts BRL/USD retornam 503 ownership_blocked quando bloqueados em modo managed", async () => {
  const nowSec = 1_798_000_000;
  const secret = "wh-secret-hardening";
  let touched = 0;

  const blockedOwnership = async () => ({
    admitted: false,
    skipped: "standby",
    statusCode: 503,
    failureKind: "ownership_blocked"
  });

  // 1) BRL webhook via handleCaktoWebhookRequest
  const brlBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-own-brl", status: "paid", customer: { email: "a@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
  });
  const brlRes = await handleCaktoWebhookRequest(
    new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook", {
      method: "POST",
      headers: makeSignedHeaders(brlBody, secret, nowSec),
      body: brlBody
    }),
    {
      secret,
      nowSeconds: nowSec,
      routingMode: "managed",
      backend: "neon",
      withOwnership: blockedOwnership,
      markWake: async () => { touched += 1; },
      getSql: () => { touched += 1; throw new Error("must not touch db"); },
      importEmail: async () => { touched += 1; }
    }
  );
  assert.equal(brlRes.status, 503);
  const brlJson = await brlRes.json();
  assert.equal(brlJson.ok, false);
  assert.equal(brlJson.failureKind, "ownership_blocked");
  assert.equal(brlJson.skipped, "standby");
  assert.equal(touched, 0);

  // 2) USD webhook
  const usdBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-own-usd", status: "paid", customer: { email: "a@example.com" }, offer: { id: "o1", name: USD_OFFER_2 } }
  });
  const usdRes = await processUsdWebhookRequest(
    new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", {
      method: "POST",
      headers: makeSignedHeaders(usdBody, secret, nowSec),
      body: usdBody
    }),
    {
      secret,
      nowSeconds: nowSec,
      routingMode: "managed",
      backend: "neon",
      withOwnership: blockedOwnership,
      markWake: async () => { touched += 1; },
      getSql: () => { touched += 1; throw new Error("must not touch db"); },
      importEmail: async () => { touched += 1; }
    }
  );
  assert.equal(usdRes.status, 503);
  const usdJson = await usdRes.json();
  assert.equal(usdJson.ok, false);
  assert.equal(usdJson.failureKind, "ownership_blocked");
  assert.equal(touched, 0);

  // 3) BRL checkout (dynamic cart)
  const chkBrlRes = await createCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ irIds: ["fodera", "sadowsky-m5"] })
    }),
    {
      routingMode: "managed",
      backend: "neon",
      withOwnership: blockedOwnership,
      getSql: () => { touched += 1; throw new Error("must not touch db"); },
      createOffer: async () => { touched += 1; }
    }
  );
  assert.equal(chkBrlRes.status, 503);
  const chkBrlJson = await chkBrlRes.json();
  assert.equal(chkBrlJson.failureKind, "ownership_blocked");
  assert.equal(touched, 0);

  // 4) USD checkout (dynamic cart)
  const chkUsdRes = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      routingMode: "managed",
      backend: "neon",
      webhookId: "wh-usd-1",
      withOwnership: blockedOwnership,
      getSql: () => { touched += 1; throw new Error("must not touch db"); },
      createOffer: async () => { touched += 1; }
    }
  );
  assert.equal(chkUsdRes.status, 503);
  const chkUsdJson = await chkUsdRes.json();
  assert.equal(chkUsdJson.failureKind, "ownership_blocked");
  assert.equal(touched, 0);
});

test("P0-2: BRL e USD engines respeitam forcePreflight com postDispatchedAt=null, assertStillOwner e limite de concorrência=4", async () => {
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");

  // BRL: forcePreflight=true finds existing enrollment -> ZERO POSTs
  const brlTrace = [];
  const brlFound = await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:pf-1", customerEmail: "b@example.com" }, {
      areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_1 }])
    }),
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    forcePreflight: true,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => { brlTrace.push("get_enr"); return { found: true, status: "active" }; },
    checkInvitation: async () => { brlTrace.push("get_inv"); return { found: false }; },
    importEmail: async () => { brlTrace.push("post"); throw new Error("must not POST"); }
  });
  assert.deepEqual(brlTrace, ["get_enr"]);
  assert.equal(brlFound.overallStatus, "enrolled_v3");

  // BRL: forcePreflight=true with not_found -> GET runs BEFORE POST
  const brlOrder = [];
  const brlPostAfterGet = await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:pf-2", customerEmail: "b@example.com" }, {
      areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_1 }])
    }),
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    forcePreflight: true,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => { brlOrder.push("get_enr"); return { found: false }; },
    checkInvitation: async () => { brlOrder.push("get_inv"); return { found: false }; },
    importEmail: async () => { brlOrder.push("post"); return { status: "completed", summary: { criados: 1 } }; }
  });
  assert.deepEqual(brlOrder, ["get_enr", "get_inv", "post"]);
  assert.equal(brlPostAfterGet.overallStatus, "enrolled_v3");

  // BRL: assertStillOwner returning false aborts before POST
  let brlPosts = 0;
  const brlLost = await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:own-lost", customerEmail: "b@example.com" }),
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    assertStillOwner: async () => false,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => { brlPosts += 1; return { status: "completed", summary: { criados: 1 } }; }
  });
  assert.equal(brlLost.fencedOut, true);
  assert.equal(brlLost.ownerLost, true);
  assert.equal(brlPosts, 0);

  // USD: forcePreflight=true finds existing enrollment -> ZERO POSTs
  const usdTrace = [];
  const usdFound = await executeDeliveryJob({
    job: {
      orderId: "usd:pf-1",
      customerEmail: "u@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: buildInitialAreasState([{ irId: "fender-ultra-2", memberAreaId: AREA_1 }])
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    forcePreflight: true,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => { usdTrace.push("get_enr"); return { found: true, status: "active" }; },
    checkInvitation: async () => { usdTrace.push("get_inv"); return { found: false }; },
    importEmail: async () => { usdTrace.push("post"); throw new Error("must not POST"); }
  });
  assert.deepEqual(usdTrace, ["get_enr"]);
  assert.equal(usdFound.overallStatus, "enrolled_v3");

  // USD: assertStillOwner returning false aborts before POST
  let usdPosts = 0;
  const usdLost = await executeDeliveryJob({
    job: {
      orderId: "usd:own-lost",
      customerEmail: "u@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: buildInitialAreasState([{ irId: "fender-ultra-2", memberAreaId: AREA_1 }])
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    assertStillOwner: async () => false,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => { usdPosts += 1; return { status: "completed", summary: { criados: 1 } }; }
  });
  assert.equal(usdLost.fencedOut, true);
  assert.equal(usdLost.ownerLost, true);
  assert.equal(usdPosts, 0);

  // Concurrency cap <= 4 on 8 areas (BRL & USD)
  const eightAreas = Array.from({ length: 8 }, (_, i) => ({ irId: `ir-${i}`, memberAreaId: `area-${i}` }));
  let brlInFlight = 0;
  let brlMaxInFlight = 0;
  await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:conc-8", customerEmail: "c@example.com" }, {
      areasState: buildInitialBrlAreasState(eightAreas)
    }),
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      brlInFlight += 1;
      brlMaxInFlight = Math.max(brlMaxInFlight, brlInFlight);
      await new Promise((r) => setTimeout(r, 15));
      brlInFlight -= 1;
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.ok(brlMaxInFlight <= 4, `BRL concurrency exceeded 4: ${brlMaxInFlight}`);

  let usdInFlight = 0;
  let usdMaxInFlight = 0;
  await executeDeliveryJob({
    job: {
      orderId: "usd:conc-8",
      customerEmail: "c@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: buildInitialAreasState(eightAreas)
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      usdInFlight += 1;
      usdMaxInFlight = Math.max(usdMaxInFlight, usdInFlight);
      await new Promise((r) => setTimeout(r, 15));
      usdInFlight -= 1;
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.ok(usdMaxInFlight <= 4, `USD concurrency exceeded 4: ${usdMaxInFlight}`);
});

test("P0-3: withTimeout aborta signal, ga4-purchase aceita signal/timeoutMs, side effects idempotentes/sem replay em ambiguidade e legacyMarkFailed", async () => {
  // withTimeout passes AbortSignal and aborts on timeout
  let aborted = false;
  await assert.rejects(
    () => withTimeout((_ms, signal) => new Promise((_res, reject) => {
      signal?.addEventListener("abort", () => {
        aborted = true;
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      }, { once: true });
    }), 100, "test_timeout"),
    (err) => err?.isTimeout === true
  );
  assert.equal(aborted, true);

  // ga4-purchase honors timeoutMs and aborts fetch
  let ga4Aborted = false;
  await assert.rejects(
    () => sendGa4Purchase(
      { id: "ga4-to", amount: 50 },
      {
        measurementId: "G-123",
        apiSecret: "sec",
        timeoutMs: 80,
        fetchImpl: (_url, init) => new Promise((_res, reject) => {
          init?.signal?.addEventListener("abort", () => {
            ga4Aborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          }, { once: true });
        })
      }
    ),
    (err) => err?.isTimeout === true
  );
  assert.equal(ga4Aborted, true);

  // assertStillOwner stops upsertBuyer / saveLegacyLicense / sendGa4
  let ownerStep = 0;
  let calls = [];
  const fencedMid = await runBrlOrderSideEffects({
    sql: {},
    rawOrderId: "ord-own-mid",
    claimKey: "brl:ord-own-mid",
    email: "b@example.com",
    order: { id: "ord-own-mid", status: "paid" },
    assertStillOwner: async () => {
      ownerStep += 1;
      return ownerStep === 1; // allow upsertBuyer, lose before saveLegacyLicense
    },
    upsertBuyer: async () => { calls.push("buyer"); },
    hasCustomUpsert: true,
    saveLegacyLicense: async () => { calls.push("license"); return { ok: true }; },
    sendGa4: async () => { calls.push("ga4"); return { ok: true }; }
  });
  assert.equal(fencedMid.fencedOut, true);
  assert.deepEqual(calls, ["buyer"]);

  // record carries order_id and unpredictable UUID token; duplicate 23505 dedupes; 42703 falls back without order_id
  let capturedRecord = null;
  const cap = captureConsole("error");
  try {
    const effAmbiguous = await runBrlOrderSideEffects({
      sql: {},
      rawOrderId: "ord-amb-1",
      claimKey: "brl:ord-amb-1",
      email: "b@example.com",
      order: { id: "ord-amb-1", status: "paid" },
      saveLegacyLicense: async (rec) => {
        capturedRecord = rec;
        return new Promise(() => {}); // force timeout
      },
      sendGa4: async () => { throw Object.assign(new Error("uncertain"), { uncertain: true }); },
      deadlineAt: Date.now() + 1000,
      httpTimeoutMs: 160
    });
    assert.equal(capturedRecord.order_id, "ord-amb-1");
    assert.notEqual(capturedRecord.token, "ord-amb-1");
    assert.match(capturedRecord.token, /^[0-9a-f]{8}-[0-9a-f]{4}-/);
    assert.equal(effAmbiguous.legacyLicenseAmbiguous, true);
    assert.equal(effAmbiguous.ga4Ambiguous, true);
    assert.equal(effAmbiguous.ambiguous, true);
    assert.ok(cap.logs.some((l) => l.includes("side_effect_ambiguous_no_replay")));

    // markSideEffects failure flags markFailed + ambiguous
    const effMarkFail = await runBrlOrderSideEffects({
      sql: {},
      rawOrderId: "ord-mf-1",
      claimKey: "brl:ord-mf-1",
      email: "b@example.com",
      order: { id: "ord-mf-1", status: "paid" },
      leaseToken: "lt-1",
      saveLegacyLicense: async () => ({ ok: true }),
      sendGa4: async () => ({ ok: true }),
      markSideEffects: async () => { throw new Error("db write lost"); }
    });
    assert.equal(effMarkFail.markFailed, true);
    assert.equal(effMarkFail.ambiguous, true);
    assert.ok(cap.logs.some((l) => l.includes("side_effect_mark_failed_no_replay")));
  } finally {
    cap.restore();
  }

  // createDefaultBrlLegacyLicenseWriter: 23505 dedupes; 42703 falls back without order_id
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = "https://mock.supabase.local";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-key";
  try {
    const dupWriter = createDefaultBrlLegacyLicenseWriter({
      clientFactory: () => ({
        from: () => ({ insert: async () => ({ error: { code: "23505" } }) })
      })
    });
    const dupRes = await dupWriter({ order_id: "ord-dup", email: "x@example.com", token: "t1" });
    assert.deepEqual(dupRes, { skipped: false, ok: true, deduplicated: true });

    const insertedRecords = [];
    const fallbackWriter = createDefaultBrlLegacyLicenseWriter({
      clientFactory: () => ({
        from: () => ({
          insert: async (rec) => {
            insertedRecords.push(rec);
            if ("order_id" in rec) return { error: { code: "42703", message: "column order_id does not exist" } };
            return { error: null };
          }
        })
      })
    });
    const fbRes = await fallbackWriter({ order_id: "ord-fb", email: "x@example.com", token: "t2" });
    assert.equal(fbRes.ok, true);
    assert.equal(insertedRecords.length, 2);
    assert.equal("order_id" in insertedRecords[1], false);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }

  // Legacy non-V3 order: markOrderResult failure returns 202 with legacyMarkFailed=true
  const nowSec = 1_798_000_000;
  const secret = "wh-secret-hardening";
  const legBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "leg-fail-mark", status: "paid", customer: { email: "l@example.com" }, product: { id: "non-v3-prod", name: "Legacy Product" } }
  });
  const legRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(legBody, secret, nowSec), body: legBody },
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      findOrderItems: async () => [],
      claimOrder: async () => true,
      markOrderResult: async () => { throw new Error("mark down"); },
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "leg-fail-mark", status: "paid", customer: { email: "l@example.com" }, product: { id: "non-v3-prod", name: "Legacy Product" } }),
      sendGa4: async () => ({ ok: true })
    }
  );
  assert.equal(legRes.statusCode, 202);
  const legJson = JSON.parse(legRes.body);
  assert.equal(legJson.legacyMarkFailed, true);

  // Reconciler BRL: ambiguous side effect does NOT schedule blind retry
  let savedAmb = null;
  await reconcileBrlDeliveries({
    nowMs: nowSec * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:amb-rec" }, {
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: true,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => "tok",
    fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: "a@example.com" } }),
    saveLegacyLicense: () => new Promise(() => {}),
    sendGa4: async () => ({ ok: true }),
    httpTimeoutMs: 160,
    deadlineMs: 3000,
    saveOutcome: async (_s, out) => { savedAmb = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(savedAmb.sideEffectsNextRetryAt, null);
  assert.equal(savedAmb.lastError, "side_effect_ambiguous_no_replay");
});

test("P1-6: SQL stores incluem skipped/attempts/GREATEST e lease_expires_at > NOW(); USD detecta convite expirado", async () => {
  const brlQueries = [];
  const fakeBrlSql = async (strings, ...values) => {
    const q = strings.join("?");
    brlQueries.push({ q, values });
    if (/SELECT order_id FROM brl_delivery_jobs/i.test(q)) return [];
    if (/FROM cakto_webhook_orders/i.test(q)) return [];
    if (/INSERT INTO brl_delivery_jobs/i.test(q)) return [];
    if (/UPDATE brl_delivery_jobs AS t/i.test(q)) {
      return [{
        order_id: "brl:q-1",
        raw_order_id: "q-1",
        customer_email: "a@example.com",
        prev_status: "partial_error",
        prev_areas_state: "[]",
        prev_ga4_skipped: true,
        prev_legacy_license_skipped: true,
        prev_side_effects_attempts: 3,
        lease_token: "00000000-0000-4000-8000-000000000001"
      }];
    }
    return [{ order_id: "brl:q-1", ga4_sent: false, ga4_skipped: false, legacy_license_sent: false, legacy_license_skipped: false }];
  };

  const claimed = await claimBrlJobForWebhook(fakeBrlSql, {
    orderId: "brl:q-1",
    rawOrderId: "q-1",
    customerEmail: "a@example.com",
    areas: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1 }]
  });
  const resumeSql = brlQueries.find((x) => /UPDATE brl_delivery_jobs AS t/i.test(x.q))?.q || "";
  assert.match(resumeSql, /ga4_skipped/i);
  assert.match(resumeSql, /legacy_license_skipped/i);
  assert.match(resumeSql, /side_effects_attempts/i);
  assert.equal(claimed.job.ga4Skipped, true);
  assert.equal(claimed.job.legacyLicenseSkipped, true);
  assert.equal(claimed.job.sideEffectsAttempts, 3);

  brlQueries.length = 0;
  const lt = "00000000-0000-4000-8000-000000000001";
  await checkpointBrlAreasState(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt, areasState: [] });
  await markBrlOrderVerifiedPaid(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt });
  await updateBrlJobCustomerEmail(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt, customerEmail: "b@example.com" });
  await getBrlJobSideEffectState(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt });
  await markBrlSideEffects(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt, ga4Sent: true });
  await saveBrlJobOutcome(fakeBrlSql, { orderId: "brl:q-1", leaseToken: lt, areasState: [], overallStatus: "enrolled_v3", attemptCount: 0, pollCount: 0, sideEffectsAttempts: 2 });
  assert.equal(brlQueries.length, 6);
  for (const entry of brlQueries) {
    assert.match(entry.q, /lease_expires_at\s+IS\s+NOT\s+NULL\s+AND\s+lease_expires_at\s*>\s*NOW\(\)/i);
  }
  assert.match(brlQueries[5].q, /GREATEST\s*\(\s*side_effects_attempts/i);

  // USD store
  const usdQueries = [];
  const fakeUsdSql = async (strings) => {
    const q = strings.join("?");
    usdQueries.push(q);
    return [{ order_id: "usd:q-1" }];
  };
  await checkpointAreasState(fakeUsdSql, { orderId: "usd:q-1", leaseToken: lt, areasState: [] });
  await saveJobOutcome(fakeUsdSql, { orderId: "usd:q-1", leaseToken: lt, areasState: [], overallStatus: "enrolled_v3", attemptCount: 0, pollCount: 0 });
  for (const q of usdQueries) {
    assert.match(q, /lease_expires_at\s+IS\s+NOT\s+NULL\s+AND\s+lease_expires_at\s*>\s*NOW\(\)/i);
  }

  // USD engine expired active invite
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
  let usdExpPosts = 0;
  const usdExp = await executeDeliveryJob({
    job: {
      orderId: "usd:exp-1",
      customerEmail: "buyer@example.com",
      prevStatus: "invited_pending",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: [{
        irId: "fender-ultra-2",
        memberAreaId: AREA_1,
        status: "invited_pending",
        inviteSent: true,
        inviteExpiresAt: "2026-12-01T00:00:00.000Z",
        postDispatchedAt: "2026-11-24T00:00:00.000Z"
      }]
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { usdExpPosts += 1; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: true, status: "active", invitationId: "inv-1", expiresAt: "2026-12-01T00:00:00.000Z" })
  });
  assert.equal(usdExpPosts, 0);
  assert.equal(usdExp.overallStatus, "invite_manual_required");
  assert.equal(usdExp.areasState[0].lastError, "invite_expired");
});

test("P1-6: reconcilers BRL/USD contabilizam erros/fencedOut, não rebaixam pedido entregue, aplicam backoff em 401 e propagam failureKind", async () => {
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");

  // USD defer returning saved:false, fencedOut:false MUST increment errors & ok=false
  const usdDeferFail = await reconcileUsdDeliveries({
    nowMs,
    deadlineMs: -1,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [
      { orderId: "usd:d-err", customerEmail: "a@example.com", leaseToken: "lt-1", prevStatus: "failed", areasState: [] },
      { orderId: "usd:d-fn", customerEmail: "b@example.com", leaseToken: "lt-2", prevStatus: "failed", areasState: [] }
    ],
    getAccessToken: async () => "tok",
    saveOutcome: async (_s, out) => (out.orderId === "usd:d-err" ? { saved: false, fencedOut: false } : { saved: false, fencedOut: true }),
    mirrorLegacy: async () => {}
  });
  assert.equal(usdDeferFail.ok, false);
  assert.equal(usdDeferFail.errors, 1);
  assert.equal(usdDeferFail.fencedOut, 1);

  // USD 401 persistent -> ok=false, failureKind='cakto_error', backendHealthy=true, backoff nextRetryAt > nowMs
  const usdSaved = [];
  const usd401 = await reconcileUsdDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [
      { orderId: "usd:401-1", customerEmail: "1@example.com", leaseToken: "l1", prevStatus: "failed", attemptCount: 0, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a1" }]) },
      { orderId: "usd:401-2", customerEmail: "2@example.com", leaseToken: "l2", prevStatus: "failed", attemptCount: 0, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a2" }]) },
      { orderId: "usd:401-3", customerEmail: "3@example.com", leaseToken: "l3", prevStatus: "failed", attemptCount: 0, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a3" }]) }
    ],
    getAccessToken: async () => "tok",
    clearTokenCache: () => {},
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { throw Object.assign(new Error("401"), { status: 401 }); },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_s, out) => { usdSaved.push(out); return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(usd401.ok, false);
  assert.equal(usd401.failureKind, "cakto_error");
  assert.equal(usd401.backendHealthy, true);
  const usdDef = usdSaved.find((s) => s.orderId === "usd:401-3");
  assert.ok(Date.parse(usdDef.nextRetryAt) > nowMs, "401 defer must use backoff > nowMs");

  // BRL: prevStatus='processing' with all areas enrolled_active MUST NOT downgrade on defer, getToken error or order_not_paid
  const brlSaved = [];
  await reconcileBrlDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:crash-enr" }, {
      prevStatus: "processing",
      orderVerifiedPaid: true,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => { throw Object.assign(new Error("oauth 503"), { status: 503 }); },
    saveOutcome: async (_s, out) => { brlSaved.push(out); return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(brlSaved[0].overallStatus, "enrolled_v3");

  // BRL: order fetch returns null (fails) on enrolled_v3 -> MUST NOT increment sideEffectsAttempts
  let savedNoBurn = null;
  await reconcileBrlDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:noburn" }, {
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: true,
      sideEffectsAttempts: 2,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => "tok",
    fetchOrder: async () => { throw Object.assign(new Error("cakto 503"), { status: 503 }); },
    saveOutcome: async (_s, out) => { savedNoBurn = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(savedNoBurn.sideEffectsAttempts, 2);
  assert.ok(Date.parse(savedNoBurn.sideEffectsNextRetryAt) > nowMs);

  // BRL: epoch=2 (or prevStatus='processing') forces preflight GET before POST
  let brlGetCalls = 0;
  let brlPostCalls = 0;
  await reconcileBrlDeliveries({
    nowMs,
    epoch: 2,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:ep2" }, {
      prevStatus: "pending_retry",
      orderVerifiedPaid: true,
      ga4Skipped: true,
      legacyLicenseSkipped: true,
      areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_1 }])
    })],
    getAccessToken: async () => "tok",
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => { brlGetCalls += 1; return { found: true, status: "active" }; },
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => { brlPostCalls += 1; return { status: "completed", summary: { criados: 1 } }; },
    saveOutcome: async () => ({ saved: true, fencedOut: false }),
    mirrorLegacy: async () => {}
  });
  assert.equal(brlGetCalls, 1);
  assert.equal(brlPostCalls, 0);

  // BRL: 401 abort returns ok=false, failureKind='cakto_error', backendHealthy=true
  const brl401Saved = [];
  const brl401 = await reconcileBrlDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [
      makeBrlJob({ orderId: "brl:401-1" }, { prevStatus: "failed", orderVerifiedPaid: true }),
      makeBrlJob({ orderId: "brl:401-2" }, { prevStatus: "failed", orderVerifiedPaid: true }),
      makeBrlJob({ orderId: "brl:401-3" }, { prevStatus: "failed", orderVerifiedPaid: true })
    ],
    getAccessToken: async () => "tok",
    clearTokenCache: () => {},
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { throw Object.assign(new Error("401"), { status: 401 }); },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_s, out) => { brl401Saved.push(out); return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(brl401.ok, false);
  assert.equal(brl401.failureKind, "cakto_error");
  assert.equal(brl401.backendHealthy, true);
  assert.ok(Date.parse(brl401Saved.find((s) => s.orderId === "brl:401-3").nextRetryAt) > nowMs);
});

test("P1-6: processor rejeita prefixo usd:/brl:, preserva flags no defer, inclui failureKind e passa epoch/backend ao markWake; checkout USD falha sem webhookId em managed; rate-limit sanitiza log e suporta failClosed", async () => {
  const secret = "wh-secret-hardening";
  const nowSec = 1_798_000_000;

  // Prefix rejection
  const prefBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "usd:spoof-1", status: "paid", customer: { email: "x@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
  });
  const prefRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(prefBody, secret, nowSec), body: prefBody },
    { secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {} }
  );
  assert.equal(prefRes.statusCode, 400);

  // deferClaimedWebhookJob forwards ga4Skipped, legacyLicenseSkipped, sideEffectsAttempts + markWake gets epoch/backend
  let wakeArg = null;
  let deferSaved = null;
  const defBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-def-flags", status: "paid", customer: { email: "x@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
  });
  const defRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(defBody, secret, nowSec), body: defBody },
    {
      secret,
      nowSeconds: nowSec,
      epoch: 4,
      routingMode: "managed",
      backend: "oracle-local",
      withOwnership: async ({ fn }) => ({
        admitted: true,
        epoch: 4,
        value: await fn({ epoch: 4, backend: "oracle-local", assertStillOwner: async () => true })
      }),
      requestDeadlineMs: 0,
      markWake: async (opts) => { wakeArg = opts; },
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({
        action: "resume",
        job: makeBrlJob(rec, { prevStatus: "partial_error", ga4Skipped: true, legacyLicenseSkipped: true, sideEffectsAttempts: 5 })
      }),
      saveOutcome: async (_s, out) => { deferSaved = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(defRes.statusCode, 202);
  assert.deepEqual(wakeArg, { epoch: 4, backend: "oracle-local" });
  assert.equal(deferSaved.ga4Skipped, true);
  assert.equal(deferSaved.legacyLicenseSkipped, true);
  assert.equal(deferSaved.sideEffectsAttempts, 5);

  // DB unavailable includes failureKind='backend_db_unavailable'
  const dbRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(defBody, secret, nowSec), body: defBody },
    { secret, nowSeconds: nowSec, getSql: () => { throw new Error("neon down"); } }
  );
  assert.equal(dbRes.statusCode, 500);
  assert.equal(JSON.parse(dbRes.body).failureKind, "backend_db_unavailable");

  // USD checkout fails closed 503 when managed (or requireWebhookId) and webhookId is missing
  let offerCalls = 0;
  const noWhRes = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      routingMode: "managed",
      backend: "neon",
      withOwnership: async ({ fn }) => ({ admitted: true, value: await fn({ epoch: 1, backend: "neon", assertStillOwner: async () => true }) }),
      webhookId: "",
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => null,
      checkRateLimit: async () => ({ allowed: true }),
      getAccessToken: async () => "tok",
      createOffer: async () => { offerCalls += 1; return { productId: "p", offerId: "o", checkoutUrl: "https://pay.cakto.com.br/o" }; }
    }
  );
  assert.equal(noWhRes.status, 503);
  assert.equal(offerCalls, 0);

  // rate-limit sanitizes error message and respects failClosed
  const cap = captureConsole("error");
  try {
    const rlOpen = await evaluateCheckoutRateLimit(
      new Request("https://tbbassir.com.br/"),
      async () => { throw Object.assign(new Error("password=SUPER_SECRET_123 params: victim@x.com"), { code: "08006" }); },
      "checkout-brl"
    );
    assert.equal(rlOpen.allowed, true);
    assert.ok(cap.logs.every((l) => !l.includes("SUPER_SECRET_123") && !l.includes("victim@x.com")));
    assert.ok(cap.logs.some((l) => l.includes("08006")));

    const rlClosed = await evaluateCheckoutRateLimit(
      new Request("https://tbbassir.com.br/"),
      async () => { throw Object.assign(new Error("db down"), { code: "08006" }); },
      "checkout-brl",
      undefined,
      { failClosed: true }
    );
    assert.equal(rlClosed.allowed, false);
    assert.equal(rlClosed.failedClosed, true);
  } finally {
    cap.restore();
  }
});

test("Fix Wave C / P0-1: reconcilers BRL e USD capturam falhas pré-efeito de DB sem lançar exceção e retornam noSideEffect=true", async () => {
  const cases = [
    { name: "getSql", deps: { getSql: () => { throw Object.assign(new Error("secret_dsn=foo"), { code: "08006" }); } } },
    { name: "ensureSchema", deps: { getSql: () => ({}), ensureSchema: async () => { throw Object.assign(new Error("schema fail"), { code: "57P03" }); } } },
    { name: "claimDueJobs", deps: { getSql: () => ({}), ensureSchema: async () => {}, claimDueJobs: async () => { throw Object.assign(new Error("claim fail"), { code: "08001" }); } } }
  ];

  for (const c of cases) {
    const brlRes = await reconcileBrlDeliveries(c.deps);
    assert.equal(brlRes.ok, false, `BRL ${c.name} ok`);
    assert.equal(brlRes.claimed, 0, `BRL ${c.name} claimed`);
    assert.equal(brlRes.failureKind, "backend_db_unavailable", `BRL ${c.name} failureKind`);
    assert.equal(brlRes.noSideEffect, true, `BRL ${c.name} noSideEffect`);
    assert.doesNotMatch(String(brlRes.error || ""), /secret_dsn/);

    const usdRes = await reconcileUsdDeliveries(c.deps);
    assert.equal(usdRes.ok, false, `USD ${c.name} ok`);
    assert.equal(usdRes.claimed, 0, `USD ${c.name} claimed`);
    assert.equal(usdRes.failureKind, "backend_db_unavailable", `USD ${c.name} failureKind`);
    assert.equal(usdRes.noSideEffect, true, `USD ${c.name} noSideEffect`);
    assert.doesNotMatch(String(usdRes.error || ""), /secret_dsn/);
  }
});

test("Fix Wave C / P0-2: checkouts liberam opId CAS em falhas pré-efeito, mantêm uncertain após createOffer e os 4 ingressos tratam TB_SQL_BACKEND inválido", async () => {
  const mkStore = () => createMemoryOwnershipStore({
    version: 1,
    epoch: 2,
    status: "active",
    backend: "oracle-local",
    operations: {}
  });
  const mkReq = (url, irIds) => new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ irIds })
  });

  // BRL checkout pre-effect failures release CAS opId cleanly
  const brlPreCases = [
    { name: "getSql", kind: "backend_db_unavailable", over: { getSql: () => { throw new Error("db down"); } } },
    { name: "ensureSchema", kind: "backend_db_unavailable", over: { getSql: () => ({}), ensureSchema: async () => { throw new Error("ddl fail"); } } },
    { name: "findCached", kind: "backend_db_unavailable", over: { getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => { throw new Error("select fail"); } } },
    { name: "rateLimit", kind: "backend_db_unavailable", over: { getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => null, checkRateLimit: async () => { throw new Error("rl fail"); } } },
    { name: "getToken", kind: "cakto_error", over: { getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => null, checkRateLimit: async () => ({ allowed: true }), getAccessToken: async () => { throw Object.assign(new Error("oauth 503"), { status: 503 }); } } }
  ];
  for (const c of brlPreCases) {
    const store = mkStore();
    const res = await createCartCheckoutHandler(
      mkReq("https://tbbassir.com.br/.netlify/functions/create-cart-checkout", ["fodera", "sadowsky-m5"]),
      { routingMode: "managed", backend: "oracle-local", ownershipStore: store, opId: `brl-pre-${c.name}`, ...c.over }
    );
    assert.equal(res.status, 503, `BRL checkout ${c.name} status`);
    const body = await res.json();
    assert.equal(body.failureKind, c.kind, `BRL checkout ${c.name} failureKind`);
    const state = (await store.getWithMetadata("owner")).data;
    assert.equal(Object.keys(state.operations).length, 0, `BRL checkout ${c.name} must release opId`);
  }

  // BRL checkout error during createOffer keeps uncertain=true
  {
    const store = mkStore();
    const res = await createCartCheckoutHandler(
      mkReq("https://tbbassir.com.br/.netlify/functions/create-cart-checkout", ["fodera", "sadowsky-m5"]),
      {
        routingMode: "managed",
        backend: "oracle-local",
        ownershipStore: store,
        opId: "brl-post-offer",
        getSql: () => ({}),
        ensureSchema: async () => {},
        findCached: async () => null,
        checkRateLimit: async () => ({ allowed: true }),
        getAccessToken: async () => "tok",
        createOffer: async () => { throw new Error("network cut during offer"); }
      }
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.skipped, "ownership_uncertain");
    const state = (await store.getWithMetadata("owner")).data;
    assert.equal(state.operations["brl-post-offer"]?.state, "uncertain");
  }

  // USD checkout pre-effect failures release CAS opId cleanly
  const usdPreCases = [
    { name: "getSql", kind: "backend_db_unavailable", over: { webhookId: "wh-1", getSql: () => { throw new Error("db down"); } } },
    { name: "ensureSchema", kind: "backend_db_unavailable", over: { webhookId: "wh-1", getSql: () => ({}), ensureSchema: async () => { throw new Error("ddl fail"); } } },
    { name: "findCached", kind: "backend_db_unavailable", over: { webhookId: "wh-1", getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => { throw new Error("select fail"); } } },
    { name: "rateLimit", kind: "backend_db_unavailable", over: { webhookId: "wh-1", getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => null, checkRateLimit: async () => { throw new Error("rl fail"); } } },
    { name: "missingCreds", kind: "cakto_error", over: { webhookId: "wh-1", clientId: "", clientSecret: "", getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => null, checkRateLimit: async () => ({ allowed: true }) } },
    { name: "getToken", kind: "cakto_error", over: { webhookId: "wh-1", getSql: () => ({}), ensureSchema: async () => {}, findCached: async () => null, checkRateLimit: async () => ({ allowed: true }), getAccessToken: async () => { throw Object.assign(new Error("oauth 503"), { status: 503 }); } } }
  ];
  for (const c of usdPreCases) {
    const store = mkStore();
    const res = await createUsdCartCheckoutHandler(
      mkReq("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", ["fender-ultra-2", "sadowsky-metroline"]),
      { routingMode: "managed", backend: "oracle-local", ownershipStore: store, opId: `usd-pre-${c.name}`, ...c.over }
    );
    assert.equal(res.status, 503, `USD checkout ${c.name} status`);
    const body = await res.json();
    assert.equal(body.failureKind, c.kind, `USD checkout ${c.name} failureKind`);
    const state = (await store.getWithMetadata("owner")).data;
    assert.equal(Object.keys(state.operations).length, 0, `USD checkout ${c.name} must release opId`);
  }

  // USD checkout error during createOffer keeps uncertain=true
  {
    const store = mkStore();
    const res = await createUsdCartCheckoutHandler(
      mkReq("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", ["fender-ultra-2", "sadowsky-metroline"]),
      {
        routingMode: "managed",
        backend: "oracle-local",
        ownershipStore: store,
        opId: "usd-post-offer",
        webhookId: "wh-1",
        getSql: () => ({}),
        ensureSchema: async () => {},
        findCached: async () => null,
        checkRateLimit: async () => ({ allowed: true }),
        getAccessToken: async () => "tok",
        createOffer: async () => { throw new Error("network cut during offer"); }
      }
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.skipped, "ownership_uncertain");
    const state = (await store.getWithMetadata("owner")).data;
    assert.equal(state.operations["usd-post-offer"]?.state, "uncertain");
  }

  // Invalid TB_SQL_BACKEND returns 503 ownership_invalid in all 4 entrypoints
  const prevBackend = process.env.TB_SQL_BACKEND;
  const secret = "wh-secret-hardening";
  const nowSec = 1_798_000_000;
  process.env.TB_SQL_BACKEND = "bogus_backend";
  try {
    const brlBody = JSON.stringify({ event: "purchase_approved", data: { id: "b-inv", status: "paid", customer: { email: "a@example.com" }, offer: { name: KIT_OFFER_2 } } });
    const usdBody = JSON.stringify({ event: "purchase_approved", data: { id: "u-inv", status: "paid", customer: { email: "a@example.com" }, offer: { name: USD_OFFER_2 } } });
    const responses = await Promise.all([
      handleCaktoWebhookRequest(new Request("https://tbbassir.com.br/brl", { method: "POST", headers: makeSignedHeaders(brlBody, secret, nowSec), body: brlBody }), { secret, nowSeconds: nowSec }),
      processUsdWebhookRequest(new Request("https://tbbassir.com.br/usd", { method: "POST", headers: makeSignedHeaders(usdBody, secret, nowSec), body: usdBody }), { secret, nowSeconds: nowSec }),
      createCartCheckoutHandler(mkReq("https://tbbassir.com.br/chk-brl", ["fodera", "sadowsky-m5"])),
      createUsdCartCheckoutHandler(mkReq("https://tbbassir.com.br/chk-usd", ["fender-ultra-2", "sadowsky-metroline"]))
    ]);
    for (const r of responses) {
      assert.equal(r.status, 503);
      const j = await r.json();
      assert.equal(j.skipped, "ownership_invalid");
      assert.equal(j.failureKind, "ownership_blocked");
    }
  } finally {
    if (prevBackend === undefined) delete process.env.TB_SQL_BACKEND;
    else process.env.TB_SQL_BACKEND = prevBackend;
  }
});

test("Fix Wave C / P1-3: withTimeout não gera unhandledRejection quando work rejeita após timeout", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await assert.rejects(
      () => withTimeout(
        () => new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error("late failure")), 140);
        }),
        100,
        "late_timeout"
      ),
      (err) => err?.isTimeout === true
    );
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("Fix Wave C / P1-4: wrappers default de sendGa4 encaminham signal/timeoutMs e Supabase writer usa abortSignal e marca uncertain em erro ambíguo", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevGaId = process.env.GA4_MEASUREMENT_ID;
  const prevGaSec = process.env.GA4_API_SECRET;
  const prevFetch = globalThis.fetch;
  process.env.SUPABASE_URL = "https://mock.supabase.local";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-key";
  process.env.GA4_MEASUREMENT_ID = "G-WAVE-C";
  process.env.GA4_API_SECRET = "sec-wave-c";

  try {
    // abortSignal forwarded on main insert and 42703 fallback
    const signals = [];
    const extController = new AbortController();
    const writer = createDefaultBrlLegacyLicenseWriter({
      clientFactory: () => ({
        from: () => ({
          insert: (rec) => {
            let receivedSignal = null;
            const builder = {
              abortSignal(sig) {
                receivedSignal = sig;
                signals.push({ hasOrderId: "order_id" in rec, signal: sig });
                return builder;
              },
              then(resolve, reject) {
                const res = "order_id" in rec
                  ? { error: { code: "42703", message: "column order_id does not exist" } }
                  : { error: null };
                return Promise.resolve(res).then(resolve, reject);
              }
            };
            return builder;
          }
        })
      })
    });
    const fbRes = await writer({ order_id: "o-sig", email: "a@example.com", token: "t" }, { signal: extController.signal });
    assert.equal(fbRes.ok, true);
    assert.equal(signals.length, 2);
    assert.equal(signals[0].hasOrderId, true);
    assert.equal(signals[0].signal, extController.signal);
    assert.equal(signals[1].hasOrderId, false);
    assert.equal(signals[1].signal, extController.signal);

    // 23505 stays deduplicated
    const dupWriter = createDefaultBrlLegacyLicenseWriter({
      clientFactory: () => ({
        from: () => ({ insert: async () => ({ error: { code: "23505" } }) })
      })
    });
    assert.deepEqual(await dupWriter({ order_id: "dup", email: "a@example.com", token: "t" }), { skipped: false, ok: true, deduplicated: true });

    // Ambiguous errors (5xx / timeout / network / ECONN / socket) set uncertain=true
    const ambiguousErrors = [
      { status: 502, message: "Bad Gateway" },
      { isTimeout: true, message: "timed out" },
      { message: "TypeError: fetch failed" },
      { message: "ECONNRESET while writing" },
      { message: "socket hang up" }
    ];
    for (const rawErr of ambiguousErrors) {
      const ambWriter = createDefaultBrlLegacyLicenseWriter({
        clientFactory: () => ({
          from: () => ({ insert: async () => ({ error: { ...rawErr } }) })
        })
      });
      await assert.rejects(
        () => ambWriter({ order_id: "o-amb", email: "a@example.com", token: "t" }),
        (err) => err?.uncertain === true
      );
    }

    // Default sendGa4 wrappers in cakto-webhook.js and reconcile-brl-deliveries.mjs forward signal
    let ga4WebhookSignal = null;
    let ga4ReconcileSignal = null;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("google-analytics.com")) {
        if (!ga4WebhookSignal) ga4WebhookSignal = init?.signal || null;
        else ga4ReconcileSignal = init?.signal || null;
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const secret = "wh-secret-hardening";
    const nowSec = 1_798_000_000;
    const whBody = JSON.stringify({
      event: "purchase_approved",
      data: { id: "ga4-fwd-wh", status: "paid", amount: 50, customer: { email: "a@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    });
    await handleCaktoWebhookRequest(
      new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook", {
        method: "POST",
        headers: makeSignedHeaders(whBody, secret, nowSec),
        body: whBody
      }),
      {
        secret,
        nowSeconds: nowSec,
        getSql: () => ({}),
        ensureSchema: async () => {},
        findOrderItemsByOffer: async () => [],
        getAccessToken: async () => "tok",
        fetchOrder: async (_t, id) => ({ id, status: "paid", amount: 50, customer: { email: "a@example.com" }, offer: { name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
        claimJob: async (_s, rec) => ({ action: "new", job: makeBrlJob(rec, { orderVerifiedPaid: true, legacyLicenseSkipped: true }) }),
        checkpointAreas: async () => ({ saved: true }),
        importEmail: async () => ({ status: "completed", summary: { criados: 1 } }),
        saveLegacyLicense: null,
        saveOutcome: async () => ({ saved: true, fencedOut: false }),
        mirrorLegacy: async () => {}
      }
    );
    await reconcileBrlDeliveries({
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      claimDueJobs: async () => [makeBrlJob({ orderId: "brl:ga4-fwd-rec" }, {
        prevStatus: "enrolled_v3",
        orderVerifiedPaid: true,
        legacyLicenseSkipped: true,
        areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
      })],
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", amount: 50, customer: { email: "a@example.com" } }),
      saveLegacyLicense: null,
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {}
    });
    assert.ok(ga4WebhookSignal instanceof AbortSignal, "cakto-webhook default sendGa4 must forward AbortSignal");
    assert.ok(ga4ReconcileSignal instanceof AbortSignal, "reconcile-brl default sendGa4 must forward AbortSignal");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    if (prevGaId === undefined) delete process.env.GA4_MEASUREMENT_ID; else process.env.GA4_MEASUREMENT_ID = prevGaId;
    if (prevGaSec === undefined) delete process.env.GA4_API_SECRET; else process.env.GA4_API_SECRET = prevGaSec;
  }
});

test("Fix Wave C / P1-5: checkUsdMemberInvitation desempata active por expiresAt e usd-delivery-engine propaga nowMs", async () => {
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
  const invRes = await checkUsdMemberInvitation(
    "tok",
    AREA_1,
    "buyer@example.com",
    async () => new Response(JSON.stringify({
      results: [
        { id: "inv-exp", email: "buyer@example.com", status: "active", expires_at: "2026-12-01T00:00:00.000Z" },
        { id: "inv-older", email: "buyer@example.com", status: "active", expires_at: "2027-01-05T00:00:00.000Z" },
        { id: "inv-newer", email: "buyer@example.com", status: "active", expires_at: "2027-02-01T00:00:00.000Z" }
      ],
      next: null
    }), { status: 200 }),
    { nowMs }
  );
  assert.equal(invRes.invitationId, "inv-newer");

  let receivedNowMs = null;
  await executeDeliveryJob({
    job: {
      orderId: "usd:inv-now",
      customerEmail: "buyer@example.com",
      prevStatus: "invited_pending",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: [{ irId: "fender-ultra-2", memberAreaId: AREA_1, status: "invited_pending", inviteSent: true }]
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => {},
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async (_tok, _area, _email, _timeout, passedNow) => {
      receivedNowMs = passedNow;
      return { found: true, status: "active", invitationId: "inv-newer", expiresAt: "2027-02-01T00:00:00.000Z" };
    }
  });
  assert.equal(receivedNowMs, nowMs);
});

test("Fix Wave C / P1-6 e P1-9: caminhos residuais preservam enrolled_v3 sem queimar tentativas e incluem summary", async () => {
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
  const nowSec = Math.floor(nowMs / 1000);
  const secret = "wh-secret-hardening";

  // 1) reconcile-brl fetchOrder catch when !orderVerifiedPaid && isAllAreasEnrolled(job)
  let savedFetchErr = null;
  let mirroredFetchErr = null;
  await reconcileBrlDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:unver-enr" }, {
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: false,
      attemptCount: 1,
      sideEffectsAttempts: 2,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => "tok",
    fetchOrder: async () => { throw Object.assign(new Error("cakto 503"), { status: 503 }); },
    saveOutcome: async (_s, out) => { savedFetchErr = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async (_s, rec) => { mirroredFetchErr = rec; }
  });
  assert.equal(savedFetchErr.overallStatus, "enrolled_v3");
  assert.equal(savedFetchErr.attemptCount, 1);
  assert.equal(savedFetchErr.sideEffectsAttempts, 2);
  assert.equal(mirroredFetchErr.outcome.summary.count, 1);

  // 2) cakto-webhook-processor orderStatus !== 'paid' preserves enrolled_v3
  let procSaved = null;
  const body = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-np-enr", status: "paid", customer: { email: "a@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
  });
  const procRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(body, secret, nowSec), body },
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "refunded", customer: { email: "a@example.com" } }),
      claimJob: async (_s, rec) => ({
        action: "resume",
        job: makeBrlJob(rec, {
          prevStatus: "enrolled_v3",
          orderVerifiedPaid: false,
          areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
        })
      }),
      saveOutcome: async (_s, out) => { procSaved = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(procRes.statusCode, 200);
  assert.equal(procSaved.overallStatus, "enrolled_v3");
  assert.equal(procSaved.sideEffectsNextRetryAt, null);

  // 3) reconcile-brl getToken fail on isEnrolledRetry does not burn sideEffectsAttempts and includes summary
  let savedTokErr = null;
  let mirroredTokErr = null;
  await reconcileBrlDeliveries({
    nowMs,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:tok-noburn" }, {
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: true,
      sideEffectsAttempts: 3,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => { throw Object.assign(new Error("oauth 503"), { status: 503 }); },
    saveOutcome: async (_s, out) => { savedTokErr = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async (_s, rec) => { mirroredTokErr = rec; }
  });
  assert.equal(savedTokErr.overallStatus, "enrolled_v3");
  assert.equal(savedTokErr.sideEffectsAttempts, 3);
  assert.ok(Date.parse(savedTokErr.sideEffectsNextRetryAt) > nowMs);
  assert.equal(mirroredTokErr.outcome.summary.count, 1);
});

test("Fix Wave C / P1-7: processLegacyNonV3Order respeita assertStillOwner antes de claimOrder e markOrderResult", async () => {
  const secret = "wh-secret-hardening";
  const nowSec = 1_798_000_000;
  const legBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "leg-fence-1", status: "paid", customer: { email: "l@example.com" }, product: { id: "non-v3", name: "Legacy" } }
  });

  // Lose ownership before claimOrder
  let touched = 0;
  const beforeRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(legBody, secret, nowSec), body: legBody },
    {
      secret,
      nowSeconds: nowSec,
      assertStillOwner: async () => false,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      findOrderItems: async () => [],
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "leg-fence-1", status: "paid", customer: { email: "l@example.com" }, product: { id: "non-v3", name: "Legacy" } }),
      claimOrder: async () => { touched += 1; return true; },
      markOrderResult: async () => { touched += 1; },
      sendGa4: async () => { touched += 1; return { ok: true }; }
    }
  );
  assert.equal(beforeRes.statusCode, 200);
  assert.equal(JSON.parse(beforeRes.body).fencedOut, true);
  assert.equal(touched, 0);

  // Lose ownership after claimOrder / inside side effects -> markOrderResult MUST NOT run
  let marked = 0;
  let ownerCalls = 0;
  const afterRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(legBody, secret, nowSec), body: legBody },
    {
      secret,
      nowSeconds: nowSec,
      assertStillOwner: async () => {
        ownerCalls += 1;
        return ownerCalls <= 2; // pass before claimOrder and before upsertBuyer, lose before GA4
      },
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      findOrderItems: async () => [],
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "leg-fence-1", status: "paid", customer: { email: "l@example.com" }, product: { id: "non-v3", name: "Legacy" } }),
      claimOrder: async () => true,
      markOrderResult: async () => { marked += 1; },
      sendGa4: async () => ({ ok: true })
    }
  );
  assert.equal(afterRes.statusCode, 200);
  assert.equal(JSON.parse(afterRes.body).fencedOut, true);
  assert.equal(marked, 0);
});

test("Fix Wave C / P1-8: engines BRL e USD revalidam assertStillOwner e deadline entre ondas de concorrência", async () => {
  const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
  const eightAreas = Array.from({ length: 8 }, (_, i) => ({ irId: `ir-${i}`, memberAreaId: `area-${i}` }));

  // BRL: lose ownership after first wave (4 POSTs)
  let brlPosts = 0;
  let brlOwnerOk = true;
  const brlLost = await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:wave-own", customerEmail: "c@example.com" }, {
      areasState: buildInitialBrlAreasState(eightAreas)
    }),
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    assertStillOwner: async () => brlOwnerOk,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      brlPosts += 1;
      await new Promise((r) => setTimeout(r, 15));
      brlOwnerOk = false;
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.equal(brlLost.fencedOut, true);
  assert.equal(brlLost.ownerLost, true);
  assert.ok(brlPosts <= 4, `BRL second wave should not run after owner lost, got ${brlPosts}`);

  // BRL: deadline expires after first wave -> remaining areas keep postDispatchedAt and error=deadline_before_import
  const brlDeadline = Date.now() + 1100;
  let brlDeadlinePosts = 0;
  const brlDlRes = await executeBrlDeliveryJob({
    job: makeBrlJob({ orderId: "brl:wave-dl", customerEmail: "c@example.com" }, {
      areasState: buildInitialBrlAreasState(eightAreas)
    }),
    token: "tok",
    deadlineAt: brlDeadline,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      brlDeadlinePosts += 1;
      await new Promise((r) => setTimeout(r, 160));
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.ok(brlDeadlinePosts <= 4, `BRL deadline wave should stop, got ${brlDeadlinePosts}`);
  const brlDeferred = brlDlRes.areasState.filter((a) => a.lastError === "deadline_before_import");
  assert.ok(brlDeferred.length >= 4);
  assert.ok(brlDeferred.every((a) => Boolean(a.postDispatchedAt)));

  // USD: lose ownership after first wave (4 POSTs)
  let usdPosts = 0;
  let usdOwnerOk = true;
  const usdLost = await executeDeliveryJob({
    job: {
      orderId: "usd:wave-own",
      customerEmail: "c@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: buildInitialAreasState(eightAreas)
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    assertStillOwner: async () => usdOwnerOk,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      usdPosts += 1;
      await new Promise((r) => setTimeout(r, 15));
      usdOwnerOk = false;
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.equal(usdLost.fencedOut, true);
  assert.equal(usdLost.ownerLost, true);
  assert.ok(usdPosts <= 4, `USD second wave should not run after owner lost, got ${usdPosts}`);

  // USD: deadline expires after first wave
  const usdDeadline = Date.now() + 1100;
  let usdDeadlinePosts = 0;
  const usdDlRes = await executeDeliveryJob({
    job: {
      orderId: "usd:wave-dl",
      customerEmail: "c@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      areasState: buildInitialAreasState(eightAreas)
    },
    token: "tok",
    deadlineAt: usdDeadline,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    importEmail: async () => {
      usdDeadlinePosts += 1;
      await new Promise((r) => setTimeout(r, 160));
      return { status: "completed", summary: { criados: 1 } };
    }
  });
  assert.ok(usdDeadlinePosts <= 4, `USD deadline wave should stop, got ${usdDeadlinePosts}`);
  const usdDeferred = usdDlRes.areasState.filter((a) => a.lastError === "deadline_before_import");
  assert.ok(usdDeferred.length >= 4);
  assert.ok(usdDeferred.every((a) => Boolean(a.postDispatchedAt)));
});

test("Fix Wave C / P2: cakto-webhook-usd rejeita prefixo usd:/brl: (400) e BRL webhook/reconciler reportam sideEffectAmbiguous=true", async () => {
  const secret = "wh-secret-hardening";
  const nowSec = 1_798_000_000;

  for (const badId of ["usd:spoof", "brl:spoof"]) {
    const body = JSON.stringify({
      event: "purchase_approved",
      data: { id: badId, status: "paid", customer: { email: "a@example.com" }, offer: { id: "o1", name: USD_OFFER_2 } }
    });
    const res = await processUsdWebhookRequest(
      new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", {
        method: "POST",
        headers: makeSignedHeaders(body, secret, nowSec),
        body
      }),
      { secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {} }
    );
    assert.equal(res.status, 400, `USD must reject ${badId}`);
  }

  // BRL webhook reports sideEffectAmbiguous: true
  const brlBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-amb-resp", status: "paid", customer: { email: "a@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
  });
  const whRes = await processCaktoWebhookEvent(
    { httpMethod: "POST", headers: makeSignedHeaders(brlBody, secret, nowSec), body: brlBody },
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: "a@example.com" }, offer: { name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      claimJob: async (_s, rec) => ({ action: "new", job: makeBrlJob(rec, { orderVerifiedPaid: true }) }),
      checkpointAreas: async () => ({ saved: true }),
      importEmail: async () => ({ status: "completed", summary: { criados: 1 } }),
      saveLegacyLicense: async () => { throw Object.assign(new Error("uncertain"), { uncertain: true }); },
      sendGa4: async () => ({ ok: true }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(JSON.parse(whRes.body).sideEffectAmbiguous, true);

  // BRL reconciler reports sideEffectAmbiguous: true
  const recRes = await reconcileBrlDeliveries({
    nowMs: nowSec * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [makeBrlJob({ orderId: "brl:amb-resp" }, {
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: true,
      areasState: [{ irId: "sadowsky-metroline", memberAreaId: AREA_1, status: "enrolled_active" }]
    })],
    getAccessToken: async () => "tok",
    fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: "a@example.com" } }),
    saveLegacyLicense: async () => { throw Object.assign(new Error("uncertain"), { uncertain: true }); },
    sendGa4: async () => ({ ok: true }),
    saveOutcome: async () => ({ saved: true, fencedOut: false }),
    mirrorLegacy: async () => {}
  });
  assert.equal(recRes.results[0].sideEffectAmbiguous, true);
});
