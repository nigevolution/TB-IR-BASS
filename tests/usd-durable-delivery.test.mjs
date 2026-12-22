import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  getUsdCaktoAccessToken,
  clearUsdCaktoCaches,
  clearUsdCaktoTokenCache,
  checkUsdMemberEnrollment,
  checkUsdMemberInvitation,
  importUsdMemberEmail
} from "../netlify/functions/lib/usd-cakto-client.mjs";
import {
  computeErrorBackoffSeconds,
  computeInvitePollBackoffSeconds,
  buildInitialAreasState,
  classifyEnrollmentResult,
  buildTokenFailureOutcome,
  executeDeliveryJob
} from "../netlify/functions/lib/usd-delivery-engine.mjs";
import {
  USD_ACTIVE_STATUSES,
  USD_TERMINAL_STATUSES,
  safeDbErrorTag,
  seedAreasFromLegacyStatus,
  ensureUsdDeliverySchema,
  claimJobForWebhook,
  claimDueJobsForReconcile,
  checkpointAreasState,
  saveJobOutcome,
  mirrorLegacyOrderSummary
} from "../netlify/functions/lib/usd-delivery-store.mjs";
import { processUsdWebhookRequest } from "../netlify/functions/cakto-webhook-usd.js";
import reconcileDefault, {
  config as reconcileConfig,
  reconcileUsdDeliveries
} from "../netlify/functions/reconcile-usd-deliveries.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

test("usd-cakto-client: aborts hanging HTTP calls via timeout, rejects truncated pagination, trims cache key, and never leaks bodies", async () => {
  clearUsdCaktoCaches();
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (init?.signal?.aborted) return onAbort();
    init?.signal?.addEventListener("abort", onAbort, { once: true });
  });

  const t0 = Date.now();
  await assert.rejects(
    () => getUsdCaktoAccessToken(hangingFetch, { clientId: "cid", clientSecret: "sec", timeoutMs: 80, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );
  assert.ok(Date.now() - t0 < 500, "token request should abort promptly");

  await assert.rejects(
    () => checkUsdMemberEnrollment("tok", "area-1", "a@example.com", hangingFetch, { timeoutMs: 80, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );

  await assert.rejects(
    () => checkUsdMemberInvitation("tok", "area-1", "a@example.com", hangingFetch, { timeoutMs: 80, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );

  await assert.rejects(
    () => importUsdMemberEmail("tok", "area-1", "a@example.com", async (url, init) => {
      if (String(url).endsWith("/access-plans/")) {
        return new Response(JSON.stringify({ results: [{ id: "plan-1", is_default: true, status: "active" }] }), { status: 200 });
      }
      return hangingFetch(url, init);
    }, { timeoutMs: 80, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.isTimeout === true
  );

  // H2: truncated pagination MUST throw lookup_truncated (never return found: false)
  let pageCount = 0;
  await assert.rejects(
    () => checkUsdMemberEnrollment("tok", "area-trunc", "missing@example.com", async () => {
      pageCount += 1;
      return new Response(JSON.stringify({
        count: 999,
        next: `https://mock.local/public_api/members/areas/area-trunc/enrollments/?page=${pageCount + 1}`,
        results: [{ id: `e-${pageCount}`, status: "active", user: { email: `other${pageCount}@example.com` } }]
      }), { status: 200 });
    }, { timeoutMs: 1000, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.code === "lookup_truncated"
  );
  assert.equal(pageCount, 5);

  let invPageCount = 0;
  await assert.rejects(
    () => checkUsdMemberInvitation("tok", "area-trunc", "missing@example.com", async () => {
      invPageCount += 1;
      return new Response(JSON.stringify({
        count: 999,
        next: `https://mock.local/public_api/members/areas/area-trunc/invitations/?page=${invPageCount + 1}`,
        results: [{ id: `i-${invPageCount}`, status: "active", email: `other${invPageCount}@example.com` }]
      }), { status: 200 });
    }, { timeoutMs: 1000, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.code === "lookup_truncated"
  );
  assert.equal(invPageCount, 5);

  // clearUsdCaktoTokenCache trims whitespace matching getUsdCaktoAccessToken
  let oauthCalls = 0;
  const oauthFetch = async () => {
    oauthCalls += 1;
    return new Response(JSON.stringify({ access_token: `tok-${oauthCalls}`, expires_in: 3600 }), { status: 200 });
  };
  await getUsdCaktoAccessToken(oauthFetch, { clientId: " cid-trim ", clientSecret: "sec", baseUrl: "https://mock.local/public_api" });
  clearUsdCaktoTokenCache({ clientId: "cid-trim ", baseUrl: "https://mock.local/public_api" });
  await getUsdCaktoAccessToken(oauthFetch, { clientId: "cid-trim", clientSecret: "sec", baseUrl: "https://mock.local/public_api" });
  assert.equal(oauthCalls, 2);

  // Error message on non-OK HTTP must not include sensitive body snippet
  await assert.rejects(
    () => checkUsdMemberEnrollment("tok", "area-2", "a@example.com", async () => (
      new Response("SENSITIVE_TOKEN_LEAK_12345", { status: 502 })
    ), { timeoutMs: 500, baseUrl: "https://mock.local/public_api" }),
    (err) => err?.status === 502 && !String(err.message).includes("SENSITIVE_TOKEN_LEAK_12345")
  );
});

test("usd-cakto-client: enrollment & invitation lookups match exact email case-insensitively and paginate", async () => {
  clearUsdCaktoCaches();
  const seenUrls = [];
  const mockFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes("/enrollments/") && !u.includes("page=2")) {
      return new Response(JSON.stringify({
        count: 2,
        next: "https://mock.local/public_api/members/areas/area-p/enrollments/?page=2",
        results: [{ id: "e-other", status: "active", user: { email: "other@example.com" } }]
      }), { status: 200 });
    }
    if (u.includes("/enrollments/") && u.includes("page=2")) {
      return new Response(JSON.stringify({
        count: 2,
        next: null,
        results: [{ id: "e-hit", status: "active", user: { email: "Buyer@Example.com" } }]
      }), { status: 200 });
    }
    if (u.includes("/invitations/")) {
      assert.match(u, /status=active%2Caccepted%2Crefused%2Cexpired%2Crevoked%2Cdeleted|status=active,accepted,refused,expired,revoked,deleted/);
      return new Response(JSON.stringify({
        count: 1,
        next: null,
        results: [{ id: "inv-1", email: "buyer@example.com", status: "expired", expires_at: "2026-01-01T00:00:00Z" }]
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const enr = await checkUsdMemberEnrollment("tok", "area-p", "buyer@example.com", mockFetch, {
    baseUrl: "https://mock.local/public_api"
  });
  assert.deepEqual(enr, { found: true, status: "active", enrollmentId: "e-hit" });

  const inv = await checkUsdMemberInvitation("tok", "area-p", "buyer@example.com", mockFetch, {
    baseUrl: "https://mock.local/public_api"
  });
  assert.deepEqual(inv, {
    found: true,
    status: "expired",
    invitationId: "inv-1",
    expiresAt: "2026-01-01T00:00:00Z"
  });
  assert.ok(seenUrls.length >= 3);
});

test("usd-delivery-engine: backoff curves, strict classification, zero duplicate invites, and retry reset on invited_pending", async () => {
  assert.deepEqual([1, 2, 3, 4, 6, 10].map((n) => computeErrorBackoffSeconds(n)), [120, 240, 480, 960, 3600, 3600]);
  assert.equal(computeInvitePollBackoffSeconds(0), 300);
  assert.equal(computeInvitePollBackoffSeconds(1), 900);
  assert.equal(computeInvitePollBackoffSeconds(2), 1800);
  assert.equal(computeInvitePollBackoffSeconds(20), 86400);

  assert.equal(classifyEnrollmentResult({ status: "completed", summary: { criados: 0, convites: 1, ja_existe: 0, erros: 0 } }).status, "invited_pending");
  assert.equal(classifyEnrollmentResult({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }).status, "enrolled_active");
  assert.equal(classifyEnrollmentResult({ status: "processing", id: "imp-async", summary: { criados: 0, convites: 0, ja_existe: 0, erros: 0 } }).status, "async_processing");
  assert.equal(classifyEnrollmentResult({ status: "completed", summary: { criados: 0, convites: 0, ja_existe: 0, erros: "NaN" } }).status, "error");

  const areas = [
    { irId: "fender-ultra-2", memberAreaId: "area-1" },
    { irId: "sadowsky-metroline", memberAreaId: "area-2" }
  ];

  const postCalls = [];
  const checkpointed = [];
  // M4: job with attemptCount=7 transitioning cleanly to invited_pending resets attemptCount=0
  const freshOutcome = await executeDeliveryJob({
    job: {
      orderId: "usd:dup-inv-1",
      customerEmail: "new@example.com",
      areasState: buildInitialAreasState(areas, "2026-12-22T00:00:00.000Z"),
      prevStatus: "failed",
      attemptCount: 7,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12
    },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:00:00.000Z"),
    checkpointAreas: async (state) => { checkpointed.push(structuredClone(state)); return { saved: true }; },
    importEmail: async (_t, areaId) => {
      postCalls.push(areaId);
      return { id: `imp-${areaId}`, status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } };
    },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });

  assert.equal(freshOutcome.fencedOut, false);
  assert.equal(freshOutcome.overallStatus, "invited_pending");
  assert.equal(freshOutcome.attemptCount, 0, "must reset POST attemptCount upon transitioning cleanly to invited_pending");
  assert.deepEqual(postCalls, ["area-1", "area-2"]);
  assert.equal(checkpointed.length, 1);
  assert.ok(checkpointed[0].every((a) => Boolean(a.postDispatchedAt)));
  assert.equal(freshOutcome.nextRetryAt, "2026-12-22T00:05:00.000Z");

  // Transient token failure on invited_pending (attemptCount=0) does NOT exhaust
  const tokFailInv = buildTokenFailureOutcome(
    { orderId: "usd:dup-inv-1", areasState: freshOutcome.areasState, attemptCount: 0, pollCount: 0, maxAttempts: 8 },
    "cakto_http_503",
    Date.parse("2026-12-22T00:05:00.000Z"),
    300
  );
  assert.equal(tokFailInv.overallStatus, "invited_pending");
  assert.equal(tokFailInv.attemptCount, 1);
  assert.equal(tokFailInv.nextRetryAt, "2026-12-22T00:10:00.000Z", "must honor Retry-After on 429/503");

  // Reconciling invited_pending must ONLY call GET endpoints (0 POSTs!) and skip already active area
  const reconcilePosts = [];
  const pollOutcome = await executeDeliveryJob({
    job: {
      orderId: "usd:dup-inv-1",
      customerEmail: "new@example.com",
      areasState: freshOutcome.areasState,
      prevStatus: "invited_pending",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12
    },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:05:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async (_t, areaId) => { reconcilePosts.push(areaId); throw new Error("MUST NOT POST"); },
    checkEnrollment: async (_t, areaId) => (
      areaId === "area-1" ? { found: true, status: "active", enrollmentId: "e-1" } : { found: false }
    ),
    checkInvitation: async () => ({ found: true, status: "active", invitationId: "i-2", expiresAt: "2026-12-29T00:00:00Z" })
  });
  assert.deepEqual(reconcilePosts, []);
  assert.equal(pollOutcome.overallStatus, "invited_pending");
  assert.equal(pollOutcome.pollCount, 1);
  assert.equal(pollOutcome.nextRetryAt, "2026-12-22T00:20:00.000Z");

  // GET error during invited_pending MUST NOT increment pollCount (M4)
  const pollGetErr = await executeDeliveryJob({
    job: {
      orderId: "usd:dup-inv-1",
      customerEmail: "new@example.com",
      areasState: pollOutcome.areasState,
      prevStatus: "invited_pending",
      attemptCount: 0,
      pollCount: 1,
      maxAttempts: 8,
      maxPolls: 12
    },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:20:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { throw new Error("MUST NOT POST"); },
    checkEnrollment: async () => { throw Object.assign(new Error("unauth"), { status: 401 }); },
    checkInvitation: async () => ({ found: false }),
    onUnauthorized: () => {}
  });
  assert.equal(pollGetErr.sawUnauthorized, true, "M5: must propagate 401 from read-only GET");
  assert.equal(pollGetErr.pollCount, 1, "M4: must NOT burn pollCount on GET error");
  assert.equal(pollGetErr.attemptCount, 1);
  assert.equal(pollGetErr.overallStatus, "invited_pending");

  // Next clean poll skips active area-1 and promotes area-2 -> enrolled_v3
  const seenEnrChecks = [];
  const finalPoll = await executeDeliveryJob({
    job: {
      orderId: "usd:dup-inv-1",
      customerEmail: "new@example.com",
      areasState: pollOutcome.areasState,
      prevStatus: "invited_pending",
      attemptCount: 0,
      pollCount: 1,
      maxAttempts: 8,
      maxPolls: 12
    },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:20:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { throw new Error("MUST NOT POST"); },
    checkEnrollment: async (_t, areaId) => {
      seenEnrChecks.push(areaId);
      return { found: true, status: "active", enrollmentId: "e-2" };
    },
    checkInvitation: async () => ({ found: false })
  });
  assert.deepEqual(seenEnrChecks, ["area-2"]);
  assert.equal(finalPoll.overallStatus, "enrolled_v3");
  assert.equal(finalPoll.attemptCount, 0);
  assert.equal(finalPoll.nextRetryAt, null);
});

test("usd-delivery-engine: preflight fail-closed on ambiguous status, grace without burning attempt, shared read deadline, and lost fence", async () => {
  const ambiguousArea = [{
    irId: "fender-ultra-2",
    memberAreaId: "area-amb",
    status: "error",
    inviteSent: false,
    inviteSentAt: null,
    inviteId: null,
    inviteExpiresAt: null,
    postDispatchedAt: "2026-12-22T00:00:00.000Z",
    importId: null,
    lastError: "cakto_timeout",
    updatedAt: "2026-12-22T00:00:00.000Z"
  }];

  let posts = 0;

  // H2: unrecognized/inactive enrollment status fails closed (0 POSTs!)
  const inactiveEnr = await executeDeliveryJob({
    job: { orderId: "usd:amb-stat", customerEmail: "a@example.com", areasState: ambiguousArea, prevStatus: "failed", attemptCount: 1, pollCount: 0, maxAttempts: 8, maxPolls: 12 },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:05:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { posts += 1; },
    checkEnrollment: async () => ({ found: true, status: "inactive", enrollmentId: "e-ina" }),
    checkInvitation: async () => ({ found: false })
  });
  assert.equal(posts, 0);
  assert.equal(inactiveEnr.areasState[0].lastError, "preflight_enrollment_inactive");

  // M1: read-only check shares one budget between checkEnrollment and checkInvitation
  let invTimeoutPassed = null;
  await executeDeliveryJob({
    job: { orderId: "usd:amb-m1", customerEmail: "a@example.com", areasState: ambiguousArea, prevStatus: "failed", attemptCount: 1, pollCount: 0, maxAttempts: 8, maxPolls: 12 },
    token: "tok",
    deadlineAt: Date.now() + 1500,
    httpTimeoutMs: 1200,
    nowMs: Date.parse("2026-12-22T00:05:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { posts += 1; },
    checkEnrollment: async () => {
      await new Promise((r) => setTimeout(r, 120));
      return { found: false };
    },
    checkInvitation: async (_t, _a, _e, tMs) => {
      invTimeoutPassed = tMs;
      return { found: true, status: "active", invitationId: "inv-99", expiresAt: null };
    }
  });
  assert.ok(invTimeoutPassed !== null && invTimeoutPassed < 1120, `expected shrunk budget for checkInvitation, got ${invTimeoutPassed}`);

  // M3: awaiting_preflight_grace MUST NOT burn attemptCount and schedules right after grace window
  const graceWait = await executeDeliveryJob({
    job: { orderId: "usd:amb-grace", customerEmail: "a@example.com", areasState: ambiguousArea, prevStatus: "failed", attemptCount: 1, pollCount: 0, maxAttempts: 8, maxPolls: 12 },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:01:00.000Z"),
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { posts += 1; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });
  assert.equal(posts, 0);
  assert.equal(graceWait.attemptCount, 1, "M3: grace wait must not burn attemptCount");
  assert.equal(graceWait.nextRetryAt, "2026-12-22T00:02:05.000Z");

  // Fencing lost before POST -> aborts immediately with 0 POSTs
  const fencedOut = await executeDeliveryJob({
    job: {
      orderId: "usd:fence-1",
      customerEmail: "a@example.com",
      areasState: buildInitialAreasState([{ irId: "fender-ultra-2", memberAreaId: "area-f" }], "2026-12-22T00:00:00.000Z"),
      prevStatus: "processing",
      attemptCount: 0,
      pollCount: 0,
      maxAttempts: 8,
      maxPolls: 12
    },
    token: "tok",
    deadlineAt: Date.now() + 10_000,
    nowMs: Date.parse("2026-12-22T00:00:00.000Z"),
    checkpointAreas: async () => ({ saved: false, fencedOut: true }),
    importEmail: async () => { posts += 1; },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false })
  });
  assert.equal(posts, 0);
  assert.equal(fencedOut.fencedOut, true);
});

test("usd-delivery-store: direct unit coverage for safeDbErrorTag, legacy seeding (H1), monotonic mirror (M6), and store queries (M7)", async () => {
  // H3: never expose WaddlerQueryError SQL params / customer_email
  const waddlerErr = Object.assign(new Error("Failed query: INSERT INTO usd_delivery_jobs ... params: buyer@secret.com"), {
    name: "WaddlerQueryError",
    cause: { code: "08006" }
  });
  const tag = safeDbErrorTag(waddlerErr);
  assert.equal(tag, "08006");
  assert.equal(tag.includes("buyer@secret.com"), false);
  assert.equal(safeDbErrorTag(new Error("params: x@y.com")), "Error");

  // H1: legacy partial_error/processing with progress STILL sets postDispatchedAt on pending areas
  const nowIso = "2026-12-22T10:00:00.000Z";
  const seeded = seedAreasFromLegacyStatus(
    [{ irId: "a", memberAreaId: "area-1" }, { irId: "b", memberAreaId: "area-2" }],
    { status: "processing", enrolled: [{ irId: "a", memberAreaId: "area-1", status: "enrolled_active" }] },
    nowIso
  );
  assert.equal(seeded[0].status, "enrolled_active");
  assert.equal(seeded[1].status, "pending");
  assert.equal(seeded[1].postDispatchedAt, nowIso, "H1: must force preflight on pending areas migrated from legacy");

  // Direct calls covering every store export + asserting monotonic mirror SQL (M6)
  const queries = [];
  const fakeSql = async (strings, ...values) => {
    const q = strings.join("?");
    queries.push({ q, values });
    if (/SELECT order_id FROM usd_delivery_jobs/i.test(q)) return [];
    if (/FROM cakto_webhook_orders/i.test(q)) return [];
    if (/INSERT INTO usd_delivery_jobs/i.test(q)) {
      return [{
        order_id: values[0], customer_email: values[1], cakto_product_id: values[2],
        item_ids: values[3], areas_state: values[4], overall_status: "processing",
        attempt_count: 0, poll_count: 0, max_attempts: 8, max_polls: 12,
        lease_token: values[7], lease_expires_at: nowIso
      }];
    }
    if (/WITH due AS/i.test(q)) return [];
    if (/UPDATE usd_delivery_jobs/i.test(q)) return [{ order_id: "usd:s-1", overall_status: "enrolled_v3" }];
    return [];
  };

  await ensureUsdDeliverySchema(fakeSql);
  const claim = await claimJobForWebhook(fakeSql, {
    orderId: "usd:s-1",
    customerEmail: "s@example.com",
    areas: [{ irId: "a", memberAreaId: "area-1" }],
    nowIso
  });
  assert.equal(claim.action, "fresh");
  assert.deepEqual(await claimDueJobsForReconcile(fakeSql, { limit: 5 }), []);
  assert.equal((await checkpointAreasState(fakeSql, { orderId: "usd:s-1", leaseToken: claim.job.leaseToken, areasState: [] })).saved, true);
  assert.equal((await saveJobOutcome(fakeSql, {
    orderId: "usd:s-1",
    leaseToken: claim.job.leaseToken,
    areasState: [],
    overallStatus: "enrolled_v3",
    attemptCount: 0,
    pollCount: 0
  })).saved, true);

  await mirrorLegacyOrderSummary(fakeSql, {
    orderId: "usd:s-1",
    customerEmail: "s@example.com",
    caktoProductId: "p",
    itemIds: ["a"],
    outcome: { overallStatus: "failed", areasState: [], summary: {}, attemptCount: 1, pollCount: 0, nextRetryAt: null }
  });
  const mirrorQuery = queries.find((entry) => /INSERT INTO cakto_webhook_orders/i.test(entry.q));
  assert.ok(mirrorQuery, "expected mirrorLegacyOrderSummary query");
  assert.match(mirrorQuery.q, /ga4_sent\s*=\s*cakto_webhook_orders\.ga4_sent/);
  assert.match(mirrorQuery.q, /WHERE[\s\S]*enrolled_v3/);
});

test("reconcile-usd-deliveries: isolates job errors (M2), refreshes token on 401 once and defers on persistent 401 (M5), and passes webhook execute catch", async () => {
  assert.equal(reconcileConfig.schedule, "*/5 * * * *");
  assert.equal(typeof reconcileDefault, "function");
  assert.ok(USD_ACTIVE_STATUSES.includes("invited_pending"));
  assert.ok(USD_TERMINAL_STATUSES.includes("exhausted"));

  for (const rel of [
    "netlify/functions/lib/usd-cakto-client.mjs",
    "netlify/functions/lib/usd-delivery-store.mjs",
    "netlify/functions/lib/usd-delivery-engine.mjs",
    "netlify/functions/reconcile-usd-deliveries.mjs",
    "netlify/functions/cakto-webhook-usd.js"
  ]) {
    const res = spawnSync("node", ["--check", path.join(ROOT, rel)]);
    assert.equal(res.status, 0, `Syntax error in ${rel}: ${res.stderr.toString()}`);
  }

  // M2: saveOutcome throw on job 1 MUST NOT abort job 2
  const savedIds = [];
  const resM2 = await reconcileUsdDeliveries({
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => ([
      { orderId: "usd:err-1", customerEmail: "1@example.com", leaseToken: crypto.randomUUID(), prevStatus: "failed", attemptCount: 1, pollCount: 0, maxAttempts: 8, maxPolls: 12, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a1" }]) },
      { orderId: "usd:ok-2", customerEmail: "2@example.com", leaseToken: crypto.randomUUID(), prevStatus: "failed", attemptCount: 1, pollCount: 0, maxAttempts: 8, maxPolls: 12, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a2" }]) }
    ]),
    getAccessToken: async () => "tok-1",
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => ({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_sql, out) => {
      if (out.orderId === "usd:err-1") throw new Error("transient neon write error params: secret@x.com");
      savedIds.push(out.orderId);
      return { saved: true, fencedOut: false };
    },
    mirrorLegacy: async () => {}
  });
  assert.equal(resM2.errors, 1);
  assert.equal(resM2.saved, 1);
  assert.deepEqual(savedIds, ["usd:ok-2"]);

  // M5: 401 on job 1 clears cache & refreshes token; second 401 defers job 3 without burning attemptCount
  let tokenFetches = 0;
  let cleared = 0;
  const deferredJobs = [];
  const resM5 = await reconcileUsdDeliveries({
    getSql: () => ({}),
    ensureSchema: async () => {},
    claimDueJobs: async () => ([
      { orderId: "usd:u-1", customerEmail: "1@example.com", leaseToken: crypto.randomUUID(), prevStatus: "failed", attemptCount: 0, pollCount: 0, maxAttempts: 8, maxPolls: 12, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a1" }]) },
      { orderId: "usd:u-2", customerEmail: "2@example.com", leaseToken: crypto.randomUUID(), prevStatus: "failed", attemptCount: 0, pollCount: 0, maxAttempts: 8, maxPolls: 12, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a2" }]) },
      { orderId: "usd:u-3", customerEmail: "3@example.com", leaseToken: crypto.randomUUID(), prevStatus: "failed", attemptCount: 0, pollCount: 0, maxAttempts: 8, maxPolls: 12, areasState: buildInitialAreasState([{ irId: "a", memberAreaId: "a3" }]) }
    ]),
    getAccessToken: async () => { tokenFetches += 1; return `tok-${tokenFetches}`; },
    clearTokenCache: () => { cleared += 1; },
    checkpointAreas: async () => ({ saved: true }),
    importEmail: async () => { throw Object.assign(new Error("401"), { status: 401 }); },
    checkEnrollment: async () => ({ found: false }),
    checkInvitation: async () => ({ found: false }),
    saveOutcome: async (_sql, out) => {
      if (out.lastError === "deferred_token_unauthorized") deferredJobs.push(out.orderId);
      return { saved: true, fencedOut: false };
    },
    mirrorLegacy: async () => {}
  });
  assert.equal(tokenFetches, 2, "must refresh token once on 401");
  assert.equal(cleared, 2);
  assert.deepEqual(deferredJobs, ["usd:u-3"], "must defer remaining jobs after second 401");
  assert.equal(resM5.deferred, 1);

  // M2 webhook: checkpointAreas throw inside single order returns controlled JSON 500
  const secret = "wh-err-secret";
  const nowSec = 1797980000;
  const rawBody = JSON.stringify({
    event: "purchase_approved",
    data: { id: "ord-ckpt-fail", status: "paid", customer: { email: "buyer@secret.com" }, offer: { id: "o1", name: "Custom Bundle TB-BASS IR USD (1 IR): Fender Ultra 2" } }
  });
  const sig = `v1=${crypto.createHmac("sha256", secret).update(`${nowSec}.${rawBody}`).digest("hex")}`;
  const whRes = await processUsdWebhookRequest(
    new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cakto-timestamp": String(nowSec), "x-cakto-signature": sig },
      body: rawBody
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => ["fender-ultra-2"],
      claimJob: async (_s, rec) => ({
        action: "fresh",
        job: { orderId: rec.orderId, customerEmail: rec.customerEmail, areasState: buildInitialAreasState(rec.areas), prevStatus: "processing", attemptCount: 0, pollCount: 0, maxAttempts: 8, maxPolls: 12, leaseToken: crypto.randomUUID() }
      }),
      getAccessToken: async () => "tok",
      checkpointAreas: async () => { throw new Error("Failed query ... params: buyer@secret.com"); },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(whRes.status, 500);
  const whBody = await whRes.text();
  assert.equal(whBody.includes("buyer@secret.com"), false);
});

test("cakto-webhook-usd batch ingestion: durably claims ALL valid orders before heavy work, handles expired deadline, slow first order, mixed batch, lookup/defer failures", async () => {
  const secret = "batch-ingest-secret";
  const nowSec = 1797980000;
  const nowMs = nowSec * 1000;
  const bundleOffer = "Custom Bundle TB-BASS IR USD (2 IRs - 10% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz";
  const signedBatch = (items) => {
    const rawBody = JSON.stringify({ event: "purchase_approved", data: items });
    const sig = `v1=${crypto.createHmac("sha256", secret).update(`${nowSec}.${rawBody}`).digest("hex")}`;
    return new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cakto-timestamp": String(nowSec), "x-cakto-signature": sig },
      body: rawBody
    });
  };
  const makeJob = (rec, prevStatus = "processing") => ({
    orderId: rec.orderId,
    customerEmail: rec.customerEmail,
    caktoProductId: rec.caktoProductId,
    itemIds: rec.itemIds,
    areasState: buildInitialAreasState(rec.areas, rec.nowIso),
    prevStatus,
    attemptCount: 0,
    pollCount: 0,
    maxAttempts: 8,
    maxPolls: 12,
    leaseToken: crypto.randomUUID()
  });

  // 1) Exact Elbs repro: [a (duplicate), b (fresh)], requestDeadlineMs=100 -> b MUST be claimed & deferred as pending_retry
  const reproClaimed = [];
  const reproSaved = [];
  let reproImports = 0;
  const reproRes = await processUsdWebhookRequest(
    signedBatch([
      { id: "a", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-a", name: bundleOffer } },
      { id: "b", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-b", name: bundleOffer } }
    ]),
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 100,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimJob: async (_sql, rec) => {
        reproClaimed.push(rec.orderId);
        return rec.orderId === "usd:a"
          ? { action: "duplicate", status: "enrolled_v3" }
          : { action: "fresh", job: makeJob(rec) };
      },
      checkpointAreas: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      importEmail: async () => { reproImports += 1; return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }; },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async (_sql, out) => { reproSaved.push(out); return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {}
    }
  );
  assert.deepEqual(reproClaimed, ["usd:a", "usd:b"], "MUST durably ingest order b even when deadline is already < 500ms");
  assert.equal(reproImports, 0, "must not start heavy Cakto HTTP call past deadline");
  assert.equal(reproRes.status, 202);
  const reproJson = await reproRes.json();
  assert.equal(reproJson.ok, true);
  assert.equal(reproJson.queuedCount, 1);
  assert.equal(reproJson.errorCount, 0);
  assert.equal(reproSaved.length, 1);
  assert.equal(reproSaved[0].orderId, "usd:b");
  assert.equal(reproSaved[0].overallStatus, "pending_retry");
  assert.equal(reproSaved[0].attemptCount, 0);
  assert.equal(reproSaved[0].lastError, "deferred_webhook_deadline");

  // 2) Slow first order: Phase 1 claims b BEFORE a runs importEmail; b is durably deferred (never dropped!)
  const timeline = [];
  const slowSaved = [];
  const slowRes = await processUsdWebhookRequest(
    signedBatch([
      { id: "slow-a", status: "paid", customer: { email: "sa@example.com" }, offer: { id: "off-sa", name: bundleOffer } },
      { id: "wait-b", status: "paid", customer: { email: "sb@example.com" }, offer: { id: "off-sb", name: bundleOffer } }
    ]),
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 1200,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimJob: async (_sql, rec) => {
        timeline.push(`claim:${rec.orderId}`);
        return { action: "fresh", job: makeJob(rec) };
      },
      checkpointAreas: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      importEmail: async (_tok, _area, email) => {
        timeline.push(`import:${email}`);
        if (email === "sa@example.com") {
          await new Promise((r) => setTimeout(r, 850));
        }
        return { status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async (_sql, out) => { slowSaved.push(out); return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(timeline[0], "claim:usd:slow-a");
  assert.equal(timeline[1], "claim:usd:wait-b", "order b must be claimed BEFORE order a starts importEmail");
  assert.ok(timeline.indexOf("claim:usd:wait-b") < timeline.indexOf("import:sa@example.com"));
  assert.equal(slowRes.status, 202);
  const waitBSaved = slowSaved.find((s) => s.orderId === "usd:wait-b");
  assert.ok(waitBSaved);
  assert.equal(waitBSaved.overallStatus, "pending_retry");

  // 3) Mixed batch: unpaid, missing email, invalid offer, batch dup, claim failure on one, lookup failure on one, valid one
  const mixedClaimed = [];
  const mixedRes = await processUsdWebhookRequest(
    signedBatch([
      { id: "unpaid-1", status: "waiting_payment", customer: { email: "u@example.com" }, offer: { id: "o", name: bundleOffer } },
      { id: "", status: "paid", customer: { email: "no-id@example.com" }, offer: { id: "o", name: bundleOffer } },
      { id: "bad-offer", status: "paid", customer: { email: "bad@example.com" }, offer: { id: "off-unknown", name: "Totally Different Product" } },
      { id: "lookup-err", status: "paid", customer: { email: "le@example.com" }, offer: { id: "off-db-err", name: "Unknown Name" } },
      { id: "claim-err", status: "paid", customer: { email: "ce@example.com" }, offer: { id: "off-ce", name: bundleOffer } },
      { id: "ok-x", status: "paid", customer: { email: "x@example.com" }, offer: { id: "off-x", name: bundleOffer } },
      { id: "ok-x", status: "paid", customer: { email: "x@example.com" }, offer: { id: "off-x", name: bundleOffer } }
    ]),
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async (_sql, offerId) => {
        if (offerId === "off-db-err") throw Object.assign(new Error("params: le@example.com"), { code: "08006" });
        return [];
      },
      claimJob: async (_sql, rec) => {
        mixedClaimed.push(rec.orderId);
        if (rec.orderId === "usd:claim-err") throw Object.assign(new Error("params: ce@example.com"), { code: "40001" });
        return { action: "fresh", job: makeJob(rec) };
      },
      checkpointAreas: async () => ({ saved: true }),
      getAccessToken: async () => "tok",
      importEmail: async () => ({ status: "completed", summary: { criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      checkEnrollment: async () => ({ found: false }),
      checkInvitation: async () => ({ found: false }),
      saveOutcome: async () => ({ saved: true, fencedOut: false }),
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(mixedRes.status, 500);
  assert.deepEqual(mixedClaimed, ["usd:claim-err", "usd:ok-x"], "claim-err must NOT prevent ok-x from ingesting; invalid/unpaid/lookup-err never claimed");
  const mixedText = await mixedRes.text();
  assert.equal(mixedText.includes("le@example.com"), false);
  assert.equal(mixedText.includes("ce@example.com"), false);
  const mixedJson = JSON.parse(mixedText);
  assert.equal(mixedJson.orders[0].skipped, "order_not_paid");
  assert.equal(mixedJson.orders[1].skipped, "missing_order_or_email");
  assert.equal(mixedJson.orders[2].skipped, "no_matching_usd_bundle_items");
  assert.equal(mixedJson.orders[3].error, "Offer lookup failed");
  assert.equal(mixedJson.orders[3].errorCode, "08006");
  assert.equal(mixedJson.orders[4].error, "Order claim failed");
  assert.equal(mixedJson.orders[4].errorCode, "40001");
  assert.equal(mixedJson.orders[5].status, "enrolled_v3");
  assert.equal(mixedJson.orders[6].duplicateInBatch, true);

  // 4) Defer saveOutcome failure MUST return HTTP 500 (never 2xx when lease release fails!)
  const deferFailRes = await processUsdWebhookRequest(
    signedBatch([
      { id: "df-a", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-a", name: bundleOffer } },
      { id: "df-b", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-b", name: bundleOffer } }
    ]),
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 100,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimJob: async (_sql, rec) => ({ action: "fresh", job: makeJob(rec) }),
      saveOutcome: async () => { throw Object.assign(new Error("db down"), { code: "08006" }); },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(deferFailRes.status, 500);
  const deferFailJson = await deferFailRes.json();
  assert.equal(deferFailJson.orders[0].persisted, true);
  assert.equal(deferFailJson.orders[1].persisted, true);

  // 5) Resumed invited_pending deferred by deadline preserves invited_pending (never downgrades to pending_retry)
  const invDeferSaved = [];
  const invDeferRes = await processUsdWebhookRequest(
    signedBatch([
      { id: "inv-def-1", status: "paid", customer: { email: "i@example.com" }, offer: { id: "off-i", name: bundleOffer } }
    ]),
    {
      secret,
      nowSeconds: nowSec,
      nowMs,
      requestDeadlineMs: 0,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimJob: async (_sql, rec) => ({
        action: "resume",
        job: {
          ...makeJob(rec, "invited_pending"),
          areasState: makeJob(rec).areasState.map((a) => ({ ...a, status: "invited_pending", inviteSent: true }))
        }
      }),
      saveOutcome: async (_sql, out) => { invDeferSaved.push(out); return { saved: true, fencedOut: false }; },
      mirrorLegacy: async () => {}
    }
  );
  assert.equal(invDeferRes.status, 202);
  assert.equal(invDeferSaved[0].overallStatus, "invited_pending");
  assert.equal(invDeferSaved[0].attemptCount, 0);
});
