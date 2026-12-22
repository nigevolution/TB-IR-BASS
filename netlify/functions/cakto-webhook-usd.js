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
  sanitizeErrorCode
} from './lib/usd-delivery-engine.mjs';

const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS = 3500;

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

  if (offerId) {
    try {
      const cachedItems = await ctx.findByOffer(ctx.sql, offerId);
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        irIds = cachedItems;
      }
    } catch (err) {
      console.error('[cakto-webhook-usd] findByOffer failed:', safeDbErrorTag(err));
    }
  }

  let areas = resolveUsdMemberAreasForIrIds(irIds);
  if (areas.length === 0) {
    const fallbackIrIds = resolveUsdIrIdsFromOfferName(offerName);
    const fallbackAreas = resolveUsdMemberAreasForIrIds(fallbackIrIds);
    if (fallbackAreas.length > 0) {
      irIds = fallbackIrIds;
      areas = fallbackAreas;
    }
  }
  return { irIds, areas };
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

async function processSingleOrderEntry(data, ctx) {
  const orderId = String(data?.id || '').trim();
  const email = String(data?.customer?.email || '').trim().toLowerCase();
  const rawStatus = data?.status !== undefined && data?.status !== null
    ? String(data.status).trim().toLowerCase()
    : '';

  if (rawStatus && rawStatus !== 'paid') {
    return { httpStatus: 200, body: { ok: true, skipped: 'order_not_paid', orderId } };
  }
  if (!orderId || !email) {
    return { httpStatus: 200, body: { ok: true, skipped: 'missing_order_or_email' } };
  }

  const { irIds, areas } = await resolveAreasForOrder(data, ctx);
  if (irIds.length === 0) {
    return { httpStatus: 200, body: { ok: true, skipped: 'no_matching_usd_bundle_items', orderId } };
  }
  if (areas.length === 0) {
    return { httpStatus: 200, body: { ok: true, skipped: 'no_matching_usd_member_areas', orderId } };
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
    console.error('[cakto-webhook-usd] claim failed:', safeDbErrorTag(err));
    return { httpStatus: 500, body: { error: 'Order claim failed', orderId } };
  }

  if (claim.action === 'duplicate') {
    return { httpStatus: 200, body: { ok: true, duplicate: true, orderId } };
  }
  if (claim.action === 'terminal') {
    return { httpStatus: 200, body: { ok: true, terminal: true, status: claim.status, orderId } };
  }
  if (claim.action === 'in_progress') {
    return { httpStatus: 200, body: { ok: true, inProgress: true, orderId } };
  }

  const job = claim.job;
  const remainingForToken = ctx.deadlineAt - Date.now() - 250;
  let token;
  if (remainingForToken < 250) {
    const tokenTimeoutOutcome = buildTokenFailureOutcome(job, 'deadline_before_token', ctx.nowMs);
    await persistAndMirrorOutcome(ctx, { orderId: claimKey, email, productId, irIds, job, outcome: tokenTimeoutOutcome })
      .catch((err) => console.error('[cakto-webhook-usd] save deadline fail:', claimKey, safeDbErrorTag(err)));
    return { httpStatus: 500, body: { error: 'Enrollment deferred', status: tokenTimeoutOutcome.overallStatus, orderId, errorCount: 1 } };
  }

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
    return { httpStatus: 500, body: { error: 'Enrollment failed', orderId } };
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
    return { httpStatus: 500, body: { error: 'Enrollment persistence failed', orderId } };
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

  if (entries.length === 1) {
    const single = await processSingleOrderEntry(entries[0], ctx);
    return json(single.body, single.httpStatus);
  }

  const seenIds = new Set();
  const outcomes = [];
  for (const entry of entries) {
    const id = String(entry?.id || '').trim();
    if (id) {
      if (seenIds.has(id)) {
        outcomes.push({ httpStatus: 200, body: { ok: true, duplicateInBatch: true, orderId: id } });
        continue;
      }
      seenIds.add(id);
    }
    if (outcomes.length > 0 && (deadlineAt - Date.now()) < 500) {
      outcomes.push({
        httpStatus: 500,
        body: { ok: false, error: 'Deadline exceeded before processing order', orderId: id || null, errorCount: 1 }
      });
      continue;
    }
    try {
      outcomes.push(await processSingleOrderEntry(entry, ctx));
    } catch (err) {
      console.error('[cakto-webhook-usd] batch item failed:', id, safeDbErrorTag(err));
      outcomes.push({
        httpStatus: 500,
        body: { ok: false, error: 'Order processing failed', orderId: id || null, errorCount: 1 }
      });
    }
  }

  const hasFailure = outcomes.some((o) => o.httpStatus >= 500);
  const enrolledCount = outcomes.reduce((acc, o) => acc + Number(o.body?.enrolledCount || 0), 0);
  const invitedCount = outcomes.reduce((acc, o) => acc + Number(o.body?.invitedCount || 0), 0);
  const errorCount = outcomes.reduce((acc, o) => acc + Number(o.body?.errorCount || 0), 0);

  return json({
    ok: !hasFailure,
    batch: true,
    enrolledCount,
    invitedCount,
    errorCount,
    orders: outcomes.map((o) => o.body)
  }, hasFailure ? 500 : 200);
}

export default async function handler(req) {
  return processUsdWebhookRequest(req);
}
