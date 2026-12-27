import { markDeliveryWake } from './lib/delivery-wake-gate.mjs';
import { verifyCaktoWebhookOrigin } from './lib/cakto-webhook-processor.mjs';
import {
  resolveUsdIrIdsFromOfferName,
  resolveUsdMemberAreasForIrIds
} from './lib/cart-catalog-usd.mjs';
import {
  getEnv,
  getSqlClient,
  ensureCartSchema,
  findOrderItemsByOfferId
} from './lib/db.mjs';
import {
  clearUsdCaktoTokenCache,
  getUsdCaktoAccessToken,
  checkUsdMemberEnrollment,
  checkUsdMemberInvitation,
  importUsdMemberEmail
} from './lib/usd-cakto-client.mjs';
import {
  DEFAULT_WEBHOOK_LEASE_SECONDS,
  safeDbErrorTag,
  ensureUsdDeliverySchema,
  claimJobForWebhook,
  checkpointAreasState,
  saveJobOutcome,
  mirrorLegacyOrderSummary
} from './lib/usd-delivery-store.mjs';
import {
  buildTokenFailureOutcome,
  executeDeliveryJob,
  sanitizeErrorCode,
  summarizeAreasState
} from './lib/usd-delivery-engine.mjs';

const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS = 3500;
const MIN_PROCESS_BUDGET_MS = 500;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function normalizeEntries(rawData) {
  if (Array.isArray(rawData)) return rawData;
  if (rawData && typeof rawData === 'object') return [rawData];
  return [];
}

async function resolveAreasForOrder(data, ctx) {
  const offerId = String(data?.offer?.id || '').trim();
  const offerName = String(data?.offer?.name || data?.product?.name || '').trim();
  let irIds = [];
  let lookupError = false;
  let lookupErrorCode = null;

  if (offerId) {
    try {
      const cachedItems = await ctx.findByOffer(ctx.sql, offerId);
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        irIds = cachedItems;
      }
    } catch (err) {
      lookupError = true;
      lookupErrorCode = safeDbErrorTag(err);
      console.error('[cakto-webhook-usd] findByOffer failed:', lookupErrorCode);
    }
  }

  let areas = resolveUsdMemberAreasForIrIds(irIds);
  if (areas.length === 0) {
    const fallbackIrIds = resolveUsdIrIdsFromOfferName(offerName);
    const fallbackAreas = resolveUsdMemberAreasForIrIds(fallbackIrIds);
    if (fallbackAreas.length > 0) {
      irIds = fallbackIrIds;
      areas = fallbackAreas;
      if (lookupError) {
        console.warn('[cakto-webhook-usd] findByOffer fallback_used:', lookupErrorCode);
      }
    }
  }
  return { irIds, areas, lookupError, lookupErrorCode };
}

function buildOrderHttpResponse(orderId, execOutcome) {
  const { summary, overallStatus, areasState, nextRetryAt } = execOutcome;
  const isRetryableFailure = overallStatus === 'failed'
    || overallStatus === 'partial_error'
    || overallStatus === 'exhausted';
  return {
    httpStatus: isRetryableFailure ? 500 : 200,
    body: {
      ok: !isRetryableFailure,
      status: overallStatus,
      orderId,
      enrolledCount: summary.count,
      invitedCount: summary.invitedCount,
      errorCount: summary.errorCount,
      manualCount: summary.manualCount,
      nextRetryAt,
      enrolled: summary.enrolled,
      invited: summary.invited,
      errors: summary.errors,
      manual: summary.manual,
      results: areasState
    }
  };
}

async function persistAndMirrorOutcome(ctx, { orderId, email, productId, irIds, job, outcome }) {
  const saveRes = await ctx.saveOutcome(ctx.sql, {
    orderId,
    leaseToken: job.leaseToken,
    areasState: outcome.areasState,
    overallStatus: outcome.overallStatus,
    attemptCount: outcome.attemptCount,
    pollCount: outcome.pollCount,
    nextRetryAt: outcome.nextRetryAt,
    lastError: outcome.lastError
  });
  if (!saveRes?.saved) {
    return saveRes;
  }
  await ctx.mirrorLegacy(ctx.sql, {
    orderId,
    customerEmail: email,
    caktoProductId: productId,
    itemIds: irIds,
    outcome
  }).catch((err) => {
    console.error('[cakto-webhook-usd] mirrorLegacy failed:', orderId, safeDbErrorTag(err));
  });
  return saveRes;
}

/**
 * Phase 1: validates and durably persists an order into usd_delivery_jobs
 * without deadline short-circuiting or heavy external Cakto HTTP calls.
 */
async function ingestWebhookOrderEntry(data, ctx, seenIds) {
  const orderId = String(data?.id || '').trim();
  const email = String(data?.customer?.email || '').trim().toLowerCase();
  const rawStatus = data?.status !== undefined && data?.status !== null
    ? String(data.status).trim().toLowerCase()
    : '';

  if (rawStatus && rawStatus !== 'paid') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: 'order_not_paid', orderId } } };
  }
  if (!orderId || !email) {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: 'missing_order_or_email' } } };
  }
  if (seenIds.has(orderId)) {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, duplicateInBatch: true, orderId } } };
  }
  seenIds.add(orderId);

  const { irIds, areas, lookupError, lookupErrorCode } = await resolveAreasForOrder(data, ctx);
  if (areas.length === 0) {
    if (lookupError) {
      return {
        done: true,
        outcome: {
          httpStatus: 500,
          body: { ok: false, error: 'Offer lookup failed', errorCode: lookupErrorCode, orderId, errorCount: 1 }
        }
      };
    }
    const reason = irIds.length === 0 ? 'no_matching_usd_bundle_items' : 'no_matching_usd_member_areas';
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: reason, orderId } } };
  }

  const claimKey = `usd:${orderId}`;
  const productId = String(data?.product?.id || '');
  let claim;
  try {
    claim = await ctx.claimJob(ctx.sql, {
      orderId: claimKey,
      customerEmail: email,
      caktoProductId: productId,
      itemIds: irIds,
      areas,
      leaseSeconds: ctx.leaseSeconds,
      nowIso: new Date(ctx.nowMs).toISOString()
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] claim failed:', errorCode);
    return {
      done: true,
      outcome: { httpStatus: 500, body: { ok: false, error: 'Order claim failed', errorCode, orderId, errorCount: 1 } }
    };
  }

  if (claim.action === 'duplicate') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, duplicate: true, orderId } } };
  }
  if (claim.action === 'terminal') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, terminal: true, status: claim.status, orderId } } };
  }
  if (claim.action === 'in_progress') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, inProgress: true, orderId } } };
  }

  return {
    done: false,
    item: { orderId, claimKey, email, productId, irIds, job: claim.job }
  };
}

async function deferClaimedWebhookJob(ctx, item, reason = 'deferred_webhook_deadline') {
  const { orderId, claimKey, email, productId, irIds, job } = item;
  const areasState = job.areasState || [];
  const resumableStatus = ['pending_retry', 'invited_pending', 'partial_error', 'failed'].includes(job.prevStatus)
    ? job.prevStatus
    : 'pending_retry';
  const nextRetryAt = new Date(ctx.nowMs).toISOString();
  const outcome = {
    areasState,
    overallStatus: resumableStatus,
    attemptCount: Number(job.attemptCount || 0),
    pollCount: Number(job.pollCount || 0),
    nextRetryAt,
    lastError: reason,
    summary: summarizeAreasState(areasState)
  };

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, { orderId: claimKey, email, productId, irIds, job, outcome });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] defer failed:', claimKey, errorCode);
    return {
      httpStatus: 500,
      body: {
        ok: false,
        error: 'Order defer failed',
        errorCode,
        persisted: true,
        status: resumableStatus,
        orderId,
        errorCount: 1
      }
    };
  }
  if (!saveRes?.saved) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }
  return {
    httpStatus: 202,
    body: {
      ok: true,
      queued: true,
      status: resumableStatus,
      orderId,
      nextRetryAt
    }
  };
}

/**
 * Phase 2: executes an already-claimed durable job within the remaining request budget.
 */
async function executeClaimedWebhookJob(ctx, item) {
  const { orderId, claimKey, email, productId, irIds, job } = item;
  if ((ctx.deadlineAt - Date.now()) < MIN_PROCESS_BUDGET_MS) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  const remainingForToken = ctx.deadlineAt - Date.now() - 250;
  if (remainingForToken < 250) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  let token;
  try {
    token = await ctx.getToken(Math.min(ctx.httpTimeoutMs, remainingForToken));
  } catch (err) {
    const code = sanitizeErrorCode(err);
    const tokenOutcome = buildTokenFailureOutcome(job, code, ctx.nowMs, err?.retryAfterSeconds);
    await persistAndMirrorOutcome(ctx, { orderId: claimKey, email, productId, irIds, job, outcome: tokenOutcome })
      .catch((saveErr) => console.error('[cakto-webhook-usd] save token fail:', claimKey, safeDbErrorTag(saveErr)));
    console.error('[cakto-webhook-usd] token failed:', orderId, code);
    return {
      httpStatus: 500,
      body: { error: 'Enrollment failed', status: tokenOutcome.overallStatus, orderId, nextRetryAt: tokenOutcome.nextRetryAt, errorCount: 1 }
    };
  }

  let execOutcome;
  try {
    execOutcome = await executeDeliveryJob({
      job,
      token,
      deadlineAt: ctx.deadlineAt,
      httpTimeoutMs: ctx.httpTimeoutMs,
      nowMs: ctx.nowMs,
      checkpointAreas: (areasState) => ctx.checkpointAreas(ctx.sql, {
        orderId: claimKey,
        leaseToken: job.leaseToken,
        areasState
      }),
      importEmail: ctx.importEmail,
      checkEnrollment: ctx.checkEnrollment,
      checkInvitation: ctx.checkInvitation,
      onUnauthorized: () => clearUsdCaktoTokenCache()
    });
  } catch (err) {
    console.error('[cakto-webhook-usd] execute failed:', orderId, safeDbErrorTag(err));
    return { httpStatus: 500, body: { error: 'Enrollment failed', orderId, errorCount: 1 } };
  }

  if (execOutcome.fencedOut) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, {
      orderId: claimKey,
      email,
      productId,
      irIds,
      job,
      outcome: execOutcome
    });
  } catch (err) {
    console.error('[cakto-webhook-usd] saveOutcome failed:', claimKey, safeDbErrorTag(err));
    return { httpStatus: 500, body: { error: 'Enrollment persistence failed', orderId, errorCount: 1 } };
  }

  if (!saveRes?.saved) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }

  return buildOrderHttpResponse(orderId, execOutcome);
}

export async function processUsdWebhookRequest(req, deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const requestDeadlineMs = Number.isFinite(deps.requestDeadlineMs)
    ? deps.requestDeadlineMs
    : DEFAULT_REQUEST_DEADLINE_MS;
  const deadlineAt = Date.now() + requestDeadlineMs;

  if (req.method === 'GET') return json({ ok: true, service: 'cakto-webhook-usd' }, 200);
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const rawBody = await req.text();
  let payload;
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch (_err) {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const headers = Object.fromEntries(req.headers.entries());
  const secret = deps.secret ?? getEnv('CAKTO_USD_WEBHOOK_SECRET', '');
  if (!verifyCaktoWebhookOrigin({ rawBody, headers, payload, secret, nowSeconds: deps.nowSeconds })) {
    return json({ error: 'Unauthorized webhook' }, 401);
  }

  if (payload?.event !== 'purchase_approved') {
    return json({ ok: true, ignored: true, event: payload?.event || null }, 200);
  }

  const entries = normalizeEntries(payload?.data);
  if (entries.length === 0) {
    return json({ ok: true, skipped: 'empty_data' }, 200);
  }

  // Wake is sent only after the purchase webhook has been authenticated.
  if (deps.markWake) await deps.markWake();
  let sql;
  try {
    sql = (deps.getSql || getSqlClient)();
    const ensureSchema = deps.ensureSchema || (async (s) => {
      await ensureCartSchema(s);
      await ensureUsdDeliverySchema(s);
    });
    await ensureSchema(sql);
  } catch (err) {
    console.error('[cakto-webhook-usd] database init failed:', safeDbErrorTag(err));
    return json({ error: 'Database unavailable' }, 500);
  }

  const ctx = {
    sql,
    nowMs,
    deadlineAt,
    leaseSeconds: Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_WEBHOOK_LEASE_SECONDS,
    httpTimeoutMs: Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS,
    findByOffer: deps.findByOffer || findOrderItemsByOfferId,
    claimJob: deps.claimJob || claimJobForWebhook,
    checkpointAreas: deps.checkpointAreas || checkpointAreasState,
    saveOutcome: deps.saveOutcome || saveJobOutcome,
    mirrorLegacy: deps.mirrorLegacy || mirrorLegacyOrderSummary,
    importEmail: deps.importEmail || ((tok, areaId, email, t) => importUsdMemberEmail(tok, areaId, email, fetch, { timeoutMs: t })),
    checkEnrollment: deps.checkEnrollment || ((tok, areaId, email, t) => checkUsdMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t })),
    checkInvitation: deps.checkInvitation || ((tok, areaId, email, t) => checkUsdMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t })),
    getToken: deps.getAccessToken || ((t) => getUsdCaktoAccessToken(fetch, {
      clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
      clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', ''),
      timeoutMs: t
    }))
  };

  // Phase 1: durably ingest ALL valid entries before any heavy Cakto processing.
  const seenIds = new Set();
  const outcomes = new Array(entries.length);
  const pendingItems = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const id = String(entry?.id || '').trim();
    try {
      const ingested = await ingestWebhookOrderEntry(entry, ctx, seenIds);
      if (ingested.done) {
        outcomes[i] = ingested.outcome;
      } else {
        pendingItems.push({ index: i, item: ingested.item });
      }
    } catch (err) {
      const errorCode = safeDbErrorTag(err);
      console.error('[cakto-webhook-usd] batch ingest failed:', id, errorCode);
      outcomes[i] = {
        httpStatus: 500,
        body: { ok: false, error: 'Order ingestion failed', errorCode, orderId: id || null, errorCount: 1 }
      };
    }
  }

  // Phase 2: execute claimed jobs while budget permits; defer remaining jobs durably in parallel.
  for (let p = 0; p < pendingItems.length; p += 1) {
    if ((deadlineAt - Date.now()) < MIN_PROCESS_BUDGET_MS) {
      const remaining = pendingItems.slice(p);
      const deferredOutcomes = await Promise.all(
        remaining.map(({ item }) => deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline'))
      );
      remaining.forEach(({ index }, idx) => {
        outcomes[index] = deferredOutcomes[idx];
      });
      break;
    }
    const { index, item } = pendingItems[p];
    try {
      outcomes[index] = await executeClaimedWebhookJob(ctx, item);
    } catch (err) {
      const errorCode = safeDbErrorTag(err);
      console.error('[cakto-webhook-usd] batch execute failed:', item.orderId, errorCode);
      outcomes[index] = {
        httpStatus: 500,
        body: { ok: false, error: 'Order processing failed', errorCode, orderId: item.orderId, errorCount: 1 }
      };
    }
  }

  if (entries.length === 1) {
    return json(outcomes[0].body, outcomes[0].httpStatus);
  }

  const hasFailure = outcomes.some((o) => o.httpStatus >= 500);
  const hasQueued = outcomes.some((o) => o.httpStatus === 202);
  const enrolledCount = outcomes.reduce((acc, o) => acc + Number(o.body?.enrolledCount || 0), 0);
  const invitedCount = outcomes.reduce((acc, o) => acc + Number(o.body?.invitedCount || 0), 0);
  const queuedCount = outcomes.reduce((acc, o) => acc + (o.body?.queued ? 1 : 0), 0);
  const errorCount = outcomes.reduce((acc, o) => acc + Number(o.body?.errorCount || 0), 0);

  return json({
    ok: !hasFailure,
    batch: true,
    enrolledCount,
    invitedCount,
    queuedCount,
    errorCount,
    orders: outcomes.map((o) => o.body)
  }, hasFailure ? 500 : (hasQueued ? 202 : 200));
}

export default async function handler(req) {
  return processUsdWebhookRequest(req, { markWake: () => markDeliveryWake('usd') });
}
