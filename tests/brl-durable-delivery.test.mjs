import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";

import {
  getBrlCaktoAccessToken,
  clearBrlCaktoCaches,
  clearBrlCaktoTokenCache,
  fetchBrlCaktoOrder,
  checkBrlMemberEnrollment,
  checkBrlMemberInvitation,
  importBrlMemberEmail
} from "../netlify/functions/lib/brl-cakto-client.mjs";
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

