import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";

import {
  resolveBrlCaktoCredentials,
  getBrlCaktoAccessToken,
  clearBrlCaktoCaches,
  clearBrlCaktoTokenCache,
  fetchBrlCaktoOrder,
  checkBrlMemberEnrollment,
  checkBrlMemberInvitation,
  importBrlMemberEmail
} from "../netlify/functions/lib/brl-cakto-client.mjs";
import { getCaktoAccessToken } from "../netlify/functions/lib/cakto-client.mjs";
import {
  createDefaultBrlLegacyLicenseWriter,
  runBrlOrderSideEffects
} from "../netlify/functions/lib/brl-side-effects.mjs";
import caktoWebhookDefault from "../netlify/functions/cakto-webhook.js";
import {
  PREFLIGHT_GRACE_MS,
  buildInitialBrlAreasState,
  classifyBrlEnrollmentResult,
  buildBrlTokenFailureOutcome,
  executeBrlDeliveryJob,
  computeNextBrlJobOutcome
} from "../netlify/functions/lib/brl-delivery-engine.mjs";
import {
  BRL_ACTIVE_STATUSES,
  BRL_TERMINAL_STATUSES,
  safeDbErrorTag,
  seedBrlAreasFromLegacyStatus
} from "../netlify/functions/lib/brl-delivery-store.mjs";
import { processCaktoWebhookEvent } from "../netlify/functions/lib/cakto-webhook-processor.mjs";
import {
  config as brlReconcileConfig,
  reconcileBrlDeliveries
} from "../netlify/functions/reconcile-brl-deliveries.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function signPayload(rawBody, timestamp, secret) {
  return `v1=${crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

function makeSignedEvent(payload, secret = "whsec-brl-test", nowSec = 1_798_000_000) {
  const rawBody = JSON.stringify(payload);
  return {
    httpMethod: "POST",
    body: rawBody,
    headers: {
      "content-type": "application/json",
      "x-cakto-timestamp": String(nowSec),
      "x-cakto-signature": signPayload(rawBody, String(nowSec), secret)
    }
  };
}

function makeFreshJob(rec, overrides = {}) {
  return {
    orderId: rec.orderId,
    rawOrderId: rec.rawOrderId || String(rec.orderId).replace(/^brl:/, ""),
    customerEmail: rec.customerEmail,
    caktoProductId: rec.caktoProductId || null,
    itemIds: rec.itemIds || [],
    areasState: buildInitialBrlAreasState(rec.areas || [], rec.nowIso),
    prevStatus: overrides.prevStatus || "processing",
    orderVerifiedPaid: Boolean(overrides.orderVerifiedPaid ?? rec.orderVerifiedPaid ?? false),
    ga4Sent: Boolean(overrides.ga4Sent ?? false),
    legacyLicenseSent: Boolean(overrides.legacyLicenseSent ?? false),
    attemptCount: Number(overrides.attemptCount ?? 0),
    pollCount: Number(overrides.pollCount ?? 0),
    maxAttempts: Number(overrides.maxAttempts ?? 8),
    maxPolls: Number(overrides.maxPolls ?? 12),
    leaseToken: overrides.leaseToken || crypto.randomUUID()
  };
}

const KIT_OFFER_2 = "Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): Sadowsky Metroline + TRB JP2";
const KIT_PRODUCT_ID = "c20b2029-6be6-4449-bfb5-132290161ab8";
const AREA_SADOWSKY = "fea580a0-9c08-4719-a51a-7f269fdfcb51";
const AREA_TRB = "f62966c3-1de2-4829-a4ba-78418f6efe26";

test("brl-cakto-client: timeout AbortController, paginação truncada, fetchOrder e zero vazamento de corpo", async () => {
  clearBrlCaktoCaches();
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (init?.signal?.aborted) return onAbort();
    init?.signal?.addEventListener("abort", onAbort, { once: true });
  });

  await assert.rejects(
    () => getBrlCaktoAccessToken(hangingFetch, { clientId: "cid", clientSecret: "sec", timeoutMs: 70, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );
  await assert.rejects(
    () => fetchBrlCaktoOrder("tok", "ord-1", hangingFetch, { timeoutMs: 70, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );
  await assert.rejects(
    () => checkBrlMemberEnrollment("tok", AREA_SADOWSKY, "a@example.com", hangingFetch, { timeoutMs: 70, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );
  await assert.rejects(
    () => checkBrlMemberInvitation("tok", AREA_SADOWSKY, "a@example.com", hangingFetch, { timeoutMs: 70, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );

  // Truncated pagination must throw lookup_truncated (never return found: false)
  let pages = 0;
  await assert.rejects(
    () => checkBrlMemberEnrollment("tok", AREA_SADOWSKY, "missing@example.com", async () => {
      pages += 1;
      return new Response(JSON.stringify({
        next: `https://mock.local/public_api/next?page=${pages + 1}`,
        results: [{ id: `e-${pages}`, status: "active", user: { email: `other${pages}@example.com` } }]
      }), { status: 200 });
    }, { timeoutMs: 1000, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.code === "lookup_truncated"
  );
  assert.equal(pages, 5);

  // Non-OK HTTP never leaks sensitive body snippet
  await assert.rejects(
    () => checkBrlMemberInvitation("tok", AREA_SADOWSKY, "secret-buyer@example.com", async () => (
      new Response(JSON.stringify({ detail: "LEAKED_TOKEN_OR_EMAIL secret-buyer@example.com" }), { status: 500 })
    ), { timeoutMs: 500, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.status === 500 && !String(err.message).includes("LEAKED_TOKEN") && !String(err.message).includes("secret-buyer")
  );

  // HTTP 400 refreshes stale cached plan; HTTP 500 never retries POST blindly
  let planCall = 0;
  let importPostCount = 0;
  await importBrlMemberEmail("tok", "area-p", "u@example.com", async (url, init) => {
    if (String(url).endsWith("/access-plans/")) {
      return new Response(JSON.stringify({ results: [{ id: "plan-stale", is_default: true, status: "active" }] }), { status: 200 });
    }
    if (init?.method === "POST") {
      return new Response(JSON.stringify({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }), { status: 200 });
    }
    return new Response("", { status: 404 });
  }, { baseUrl: "https://mock.local/public_api" });

  const recovered = await importBrlMemberEmail("tok", "area-p", "u2@example.com", async (url, init) => {
    if (String(url).endsWith("/access-plans/")) {
      planCall += 1;
      return new Response(JSON.stringify({ results: [{ id: "plan-fresh", is_default: true, status: "active" }] }), { status: 200 });
    }
    if (init?.method === "POST") {
      importPostCount += 1;
      const body = JSON.parse(init.body);
      if (body.access_plan === "plan-stale") return new Response("bad plan", { status: 400 });
      return new Response(JSON.stringify({ id: "imp-ok", status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }), { status: 200 });
    }
    return new Response("", { status: 404 });
  }, { baseUrl: "https://mock.local/public_api" });
  assert.equal(recovered.id, "imp-ok");
  assert.equal(planCall, 1);
  assert.equal(importPostCount, 2);

  let fiveHundredPosts = 0;
  await assert.rejects(
    () => importBrlMemberEmail("tok", "area-p", "u3@example.com", async () => {
      fiveHundredPosts += 1;
      return new Response("err", { status: 500, headers: { "retry-after": "180" } });
    }, { baseUrl: "https://mock.local/public_api" }),
    (err) => err?.status === 500 && err?.retryAfterSeconds === 180
  );
  assert.equal(fiveHundredPosts, 1, "must never blind-retry POST on HTTP 500");

  // Token cache clear trims clientId
  let oauthCalls = 0;
  const oauthFetch = async () => {
    oauthCalls += 1;
    return new Response(JSON.stringify({ access_token: `tok-${oauthCalls}`, expires_in: 3600 }), { status: 200 });
  };
  await getBrlCaktoAccessToken(oauthFetch, { clientId: " cid ", clientSecret: "sec", baseUrl: "https://mock.local/public_api" });
  clearBrlCaktoTokenCache({ clientId: "cid", baseUrl: "https://mock.local/public_api" });
  await getBrlCaktoAccessToken(oauthFetch, { clientId: "cid", clientSecret: "sec", baseUrl: "https://mock.local/public_api" });
  assert.equal(oauthCalls, 2);
});

test("brl-delivery-engine: classifica convite, processing, erro, vazio e convite active EXPIRADO (bug real Cakto)", () => {
  assert.equal(classifyBrlEnrollmentResult(undefined).status, "error");
  assert.equal(classifyBrlEnrollmentResult({ status: "processing", summary: { total: 1 } }).status, "async_processing");
  assert.equal(classifyBrlEnrollmentResult({ status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } }).status, "invited_pending");
  assert.equal(classifyBrlEnrollmentResult({ status: "completed", summary: { total: 1, criados: 0, convites: 0, ja_existe: 0, erros: 0 } }).status, "error");
  assert.equal(classifyBrlEnrollmentResult({ status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }).status, "enrolled_active");
  assert.equal(classifyBrlEnrollmentResult({ status: "completed", summary: { total: 1, criados: 0, convites: 0, ja_existe: 1, erros: 0 } }).status, "enrolled_active");
  assert.equal(classifyBrlEnrollmentResult({ status: "failed", summary: { total: 1, erros: 1 } }).status, "error");
  assert.ok(BRL_ACTIVE_STATUSES.includes("invited_pending"));
  assert.ok(BRL_TERMINAL_STATUSES.includes("order_not_paid"));
  assert.equal(safeDbErrorTag({ code: "40001", message: "params: leak@example.com" }), "40001");
});

test("brl-delivery-engine: convite status='active' com expires_at passado vira invite_manual_required (sem polling infinito nem re-POST)", async () => {
  const nowMs = Date.parse("2026-12-23T00:00:00.000Z");
  let postCount = 0;
  const job = {
    orderId: "brl:exp-1",
    customerEmail: "buyer@example.com",
    prevStatus: "invited_pending",
    attemptCount: 0,
    pollCount: 0,
    maxAttempts: 8,
    maxPolls: 12,
    leaseToken: crypto.randomUUID(),
    areasState: [{
      irId: "sadowsky-metroline",
      memberAreaId: AREA_SADOWSKY,
      status: "invited_pending",
      inviteSent: true,
      inviteSentAt: "2026-12-02T19:56:54.000Z",
      inviteId: "inv-exp",
      inviteExpiresAt: "2026-12-09T19:56:54.000Z",
      postDispatchedAt: "2026-12-02T19:56:54.000Z",
      importId: null,
      lastError: null,
      updatedAt: "2026-12-02T19:56:54.000Z"
    }]
  };

  const out = await executeBrlDeliveryJob({
    job,
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { postCount += 1; throw new Error("must not re-POST expired invite"); },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({
      found: true,
      status: "active",
      invitationId: "inv-exp",
      expiresAt: "2026-12-09T19:56:54.000Z"
    })
  });

  assert.equal(postCount, 0);
  assert.equal(out.overallStatus, "invite_manual_required");
  assert.equal(out.nextRetryAt, null);
  assert.equal(out.areasState[0].status, "invite_manual_required");
  assert.equal(out.areasState[0].lastError, "invite_expired");
});

test("brl-delivery-engine: preflight grace impede re-POST duplicado imediato, e áreas já ativas/convidadas nunca recebem novo POST", async () => {
  const nowMs = Date.parse("2026-12-23T00:00:00.000Z");
  const postedAreas = [];
  const job = {
    orderId: "brl:grace-1",
    customerEmail: "buyer@example.com",
    prevStatus: "partial_error",
    attemptCount: 1,
    pollCount: 0,
    maxAttempts: 8,
    maxPolls: 12,
    leaseToken: crypto.randomUUID(),
    areasState: [
      { irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY, status: "enrolled_active", inviteSent: false, postDispatchedAt: "2026-12-22T23:59:30.000Z", updatedAt: "2026-12-22T23:59:30.000Z" },
      { irId: "trb-jp2", memberAreaId: AREA_TRB, status: "error", inviteSent: false, postDispatchedAt: new Date(nowMs - 30_000).toISOString(), lastError: "cakto_timeout", updatedAt: "2026-12-22T23:59:30.000Z" }
    ]
  };

  const outGrace = await executeBrlDeliveryJob({
    job,
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async (_t, areaId) => { postedAreas.push(areaId); return { status: "completed", summary: { criados: 1 } }; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });
  assert.deepEqual(postedAreas, [], "must respect PREFLIGHT_GRACE_MS before re-POST");
  assert.equal(outGrace.overallStatus, "partial_error");
  assert.equal(outGrace.attemptCount, 1, "grace wait does not consume retry attempt");
  assert.equal(outGrace.lastError, "awaiting_preflight_grace");

  // After grace period elapses and read-only checks confirm absent, ONLY the missing area receives POST
  const outRetry = await executeBrlDeliveryJob({
    job: { ...job, areasState: outGrace.areasState },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs: nowMs + PREFLIGHT_GRACE_MS + 1000,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async (_t, areaId) => { postedAreas.push(areaId); return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });
  assert.deepEqual(postedAreas, [AREA_TRB], "must never re-POST already active area");
  assert.equal(outRetry.overallStatus, "enrolled_v3");
  assert.equal(outRetry.nextRetryAt, null);
});

test("processCaktoWebhookEvent: ingestão durável em lote antes de chamadas pesadas, prazo expirado, fetchOrder falho em A não derruba B", async () => {
  const nowSec = 1_798_000_000;
  const nowMs = nowSec * 1000;
  const claimed = [];
  const saved = [];
  let importCalls = 0;

  // 1) Deadline expirado com [a (duplicate), b (fresh)] -> b é ingerido duravelmente e adiado como 202 pending_retry
  const resDeadline = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: [
        { id: "a", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-a", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } },
        { id: "b", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-b", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
      ]
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 100,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_sql, rec) => {
        claimed.push(rec.orderId);
        return rec.orderId === "brl:a"
          ? { action: "duplicate", status: "enrolled_v3" }
          : { action: "fresh", job: makeFreshJob(rec) };
      },
      checkpointAreas: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: `${id}@example.com` }, offer: { id: `off-${id}`, name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => { importCalls += 1; return { status: "completed", summary: { criados: 1 } }; },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async (_sql, out) => { saved.push(out); return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {},
      sendGa4: async () => ({ skipped: true })
    }
  );
  assert.deepEqual(claimed, ["brl:a", "brl:b"]);
  assert.equal(importCalls, 0);
  assert.equal(resDeadline.statusCode, 202);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].orderId, "brl:b");
  assert.equal(saved[0].overallStatus, "pending_retry");

  // 2) Primeiro pedido lento: b é ingerido ANTES de a rodar importEmail
  const timeline = [];
  const resSlow = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: [
        { id: "slow-a", status: "paid", customer: { email: "sa@example.com" }, offer: { id: "off-sa", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } },
        { id: "wait-b", status: "paid", customer: { email: "sb@example.com" }, offer: { id: "off-sb", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
      ]
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 1200,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_sql, rec) => {
        timeline.push(`claim:${rec.orderId}`);
        return { action: "fresh", job: makeFreshJob(rec) };
      },
      checkpointAreas: async () => ({ saved: true }),
      markVerifiedPaid: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: id === "slow-a" ? "sa@example.com" : "sb@example.com" }, offer: { id: "off-x", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async (_t, _a, email) => {
        timeline.push(`import:${email}`);
        if (email === "sa@example.com") await new Promise((r) => setTimeout(r, 850));
        return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      sendGa4: async () => ({ skipped: true })
    }
  );
  assert.ok(timeline.indexOf("claim:brl:wait-b") < timeline.indexOf("import:sa@example.com"));
  assert.equal(resSlow.statusCode, 202);

  // 3) Minimal payload without email where fetchOrder(a) fails -> b STILL gets claimed and processed!
  const bEnrolled = [];
  const resFetchFail = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: [{ id: "min-a" }, { id: "min-b" }]
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_sql, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => {
        if (id === "min-a") throw new Error("timeout");
        return { id, status: "paid", customer: { email: "minb@example.com" }, offer: { id: "off-minb", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } };
      },
      importEmail: async (_t, areaId) => { bEnrolled.push(areaId); return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }; },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      sendGa4: async () => ({ skipped: true })
    }
  );
  assert.equal(resFetchFail.statusCode, 500);
  assert.equal(bEnrolled.length, 2, "failure on min-a must not block ingestion/enrollment of min-b");
});

test("processCaktoWebhookEvent: DB indisponível retorna 500 sem matricular; convite/partial_error/processing nunca retornam enrolled_v3; side-effects at-most-once", async () => {
  const nowSec = 1_798_000_000;
  let enrollCalls = 0;

  // 1) DB down -> fail closed 500 (zero enroll calls!)
  const resNoDb = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "no-db-1", status: "paid", customer: { email: "x@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      getSql: () => { throw new Error("db down"); },
      importEmail: async () => { enrollCalls += 1; return { status: "completed", summary: { criados: 1 } }; }
    }
  );
  assert.equal(resNoDb.statusCode, 500);
  assert.equal(enrollCalls, 0);

  // 2) Convite + partial error -> returns 500 on error, never enrolled_v3, zero blind retry
  let savedPartial = null;
  let ga4Calls = 0;
  let licCalls = 0;
  const resPartial = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "part-1", status: "paid", customer: { email: "p@example.com" }, offer: { id: "op", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_sql, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      markVerifiedPaid: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "part-1", status: "paid", amount: 98.19, customer: { email: "p@example.com" }, offer: { id: "op", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async (_t, areaId) => {
        if (areaId === AREA_TRB) throw Object.assign(new Error("boom"), { status: 503 });
        return { status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } };
      },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async (_sql, out) => { savedPartial = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {},
      saveLegacyLicense: async () => { licCalls += 1; },
      sendGa4: async () => { ga4Calls += 1; return { ok: true }; }
    }
  );
  assert.equal(resPartial.statusCode, 500);
  const partialBody = JSON.parse(resPartial.body);
  assert.equal(savedPartial.overallStatus, "partial_error");
  assert.equal(partialBody.invitedCount, 1);
  assert.equal(partialBody.errorCount, 1);
  assert.equal(ga4Calls, 1);
  assert.equal(licCalls, 1);

  // 3) Replay after ga4Sent & legacyLicenseSent already true does NOT re-send GA4 or license
  await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "part-1", status: "paid", customer: { email: "p@example.com" }, offer: { id: "op", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_sql, rec) => ({
        action: "resume",
        job: makeFreshJob(rec, { prevStatus: "partial_error", ga4Sent: true, legacyLicenseSent: true, orderVerifiedPaid: true })
      }),
      checkpointAreas: async () => ({ saved: true }),
      markSideEffects: async () => {},
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "part-1", status: "paid", customer: { email: "p@example.com" }, offer: { id: "op", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => ({ status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      saveLegacyLicense: async () => { licCalls += 1; },
      sendGa4: async () => { ga4Calls += 1; return { ok: true }; }
    }
  );
  assert.equal(ga4Calls, 1, "GA4 must be sent at most once");
  assert.equal(licCalls, 1, "legacy license must be inserted at most once");

  // 4) Non-V3 product preserves legacy_only flow and GA4
  let legacyStatus = null;
  const resLegacy = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "leg-1", status: "paid", customer: { email: "l@example.com" }, product: { id: "bbee01f0-7ffb-44ed-81b4-5d5fb39a507f", name: "Simulação Sire V7" } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      findOrderItems: async () => [],
      claimOrder: async () => true,
      markOrderResult: async (_s, _id, d) => { legacyStatus = d?.enrollmentStatus?.status; },
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({ id: "leg-1", status: "paid", amount: 29, customer: { email: "l@example.com" }, product: { id: "bbee01f0-7ffb-44ed-81b4-5d5fb39a507f", name: "Simulação Sire V7" } }),
      sendGa4: async () => ({ ok: true })
    }
  );
  assert.equal(resLegacy.statusCode, 200);
  assert.equal(legacyStatus, "legacy_only");
});

test("reconcile-brl-deliveries: cron */5, verifica pagamento antes de matricular job adiado e bloqueia se reembolsado", async () => {
  assert.equal(brlReconcileConfig.schedule, "*/5 * * * *");
  const saved = [];
  let importCount = 0;

  const report = await reconcileBrlDeliveries({
    nowMs: Date.parse("2026-12-23T00:00:00.000Z"),
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [
      {
        orderId: "brl:refunded-before-run",
        rawOrderId: "refunded-before-run",
        customerEmail: "ref@example.com",
        caktoProductId: KIT_PRODUCT_ID,
        itemIds: ["sadowsky-metroline"],
        orderVerifiedPaid: false,
        prevStatus: "pending_retry",
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID(),
        areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
      },
      {
        orderId: "brl:paid-deferred",
        rawOrderId: "paid-deferred",
        customerEmail: "ok@example.com",
        caktoProductId: KIT_PRODUCT_ID,
        itemIds: ["sadowsky-metroline"],
        orderVerifiedPaid: false,
        prevStatus: "pending_retry",
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID(),
        areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
      }
    ],
    getAccessToken: async () => "tok",
    fetchOrder: async (_t, id) => ({
      id,
      status: id === "refunded-before-run" ? "refunded" : "paid"
    }),
    checkpointAreas: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    importEmail: async () => { importCount += 1; return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_sql, out) => { saved.push(out); return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });

  assert.equal(report.ok, true);
  assert.equal(importCount, 1, "refunded deferred order must NEVER be enrolled");
  assert.equal(saved.find((s) => s.orderId === "brl:refunded-before-run").overallStatus, "order_not_paid");
  assert.equal(saved.find((s) => s.orderId === "brl:paid-deferred").overallStatus, "enrolled_v3");
});

test("brl-delivery-store e engine: seed legado força preflight e backoff/limites encerram cleanly", () => {
  const seeded = seedBrlAreasFromLegacyStatus(
    [
      { irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY },
      { irId: "trb-jp2", memberAreaId: AREA_TRB }
    ],
    { status: "partial_error", enrolledAreas: [AREA_SADOWSKY], errors: [{ areaId: AREA_TRB, message: "timeout" }] },
    "2026-12-23T00:00:00.000Z"
  );
  assert.equal(seeded[0].status, "enrolled_active");
  assert.equal(seeded[1].status, "pending");
  assert.ok(seeded[1].postDispatchedAt, "legacy seed must force read-only preflight");

  const exh = computeNextBrlJobOutcome({
    job: { orderId: "brl:exh", prevStatus: "failed", attemptCount: 7, pollCount: 0, maxAttempts: 8, maxPolls: 12 },
    areasState: [{ irId: "trb-jp2", memberAreaId: AREA_TRB, status: "error", lastError: "cakto_http_503" }],
    nowMs: 1_798_000_000_000
  });
  assert.equal(exh.overallStatus, "exhausted");
  assert.equal(exh.nextRetryAt, null);

  const pollTimeout = computeNextBrlJobOutcome({
    job: { orderId: "brl:poll", prevStatus: "invited_pending", attemptCount: 0, pollCount: 11, maxAttempts: 8, maxPolls: 12 },
    areasState: [{ irId: "trb-jp2", memberAreaId: AREA_TRB, status: "invited_pending", inviteSent: true }],
    invitePollClean: true,
    nowMs: 1_798_000_000_000
  });
  assert.equal(pollTimeout.overallStatus, "invite_timeout_manual");
  assert.equal(pollTimeout.nextRetryAt, null);

  const tokFail = buildBrlTokenFailureOutcome(
    { orderId: "brl:tok", leaseToken: "lt", areasState: [], attemptCount: 0, pollCount: 0, maxAttempts: 8 },
    "cakto_http_429",
    1_798_000_000_000,
    240
  );
  assert.equal(tokFail.overallStatus, "failed");
  assert.equal(tokFail.nextRetryAt, new Date(1_798_000_000_000 + 240_000).toISOString());
});

test("processCaktoWebhookEvent: payload pago sem offer/offer.name busca GET /orders antes de classificar como legacy_only e nunca perde kit", async () => {
  const nowSec = 1_798_000_000;
  const enrolledAreas = [];
  let legacyMarked = false;

  // 1) fetchOrder traz offer.name -> resolve e matricula as 2 áreas (não vira legacy_only)
  const resResolved = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "kit-no-offer-1", status: "paid", customer: { email: "k@example.com" }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimOrder: async () => { legacyMarked = true; return true; },
      claimJob: async (_sql, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      markVerifiedPaid: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      getAccessToken: async () => "tok",
      fetchOrder: async () => ({
        id: "kit-no-offer-1",
        status: "paid",
        customer: { email: "k@example.com" },
        offer: { id: "off-kit-1", name: KIT_OFFER_2 },
        product: { id: KIT_PRODUCT_ID }
      }),
      importEmail: async (_t, areaId) => {
        enrolledAreas.push(areaId);
        return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      sendGa4: async () => ({ skipped: true })
    }
  );
  assert.equal(resResolved.statusCode, 200);
  assert.equal(legacyMarked, false, "shared-parent kit must NOT fall into legacy_only when fetchOrder has offer");
  assert.deepEqual(enrolledAreas.sort(), [AREA_SADOWSKY, AREA_TRB].sort());

  // 2) Se fetchOrder falhar nesse mesmo caso -> retorna 502 (nunca fecha como legacy_only)
  const resFail = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "kit-no-offer-err", status: "paid", customer: { email: "k@example.com" }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimOrder: async () => { legacyMarked = true; return true; },
      getAccessToken: async () => "tok",
      fetchOrder: async () => { throw Object.assign(new Error("timeout"), { isTimeout: true }); }
    }
  );
  assert.equal(resFail.statusCode, 502);
  assert.equal(legacyMarked, false);
});

test("brl-delivery-engine: status='processing' vira error (import_processing_async) e reconcilia por GET sem re-POST", async () => {
  const nowMs = Date.parse("2026-12-23T00:00:00.000Z");
  let posts = 0;
  const first = await executeBrlDeliveryJob({
    job: {
      orderId: "brl:async-1",
      customerEmail: "a@example.com",
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      leaseToken: crypto.randomUUID(),
      areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { posts += 1; return { id: "imp-async", status: "processing", summary: { total: 1 } }; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });
  assert.equal(first.overallStatus, "failed");
  assert.equal(first.lastError, "import_processing_async");
  assert.equal(posts, 1);

  const second = await executeBrlDeliveryJob({
    job: {
      orderId: "brl:async-1",
      customerEmail: "a@example.com",
      prevStatus: "failed",
      attemptCount: 1,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12,
      leaseToken: crypto.randomUUID(),
      areasState: first.areasState
    },
    token: "tok",
    deadlineAt: Date.now() + 5000,
    nowMs: nowMs + 120_000,
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { posts += 1; throw new Error("must not re-POST when GET confirms active"); },
    checkEnrollment: async () => ({ found: true, status: "active", enrollmentId: "enr-ok" }),
    checkInvitation: async () => ({ found: false })
  });
  assert.equal(second.overallStatus, "enrolled_v3");
  assert.equal(posts, 1);
});

test("reconcile-brl-deliveries: job adiado 202 recebe GA4, licença legada e buyer_directory; order_not_paid atualiza diretório; defer falho seta ok=false", async () => {
  const ga4Orders = [];
  const licenses = [];
  const buyers = [];
  const saved = [];
  const mirrored = [];

  const report = await reconcileBrlDeliveries({
    nowMs: Date.parse("2026-12-23T00:00:00.000Z"),
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [
      {
        orderId: "brl:def-paid",
        rawOrderId: "def-paid",
        customerEmail: "old@example.com",
        caktoProductId: KIT_PRODUCT_ID,
        itemIds: ["sadowsky-metroline"],
        orderVerifiedPaid: false,
        ga4Sent: false,
        legacyLicenseSent: false,
        prevStatus: "pending_retry",
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID(),
        areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
      },
      {
        orderId: "brl:def-refund",
        rawOrderId: "def-refund",
        customerEmail: "ref@example.com",
        caktoProductId: KIT_PRODUCT_ID,
        itemIds: ["sadowsky-metroline"],
        orderVerifiedPaid: false,
        ga4Sent: false,
        legacyLicenseSent: false,
        prevStatus: "pending_retry",
        attemptCount: 0,
        pollCount: 0,
        maxAttempts: 8,
        maxPolls: 12,
        leaseToken: crypto.randomUUID(),
        areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
      }
    ],
    getAccessToken: async () => "tok",
    fetchOrder: async (_t, id) => (
      id === "def-refund"
        ? { id, status: "refunded", customer: { email: "ref@example.com", phone: "5511999990000" }, product: { name: "Kit" } }
        : { id, status: "paid", amount: 39, customer: { email: "auth@example.com", phone: "5511999991111" }, product: { name: "Kit" } }
    ),
    upsertBuyer: async (_s, rec) => { buyers.push(rec); },
    saveLegacyLicense: async (rec) => { licenses.push(rec); return { ok: true, skipped: false }; },
    sendGa4: async (ord) => { ga4Orders.push(ord); return { ok: true, skipped: false }; },
    markSideEffects: async () => ({ saved: true }),
    markVerifiedPaid: async () => ({ saved: true }),
    checkpointAreas: async () => ({ saved: true }),
    updateCustomerEmail: async (_s, rec) => { assert.equal(rec.customerEmail, "auth@example.com"); return { saved: true }; },
    importEmail: async (_t, _a, email) => {
      assert.equal(email, "auth@example.com", "must enroll authoritative order.customer.email");
      return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
    },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_s, out) => { saved.push(out); return { saved: true, fencedOut: false }; },
    mirrorLegacy: async (_s, m) => { mirrored.push(m); }
  });

  assert.equal(report.ok, true);
  assert.equal(ga4Orders.length, 1);
  assert.equal(ga4Orders[0].id, "def-paid");
  assert.equal(licenses.length, 1);
  assert.equal(licenses[0].email, "auth@example.com");
  assert.equal(buyers.find((b) => b.orderId === "def-refund")?.orderStatus, "refunded");
  assert.equal(buyers.find((b) => b.orderId === "def-paid")?.orderStatus, "paid");
  assert.equal(saved.find((s) => s.orderId === "brl:def-paid")?.ga4Sent, true);
  assert.equal(saved.find((s) => s.orderId === "brl:def-paid")?.legacyLicenseSent, true);
  assert.equal(mirrored.find((m) => m.rawOrderId === "def-paid")?.ga4Sent, true);

  // Defer failure sets ok=false and increments errors
  const deferErrReport = await reconcileBrlDeliveries({
    deadlineMs: -1,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [{
      orderId: "brl:def-err",
      rawOrderId: "def-err",
      customerEmail: "e@example.com",
      orderVerifiedPaid: true,
      prevStatus: "pending_retry",
      attemptCount: 0,
      pollCount: 0,
      leaseToken: crypto.randomUUID(),
      areasState: []
    }],
    getAccessToken: async () => "tok",
    saveOutcome: async () => { throw new Error("db fail"); },
    mirrorLegacy: async () => {}
  });
  assert.equal(deferErrReport.ok, false);
  assert.equal(deferErrReport.errors, 1);
});

test("precedência unificada CAKTO_* > CACKTO_* com trim, HTTP 401 refresh/cache clear e convite active válido vence expirado", async () => {
  const prevKeys = ["CAKTO_TOKEN", "CAKTO_CLIENT_ID", "CACKTO_CLIENT_ID", "CAKTO_CLIENT_SECRET", "CACKTO_CLIENT_SECRET"];
  const savedEnv = Object.fromEntries(prevKeys.map((k) => [k, process.env[k]]));
  try {
    process.env.CAKTO_TOKEN = "   ";
    process.env.CAKTO_CLIENT_ID = " canonical-id ";
    process.env.CACKTO_CLIENT_ID = "legacy-id";
    process.env.CAKTO_CLIENT_SECRET = " canonical-sec ";
    process.env.CACKTO_CLIENT_SECRET = "legacy-sec";

    const creds = resolveBrlCaktoCredentials();
    assert.equal(creds.staticToken, "");
    assert.equal(creds.clientId, "canonical-id");
    assert.equal(creds.clientSecret, "canonical-sec");

    const seenIds = [];
    const tokenFetch = async (_url, init) => {
      seenIds.push(new URLSearchParams(init.body).get("client_id"));
      return new Response(JSON.stringify({ access_token: "tok-canon", expires_in: 3600 }), { status: 200 });
    };
    clearBrlCaktoCaches();
    await getBrlCaktoAccessToken(tokenFetch);
    await getCaktoAccessToken(tokenFetch);
    assert.deepEqual(seenIds, ["canonical-id", "canonical-id"]);
  } finally {
    for (const k of prevKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }

  // checkBrlMemberInvitation: active válido vence active expirado mesmo se expirado vier primeiro
  const inv = await checkBrlMemberInvitation("tok", AREA_SADOWSKY, "b@example.com", async () => (
    new Response(JSON.stringify({
      results: [
        { id: "inv-expired", email: "b@example.com", status: "active", expires_at: "2026-12-01T00:00:00.000Z" },
        { id: "inv-valid", email: "b@example.com", status: "active", expires_at: "2027-01-01T00:00:00.000Z" }
      ]
    }), { status: 200 })
  ), { baseUrl: "https://mock.local/public_api", nowMs: Date.parse("2026-12-23T00:00:00.000Z") });
  assert.equal(inv.invitationId, "inv-valid");

  // HTTP 401 inside ingestWebhookOrderEntry clears cache, refreshes once, and completes minimal order
  let clearCount = 0;
  let tokCount = 0;
  let fetchCount = 0;
  const nowSec = 1_798_000_000;
  const res401 = await processCaktoWebhookEvent(
    makeSignedEvent({ event: "purchase_approved", data: { id: "ord-401-min" } }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      getAccessToken: async () => `tok-${++tokCount}`,
      clearTokenCache: () => { clearCount += 1; },
      fetchOrder: async (tok, id) => {
        fetchCount += 1;
        if (tok === "tok-1") throw Object.assign(new Error("unauth"), { status: 401 });
        return { id, status: "paid", customer: { email: "ok@example.com" }, offer: { id: "o1", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } };
      },
      claimJob: async (_s, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      importEmail: async () => ({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      sendGa4: async () => ({ ok: true })
    }
  );
  assert.equal(res401.statusCode, 200);
  assert.equal(clearCount, 1);
  assert.equal(tokCount, 2);
  assert.equal(fetchCount, 2);

  // HTTP 401 inside reconcile-brl-deliveries fetchOrder refreshes once and mirrors on failure
  let recClear = 0;
  let recTok = 0;
  let recFetch = 0;
  const recMirrored = [];
  const rec401 = await reconcileBrlDeliveries({
    nowMs: Date.parse("2026-12-23T00:00:00.000Z"),
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [{
      orderId: "brl:rec-401",
      rawOrderId: "rec-401",
      customerEmail: "r@example.com",
      orderVerifiedPaid: false,
      prevStatus: "pending_retry",
      attemptCount: 0,
      pollCount: 0,
      leaseToken: crypto.randomUUID(),
      areasState: buildInitialBrlAreasState([{ irId: "sadowsky-metroline", memberAreaId: AREA_SADOWSKY }])
    }],
    getAccessToken: async () => `rtok-${++recTok}`,
    clearTokenCache: () => { recClear += 1; },
    fetchOrder: async (tok, id) => {
      recFetch += 1;
      if (tok === "rtok-1") throw Object.assign(new Error("unauth"), { status: 401 });
      throw Object.assign(new Error("down"), { status: 503 });
    },
    saveOutcome: async () => ({ saved: true, fencedOut: false }),
    mirrorLegacy: async (_s, m) => { recMirrored.push(m); }
  });
  assert.equal(recClear, 1);
  assert.equal(recTok, 2);
  assert.equal(recFetch, 2);
  assert.equal(recMirrored.length, 1);
  assert.equal(rec401.results[0].error, "cakto_http_503");
});

test("side-effects: skipped/error não grava legacyLicenseSent=true, fencing bloqueia duplicidade, webhook content-type e retry sem order fetch", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const writer = createDefaultBrlLegacyLicenseWriter();
    const skippedRes = await writer({ email: "x@example.com" });
    assert.equal(skippedRes.skipped, true);

    const effSkipped = await runBrlOrderSideEffects({
      sql: {},
      rawOrderId: "ord-sk",
      claimKey: "brl:ord-sk",
      email: "x@example.com",
      order: { id: "ord-sk", status: "paid" },
      saveLegacyLicense: writer,
      sendGa4: async () => ({ skipped: true }),
      httpTimeoutMs: 500
    });
    assert.equal(effSkipped.legacyLicenseSent, false);
    assert.equal(effSkipped.ga4Sent, false);

    // Fencing blocks side effects entirely before calling Supabase/GA4
    let fired = 0;
    const effFenced = await runBrlOrderSideEffects({
      sql: {},
      rawOrderId: "ord-fn",
      claimKey: "brl:ord-fn",
      email: "x@example.com",
      order: { id: "ord-fn", status: "paid" },
      leaseToken: "stale-lease",
      getSideEffectState: async () => ({ found: false, fencedOut: true }),
      saveLegacyLicense: async () => { fired += 1; },
      sendGa4: async () => { fired += 1; return { ok: true }; },
      httpTimeoutMs: 500
    });
    assert.equal(effFenced.fencedOut, true);
    assert.equal(fired, 0);

    // Hanging side effect times out cleanly without hanging
    const effTimeout = await runBrlOrderSideEffects({
      sql: {},
      rawOrderId: "ord-to",
      claimKey: "brl:ord-to",
      email: "x@example.com",
      order: { id: "ord-to", status: "paid" },
      saveLegacyLicense: () => new Promise(() => {}),
      sendGa4: async () => ({ ok: true }),
      deadlineAt: Date.now() + 350,
      httpTimeoutMs: 250
    });
    assert.equal(effTimeout.legacyLicenseSent, false);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }

  // Resume webhook with orderVerifiedPaid=true but ga4Sent=false still fetches order and delivers GA4 + license
  let resumedGa4 = 0;
  let resumedLic = 0;
  const nowSec = 1_798_000_000;
  await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "res-side-1", status: "paid", customer: { email: "s@example.com" }, offer: { id: "os", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({
        action: "resume",
        job: makeFreshJob(rec, { prevStatus: "partial_error", orderVerifiedPaid: true, ga4Sent: false, legacyLicenseSent: false })
      }),
      checkpointAreas: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", amount: 98.19, customer: { email: "s@example.com" }, offer: { id: "os", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => ({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveLegacyLicense: async () => { resumedLic += 1; return { ok: true }; },
      sendGa4: async () => { resumedGa4 += 1; return { ok: true }; }
    }
  );
  assert.equal(resumedGa4, 1);
  assert.equal(resumedLic, 1);

  // cakto-webhook.js sets text/plain for plain-text error responses and application/json for JSON responses
  const prevWhSec = process.env.CAKTO_WEBHOOK_SECRET;
  process.env.CAKTO_WEBHOOK_SECRET = "wh-ct-test";
  try {
    const badJsonRes = await caktoWebhookDefault(new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook", {
      method: "POST",
      body: "{bad"
    }));
    assert.equal(badJsonRes.status, 400);
    assert.match(badJsonRes.headers.get("content-type") || "", /^text\/plain/i);

    const ignoredRes = await caktoWebhookDefault(new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook", {
      method: "POST",
      body: JSON.stringify({ event: "other_event", secret: "wh-ct-test", data: {} })
    }));
    assert.equal(ignoredRes.status, 200);
    assert.match(ignoredRes.headers.get("content-type") || "", /^text\/plain/i);
  } finally {
    if (prevWhSec === undefined) delete process.env.CAKTO_WEBHOOK_SECRET;
    else process.env.CAKTO_WEBHOOK_SECRET = prevWhSec;
  }
});

test("re-revisão: MEDIUM-1 (side effects retry + budget warning), MEDIUM-2 (refund com orderVerifiedPaid), LOW-1/2/3 e erro Supabase", async () => {
  // 1) createDefaultBrlLegacyLicenseWriter lança quando Supabase v2 retorna { error }
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = "https://mock.supabase.local";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-key";
  try {
    const errWriter = createDefaultBrlLegacyLicenseWriter({
      clientFactory: () => ({
        from: () => ({
          insert: async () => ({ data: null, error: new Error("rls_denied") })
        })
      })
    });
    await assert.rejects(() => errWriter({ email: "x@example.com" }), /rls_denied/);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }

  // 2) LOW-1: whitespace em CAKTO_CLIENT_ID não sombreia CACKTO_CLIENT_ID válido
  const prevIds = ["CAKTO_CLIENT_ID", "CACKTO_CLIENT_ID", "CAKTO_CLIENT_SECRET", "CACKTO_CLIENT_SECRET"];
  const savedEnv = Object.fromEntries(prevIds.map((k) => [k, process.env[k]]));
  try {
    process.env.CAKTO_CLIENT_ID = "   ";
    process.env.CACKTO_CLIENT_ID = "fallback-id";
    process.env.CAKTO_CLIENT_SECRET = "  \t ";
    process.env.CACKTO_CLIENT_SECRET = "fallback-sec";
    const creds = resolveBrlCaktoCredentials();
    assert.equal(creds.clientId, "fallback-id");
    assert.equal(creds.clientSecret, "fallback-sec");
  } finally {
    for (const k of prevIds) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }

  // 3) LOW-3: fencing impede até upsert em cakto_buyer_directory
  let buyerCalls = 0;
  const fencedAll = await runBrlOrderSideEffects({
    sql: {},
    rawOrderId: "fn-dir",
    claimKey: "brl:fn-dir",
    email: "x@example.com",
    order: { id: "fn-dir", status: "paid" },
    leaseToken: "stale-lt",
    getSideEffectState: async () => ({ found: false, fencedOut: true }),
    upsertBuyer: async () => { buyerCalls += 1; },
    saveLegacyLicense: async () => ({ ok: true }),
    sendGa4: async () => ({ ok: true })
  });
  assert.equal(fencedAll.fencedOut, true);
  assert.equal(buyerCalls, 0);

  // 4) MEDIUM-1: falha transitória em GA4/licença (ou budget < 150ms) agenda sideEffectsNextRetryAt sem perder o efeito
  let savedTransient = null;
  const nowSec = 1_798_000_000;
  const resSideFail = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "sf-1", status: "paid", customer: { email: "sf@example.com" }, offer: { id: "osf", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      markVerifiedPaid: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async (_s, out) => { savedTransient = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {},
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: "sf@example.com" }, offer: { id: "osf", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => ({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveLegacyLicense: async () => { throw new Error("supabase 503"); },
      sendGa4: async () => ({ ok: false, status: 503 })
    }
  );
  assert.equal(resSideFail.statusCode, 200);
  assert.equal(savedTransient.overallStatus, "enrolled_v3");
  assert.equal(savedTransient.sideEffectsAttempts, 1);
  assert.ok(savedTransient.sideEffectsNextRetryAt, "must schedule retry for failed GA4/license on enrolled_v3");

  // Budget < 150ms skips cleanly with warning and still leaves flags false for retry
  const effLowBudget = await runBrlOrderSideEffects({
    sql: {},
    rawOrderId: "lb-1",
    claimKey: "brl:lb-1",
    email: "lb@example.com",
    order: { id: "lb-1", status: "paid" },
    saveLegacyLicense: async () => ({ ok: true }),
    sendGa4: async () => ({ ok: true }),
    deadlineAt: Date.now() + 50,
    httpTimeoutMs: 500
  });
  assert.equal(effLowBudget.ga4Sent, false);
  assert.equal(effLowBudget.ga4Skipped, false);
  assert.equal(effLowBudget.legacyLicenseSent, false);
  assert.equal(effLowBudget.legacyLicenseSkipped, false);

  // 5) MEDIUM-2: orderVerifiedPaid=true + order.status='refunded' atualiza buyer_directory, NÃO dispara GA4/licença e NÃO matricula
  const whBuyers = [];
  let whGa4Ref = 0;
  let whLicRef = 0;
  let whImportRef = 0;
  let savedRef = null;
  await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "ref-paid-1", status: "paid", customer: { email: "r@example.com" }, offer: { id: "orf", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({
        action: "resume",
        job: makeFreshJob(rec, { prevStatus: "partial_error", orderVerifiedPaid: true, ga4Sent: false, legacyLicenseSent: false })
      }),
      checkpointAreas: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async (_s, out) => { savedRef = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {},
      upsertBuyer: async (_s, rec) => { whBuyers.push(rec); },
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "refunded", customer: { email: "r@example.com" }, offer: { id: "orf", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => { whImportRef += 1; return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }; },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveLegacyLicense: async () => { whLicRef += 1; return { ok: true }; },
      sendGa4: async () => { whGa4Ref += 1; return { ok: true }; }
    }
  );
  assert.equal(whGa4Ref, 0);
  assert.equal(whLicRef, 0);
  assert.equal(whImportRef, 0);
  assert.equal(savedRef?.overallStatus, "order_not_paid");
  assert.equal(whBuyers[0]?.orderStatus, "refunded");

  // Non-enrolled_v3 retry (e.g. invited_pending) does not burn sideEffectsAttempts
  let savedPending = null;
  await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "inv-no-burn", status: "paid", customer: { email: "inv@example.com" }, offer: { id: "oi", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      checkpointAreas: async () => ({ saved: true }),
      markVerifiedPaid: async () => ({ saved: true }),
      markSideEffects: async () => ({ saved: true }),
      saveOutcome: async (_s, out) => { savedPending = out; return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {},
      getAccessToken: async () => "tok",
      fetchOrder: async (_t, id) => ({ id, status: "paid", customer: { email: "inv@example.com" }, offer: { id: "oi", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }),
      importEmail: async () => ({ status: "completed", summary: { criados: 0, convites: 1, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: true, status: "active", expiresAt: new Date((nowSec + 86400) * 1000).toISOString() }),
      saveLegacyLicense: async () => { throw new Error("temp"); },
      sendGa4: async () => ({ ok: false, status: 503 })
    }
  );
  assert.equal(savedPending?.overallStatus, "invited_pending");
  assert.equal(savedPending?.sideEffectsAttempts, 0);
  assert.equal(savedPending?.sideEffectsNextRetryAt, null);

  // 6) LOW-2: 401 persistente em needsOrderFetch (orderVerifiedPaid=true) não chama executeBrlDeliveryJob com token morto
  let importDeadTok = 0;
  const resDeadTok = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "dead-401", status: "paid", customer: { email: "d@example.com" }, offer: { id: "od", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({
        action: "resume",
        job: makeFreshJob(rec, { prevStatus: "partial_error", orderVerifiedPaid: true })
      }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {},
      getAccessToken: async () => "dead-tok",
      clearTokenCache: () => {},
      fetchOrder: async () => { throw Object.assign(new Error("unauth"), { status: 401 }); },
      importEmail: async () => { importDeadTok += 1; return { status: "completed", summary: { criados: 1 } }; }
    }
  );
  assert.equal(resDeadTok.statusCode, 500);
  assert.equal(importDeadTok, 0, "must not call importEmail with rejected 401 token");

  // 7) LOW-4: saveOutcome returning fencedOut on token failure returns 200 fencedOut=true
  const resTokFence = await processCaktoWebhookEvent(
    makeSignedEvent({
      event: "purchase_approved",
      data: { id: "tf-1", status: "paid", customer: { email: "tf@example.com" }, offer: { id: "otf", name: KIT_OFFER_2 }, product: { id: KIT_PRODUCT_ID } }
    }, "whsec-brl-test", nowSec),
    {
      secret: "whsec-brl-test",
      nowSeconds: nowSec,
      nowMs: nowSec * 1000,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findOrderItemsByOffer: async () => [],
      claimJob: async (_s, rec) => ({ action: "fresh", job: makeFreshJob(rec) }),
      getAccessToken: async () => { throw Object.assign(new Error("oauth down"), { status: 503 }); },
      saveOutcome: async () => ({ saved: false, fencedOut: true })
    }
  );
  assert.equal(resTokFence.statusCode, 200);
  assert.equal(JSON.parse(resTokFence.body).fencedOut, true);

  // 8) Round-3 MEDIUM-1: getToken falhando em reconcile com prevStatus='enrolled_v3' preserva enrolled_v3 e agenda sideEffectsNextRetryAt
  let recEnrolledSaved = null;
  const recTokFail = await reconcileBrlDeliveries({
    nowMs: nowSec * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [{
      orderId: "brl:tok-enr-1",
      rawOrderId: "tok-enr-1",
      customerEmail: "te@example.com",
      caktoProductId: KIT_PRODUCT_ID,
      itemIds: ["sadowsky-metroline"],
      areasState: [{ irId: "sadowsky-metroline", courseId: "c1", status: "enrolled_active", attempts: 1, polls: 0 }],
      prevStatus: "enrolled_v3",
      orderVerifiedPaid: true,
      ga4Sent: false,
      ga4Skipped: false,
      legacyLicenseSent: true,
      legacyLicenseSkipped: false,
      sideEffectsAttempts: 1,
      maxAttempts: 8,
      attemptCount: 7,
      pollCount: 0,
      leaseToken: "lt-enr-1"
    }],
    getAccessToken: async () => { throw Object.assign(new Error("oauth 503"), { status: 503 }); },
    saveOutcome: async (_s, out) => { recEnrolledSaved = out; return { saved: true, fencedOut: false }; },
    mirrorLegacy: async () => {}
  });
  assert.equal(recTokFail.ok, false);
  assert.equal(recEnrolledSaved?.overallStatus, "enrolled_v3");
  assert.equal(recEnrolledSaved?.nextRetryAt, null);
  // P1-9: isolated OAuth outage must NOT burn sideEffectsAttempts budget
  assert.equal(recEnrolledSaved?.sideEffectsAttempts, 1);
  assert.equal(recEnrolledSaved?.legacyLicenseSent, true);
  assert.ok(recEnrolledSaved?.sideEffectsNextRetryAt, "must keep retrying side effects after getToken failure on enrolled_v3");

  // 9) Round-3 LOW-1: fencedOut worker on orderStatus !== 'paid' does NOT overwrite cakto_buyer_directory
  let fencedNotPaidBuyers = 0;
  const recFencedRef = await reconcileBrlDeliveries({
    nowMs: nowSec * 1000,
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => [{
      orderId: "brl:fn-ref-1",
      rawOrderId: "fn-ref-1",
      customerEmail: "fr@example.com",
      caktoProductId: KIT_PRODUCT_ID,
      itemIds: ["sadowsky-metroline"],
      areasState: [],
      prevStatus: "partial_error",
      orderVerifiedPaid: true,
      ga4Sent: false,
      legacyLicenseSent: false,
      attemptCount: 1,
      pollCount: 0,
      leaseToken: "lt-stale"
    }],
    getAccessToken: async () => "tok",
    fetchOrder: async () => ({ id: "fn-ref-1", status: "refunded", customer: { email: "fr@example.com" } }),
    saveOutcome: async () => ({ saved: false, fencedOut: true }),
    upsertBuyer: async () => { fencedNotPaidBuyers += 1; },
    mirrorLegacy: async () => {}
  });
  assert.equal(recFencedRef.fencedOut, 1);
  assert.equal(fencedNotPaidBuyers, 0);
});

