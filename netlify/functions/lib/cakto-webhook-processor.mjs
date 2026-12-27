import crypto from 'node:crypto';
import {
  IR_CATALOG_BY_ID,
  getCartParentProductId,
  resolveStaticIrIdsForProduct,
  resolveIrIdsFromOfferName,
  resolveMemberAreasForIrIds
} from './cart-catalog.mjs';
import {
  getEnv,
  getSqlClient,
  ensureCartSchema,
  findOrderItemsByOfferId,
  findOrderItemsByProductId,
  claimWebhookOrder,
  markWebhookOrderResult,
  upsertBuyerDirectoryRecord
} from './db.mjs';
import {
  clearBrlCaktoTokenCache,
  getBrlCaktoAccessToken,
  fetchBrlCaktoOrder,
  checkBrlMemberEnrollment,
  checkBrlMemberInvitation,
  importBrlMemberEmail
} from './brl-cakto-client.mjs';
import {
  DEFAULT_BRL_WEBHOOK_LEASE_SECONDS,
  safeDbErrorTag,
  ensureBrlDeliverySchema,
  claimBrlJobForWebhook,
  checkpointBrlAreasState,
  markBrlOrderVerifiedPaid,
  updateBrlJobCustomerEmail,
  getBrlJobSideEffectState,
  markBrlSideEffects,
  saveBrlJobOutcome,
  mirrorLegacyBrlOrderSummary
} from './brl-delivery-store.mjs';
import {
  buildBrlTokenFailureOutcome,
  executeBrlDeliveryJob,
  sanitizeErrorCode,
  summarizeBrlAreasState
} from './brl-delivery-engine.mjs';
import {
  computeSideEffectsRetryPlan,
  deriveLifecycleEventFromOrderStatus,
  persistBrlBuyerDirectoryEntry,
  runBrlOrderSideEffects
} from './brl-side-effects.mjs';
import { sendGa4Purchase } from './ga4-purchase.mjs';
import { resolveDatabaseBackend } from './oracle-local-sql.mjs';
import {
  isRpcNotConfiguredError,
  resolveDeliveryAdapter
} from './delivery-backend-adapter.mjs';

const MAX_CLOCK_SKEW_SECONDS = 300;
const ORDER_ID_PREFIX_RE = /^(usd|brl):/i;

async function runWithOwnershipGate({ deps, market, opId, fn }) {
  const mode = deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy');
  let backend;
  try {
    backend = deps.backend ?? resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
  } catch (err) {
    console.error('[cakto-webhook] invalid database backend:', safeDbErrorTag(err));
    return { admitted: false, skipped: 'ownership_invalid', statusCode: 503, failureKind: 'ownership_blocked' };
  }
  if (typeof deps.withOwnership === 'function') {
    return deps.withOwnership({
      store: deps.ownershipStore,
      mode,
      backend,
      market,
      opId,
      now: deps.now,
      maxCasRetries: deps.maxCasRetries,
      fn
    });
  }
  if (mode === 'legacy' && backend === 'neon') {
    const value = await fn({ epoch: null, backend, mode, assertStillOwner: deps.assertStillOwner });
    return { admitted: true, epoch: null, opId, value };
  }
  if (mode !== 'managed' || !['oracle-local', 'neon'].includes(backend)) {
    return { admitted: false, skipped: 'ownership_invalid', statusCode: 503, failureKind: 'ownership_blocked' };
  }
  try {
    const { withOwnedDeliveryOperation } = await import('./ownership-controller.mjs');
    return await withOwnedDeliveryOperation({
      store: deps.ownershipStore,
      mode,
      backend,
      market,
      opId,
      now: deps.now,
      maxCasRetries: deps.maxCasRetries,
      fn
    });
  } catch (err) {
    console.error('[cakto-webhook] ownership controller unavailable:', safeDbErrorTag(err));
    return { admitted: false, skipped: 'ownership_unavailable', statusCode: 503, failureKind: 'ownership_blocked' };
  }
}
const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS = 3500;
const MIN_PROCESS_BUDGET_MS = 500;
const MIN_FETCH_ORDER_BUDGET_MS = 350;

const STATUS_TRACKED_EVENTS = new Set([
  'refund',
  'chargeback',
  'subscription_canceled',
  'subscription_renewed'
]);

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  const target = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === target) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

function decodeEventBody(event) {
  if (event?.body == null) return '{}';
  if (typeof event.body !== 'string') return JSON.stringify(event.body);
  if (event.isBase64Encoded) {
    return Buffer.from(event.body, 'base64').toString('utf8');
  }
  return event.body;
}

/**
 * Valida a autenticidade de eventos enviados pela Cakto via HMAC v1 (com janela de 300s)
 * ou fallback seguro para o campo `secret` no payload.
 * Compartilhado com `cakto-webhook-usd.js` — manter assinatura e comportamento intactos.
 */
export function verifyCaktoWebhookOrigin({
  rawBody = '',
  headers = {},
  payload = {},
  secret = '',
  nowSeconds
} = {}) {
  const normalizedSecret = String(secret || '').trim();
  if (!normalizedSecret) return false;

  const timestampRaw = getHeaderCaseInsensitive(headers, 'x-cakto-timestamp');
  const signatureRaw = getHeaderCaseInsensitive(headers, 'x-cakto-signature');

  if (timestampRaw !== undefined || signatureRaw !== undefined) {
    if (!timestampRaw || !signatureRaw) return false;
    const timestampNum = Number(timestampRaw);
    if (!Number.isFinite(timestampNum)) return false;

    const now = Number.isFinite(nowSeconds)
      ? nowSeconds
      : Math.floor(Date.now() / 1000);
    if (Math.abs(now - timestampNum) > MAX_CLOCK_SKEW_SECONDS) return false;

    const expectedSig = `v1=${crypto
      .createHmac('sha256', normalizedSecret)
      .update(`${timestampRaw}.${rawBody}`)
      .digest('hex')}`;

    const candidates = String(signatureRaw)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return candidates.some((candidate) => safeTimingEqual(candidate, expectedSig));
  }

  return typeof payload?.secret === 'string' && safeTimingEqual(payload.secret, normalizedSecret);
}

export function buildResolvedBrlItems(irIds, order) {
  if (!Array.isArray(irIds) || irIds.length === 0) return [];
  return irIds.map((irId) => {
    const catalogItem = IR_CATALOG_BY_ID[irId];
    return {
      item_id: irId,
      item_name: catalogItem?.nome || order?.product?.name || irId,
      listPrice: Number(catalogItem?.preco || 0)
    };
  });
}

function resolveAreas(irIds, memberMapOverride) {
  if (!Array.isArray(irIds) || irIds.length === 0) return [];
  if (memberMapOverride && typeof memberMapOverride === 'object') {
    const seen = new Set();
    const out = [];
    for (const irId of irIds) {
      const areaId = memberMapOverride[irId];
      if (areaId && !seen.has(areaId)) {
        seen.add(areaId);
        out.push({ irId, memberAreaId: areaId });
      }
    }
    return out;
  }
  return resolveMemberAreasForIrIds(irIds)
    .map((entry) => (typeof entry === 'string' ? { irId: entry, memberAreaId: entry } : entry))
    .filter((entry) => Boolean(entry?.memberAreaId));
}

function extractOfferIdFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const pathname = new URL(rawUrl).pathname.replace(/^\/+|\/+$/g, '');
    const lastSeg = pathname.split('/').pop() || '';
    const clean = lastSeg.replace(/^checkout\//i, '').split('_')[0].trim();
    return /^[A-Za-z0-9]+$/.test(clean) ? clean : '';
  } catch {
    return '';
  }
}

async function resolveIrIdsForOrder({ sql, order, entry, findOrderItems, findOrderItemsByOffer }) {
  const candidateOfferIds = [...new Set([
    entry?.offer?.id,
    order?.offer?.id,
    extractOfferIdFromUrl(entry?.checkoutUrl),
    extractOfferIdFromUrl(order?.checkoutUrl)
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean))];

  const candidateProductIds = [
    order?.product?.id,
    entry?.product?.id,
    order?.offer?.product?.id
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  const primaryProductId = candidateProductIds[0] || '';
  let lookupError = false;
  let lookupErrorCode = null;
  let lookupNoSideEffect = false;
  let lookupStatus = 0;
  let activeSql = sql;

  if (activeSql && findOrderItemsByOffer) {
    for (const offerId of candidateOfferIds) {
      try {
        const offerItems = await findOrderItemsByOffer(activeSql, offerId);
        if (Array.isArray(offerItems) && offerItems.length > 0) {
          return { productId: primaryProductId, irIds: offerItems, lookupError: false, lookupErrorCode: null, lookupNoSideEffect: false, lookupStatus: 0 };
        }
      } catch (err) {
        lookupError = true;
        lookupErrorCode = safeDbErrorTag(err);
        lookupNoSideEffect = err?.noSideEffect === true;
        lookupStatus = Number(err?.status || 0);
        console.error('[cakto-webhook] offer lookup failed:', lookupErrorCode);
        activeSql = null;
        break;
      }
    }
  }

  const sharedParentId = getCartParentProductId();
  for (const productId of candidateProductIds) {
    if (activeSql && productId !== sharedParentId && findOrderItems) {
      try {
        const dbItems = await findOrderItems(activeSql, productId);
        if (Array.isArray(dbItems) && dbItems.length > 0) {
          return { productId, irIds: dbItems, lookupError: false, lookupErrorCode: null, lookupNoSideEffect: false, lookupStatus: 0 };
        }
      } catch (err) {
        lookupError = true;
        lookupErrorCode = safeDbErrorTag(err);
        lookupNoSideEffect = err?.noSideEffect === true;
        lookupStatus = Number(err?.status || 0);
        console.error('[cakto-webhook] product lookup failed:', lookupErrorCode);
        activeSql = null;
      }
    }
    const staticItems = resolveStaticIrIdsForProduct(productId);
    if (staticItems.length > 0) {
      return { productId, irIds: staticItems, lookupError: false, lookupErrorCode: null, lookupNoSideEffect: false, lookupStatus: 0 };
    }
  }

  const candidateOfferNames = [
    entry?.offer?.name,
    order?.offer?.name,
    order?.product?.name,
    entry?.product?.name
  ];
  for (const name of candidateOfferNames) {
    const parsedItems = resolveIrIdsFromOfferName(name);
    if (parsedItems.length > 0) {
      return { productId: primaryProductId, irIds: parsedItems, lookupError: false, lookupErrorCode: null, lookupNoSideEffect: false, lookupStatus: 0 };
    }
  }

  return { productId: primaryProductId, irIds: [], lookupError, lookupErrorCode, lookupNoSideEffect, lookupStatus };
}

function isAllAreasEnrolled(job) {
  return job?.prevStatus === 'enrolled_v3'
    || (Array.isArray(job?.areasState)
      && job.areasState.length > 0
      && job.areasState.every((a) => a?.status === 'enrolled_active'));
}

async function checkStillOwner(ctx) {
  if (typeof ctx.assertStillOwner !== 'function') return true;
  try {
    return Boolean(await ctx.assertStillOwner());
  } catch (_err) {
    return false;
  }
}

function buildOrderHttpResponse(rawOrderId, execOutcome, { sideEffectAmbiguous = false } = {}) {
  const { summary, overallStatus, areasState, nextRetryAt } = execOutcome;
  const isRetryableFailure = overallStatus === 'failed'
    || overallStatus === 'partial_error'
    || overallStatus === 'exhausted';
  return {
    statusCode: isRetryableFailure ? 500 : 200,
    bodyObj: {
      ok: !isRetryableFailure,
      status: overallStatus,
      orderId: rawOrderId,
      enrolledCount: summary.count,
      invitedCount: summary.invitedCount,
      errorCount: summary.errorCount,
      manualCount: summary.manualCount,
      nextRetryAt,
      ...(sideEffectAmbiguous ? { sideEffectAmbiguous: true } : {}),
      enrolled: summary.enrolled,
      invited: summary.invited,
      errors: summary.errors,
      manual: summary.manual,
      results: areasState
    }
  };
}

async function persistAndMirrorOutcome(ctx, {
  claimKey, rawOrderId, email, productId, irIds, job, outcome,
  ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
  sideEffectsAttempts = 0, sideEffectsNextRetryAt = null
}) {
  const saveRes = await ctx.saveOutcome(ctx.sql, {
    orderId: claimKey,
    leaseToken: job.leaseToken,
    areasState: outcome.areasState,
    overallStatus: outcome.overallStatus,
    attemptCount: outcome.attemptCount,
    pollCount: outcome.pollCount,
    nextRetryAt: outcome.nextRetryAt,
    lastError: outcome.lastError,
    ga4Sent: Boolean(ga4Sent),
    ga4Skipped: Boolean(ga4Skipped),
    legacyLicenseSent: Boolean(legacyLicenseSent),
    legacyLicenseSkipped: Boolean(legacyLicenseSkipped),
    sideEffectsAttempts: Number(sideEffectsAttempts || 0),
    sideEffectsNextRetryAt
  });
  if (!saveRes?.saved) {
    return saveRes;
  }
  await ctx.mirrorLegacy(ctx.sql, {
    rawOrderId,
    customerEmail: email,
    caktoProductId: productId,
    itemIds: irIds,
    outcome,
    ga4Sent: Boolean(ga4Sent)
  }).catch((err) => {
    console.error('[cakto-webhook] mirrorLegacy failed:', claimKey, safeDbErrorTag(err));
  });
  return saveRes;
}

async function getTokenBounded(ctx) {
  if (ctx.cachedToken) return ctx.cachedToken;
  if (ctx.abortUnauthorized) {
    const err = new Error('Cakto BRL OAuth unauthorized');
    err.status = 401;
    throw err;
  }
  const remaining = ctx.deadlineAt - Date.now() - 250;
  if (remaining < 250) {
    const err = new Error('Deadline exceeded before token');
    err.isTimeout = true;
    throw err;
  }
  ctx.cachedToken = await ctx.getToken(Math.min(ctx.httpTimeoutMs, remaining));
  return ctx.cachedToken;
}

async function fetchOrderBounded(ctx, orderId) {
  const remaining = ctx.deadlineAt - Date.now() - 250;
  if (remaining < MIN_FETCH_ORDER_BUDGET_MS) {
    const err = new Error('Deadline exceeded before fetchOrder');
    err.isTimeout = true;
    throw err;
  }
  let token = await getTokenBounded(ctx);
  try {
    return await ctx.fetchOrder(token, orderId, Math.min(ctx.httpTimeoutMs, remaining));
  } catch (err) {
    if (Number(err?.status) === 401) {
      ctx.cachedToken = null;
      ctx.clearTokenCache();
      if (!ctx.tokenRefreshed && (ctx.deadlineAt - Date.now()) >= MIN_FETCH_ORDER_BUDGET_MS + 250) {
        ctx.tokenRefreshed = true;
        try {
          token = await getTokenBounded(ctx);
          const retryBudget = Math.min(ctx.httpTimeoutMs, ctx.deadlineAt - Date.now() - 250);
          return await ctx.fetchOrder(token, orderId, retryBudget);
        } catch (retryErr) {
          if (Number(retryErr?.status) === 401) {
            ctx.cachedToken = null;
            ctx.clearTokenCache();
            ctx.abortUnauthorized = true;
          }
          throw retryErr;
        }
      }
      ctx.abortUnauthorized = true;
    }
    throw err;
  }
}

async function processLegacyNonV3Order(ctx, { order, entry, rawOrderId, productId, irIds }) {
  if (!(await checkStillOwner(ctx))) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }
  const email = String(order?.customer?.email || entry?.customer?.email || '').trim().toLowerCase();
  const fallbackEmail = email || 'cliente@tbbassir.com.br';
  try {
    const claimed = await ctx.claimOrder(ctx.sql, {
      orderId: rawOrderId,
      customerEmail: fallbackEmail,
      caktoProductId: productId || null,
      itemIds: irIds
    });
    if (!claimed) {
      return { statusCode: 200, bodyObj: { ok: true, duplicate: true, orderId: rawOrderId } };
    }
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] legacy claim failed:', rawOrderId, errorCode);
    if (err?.noSideEffect === true) {
      return {
        statusCode: 503,
        bodyObj: { ok: false, error: 'Legacy order claim rejected', errorCode, failureKind: Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable', noSideEffect: true, orderId: rawOrderId, errorCount: 1 }
      };
    }
    return {
      statusCode: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      bodyObj: { ok: false, error: 'Legacy order claim failed', errorCode, orderId: rawOrderId, errorCount: 1 }
    };
  }

  const effects = await runBrlOrderSideEffects({
    sql: ctx.sql,
    rawOrderId,
    email,
    resolvedItems: buildResolvedBrlItems(irIds, order),
    order,
    eventName: ctx.eventName,
    upsertBuyer: ctx.upsertBuyer,
    hasCustomUpsert: ctx.hasCustomUpsert,
    saveLegacyLicense: ctx.saveLegacyLicense,
    sendGa4: ctx.sendGa4,
    assertStillOwner: ctx.assertStillOwner,
    deadlineAt: ctx.deadlineAt,
    httpTimeoutMs: ctx.httpTimeoutMs
  });

  if (effects.fencedOut === true || !(await checkStillOwner(ctx))) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }

  const ambiguousField = effects.ambiguous ? { sideEffectAmbiguous: true } : {};
  try {
    await ctx.markOrderResult(ctx.sql, rawOrderId, {
      enrollmentStatus: { status: 'legacy_only', enrolledAreas: [], errors: [] },
      ga4Sent: effects.ga4Sent
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-alert]', JSON.stringify({
      code: 'legacy_mark_result_failed',
      orderId: rawOrderId,
      errorCode
    }));
    return {
      statusCode: 202,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      bodyObj: { ok: true, status: 'legacy_only', legacyMarkFailed: true, ...ambiguousField, orderId: rawOrderId }
    };
  }
  return { statusCode: 200, bodyObj: { ok: true, status: 'legacy_only', ...ambiguousField, orderId: rawOrderId } };
}

/**
 * Phase 1: validates and durably persists every valid order entry before heavy enrollment calls.
 * Never returns early on a single entry failure so subsequent orders in the batch are preserved.
 */
async function ingestWebhookOrderEntry(entry, ctx, seenIds) {
  const entryId = String(entry?.id || '').trim();
  if (!entryId) {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'missing_order_id' } } };
  }
  if (ORDER_ID_PREFIX_RE.test(entryId)) {
    return { done: true, outcome: { statusCode: 400, bodyObj: { ok: false, error: 'invalid_order_id_prefix', orderId: entryId } } };
  }
  if (seenIds.has(entryId)) {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, duplicateInBatch: true, orderId: entryId } } };
  }
  seenIds.add(entryId);

  const entryStatus = entry?.status !== undefined && entry?.status !== null
    ? String(entry.status).trim().toLowerCase()
    : '';
  const entryEmail = String(entry?.customer?.email || '').trim().toLowerCase();

  let order = null;
  let orderVerifiedPaid = false;

  if (ctx.isTrackedLifecycleEvent && ctx.eventName !== 'subscription_renewed') {
    try {
      order = await fetchOrderBounded(ctx, entryId);
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] lifecycle fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, failureKind: 'cakto_error', orderId: entryId, errorCount: 1 } } };
    }
    await persistBrlBuyerDirectoryEntry({
      sql: ctx.sql,
      upsertBuyer: ctx.upsertBuyer,
      hasCustomUpsert: ctx.hasCustomUpsert,
      order,
      eventName: ctx.eventName
    });
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, event: ctx.eventName, orderId: String(order?.id || entryId) } } };
  }

  if (entryStatus && entryStatus !== 'paid') {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'order_not_paid', orderId: entryId } } };
  }

  if (!entryStatus || !entryEmail) {
    try {
      order = await fetchOrderBounded(ctx, entryId);
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] minimal fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, failureKind: 'cakto_error', orderId: entryId, errorCount: 1 } } };
    }
    await persistBrlBuyerDirectoryEntry({
      sql: ctx.sql,
      upsertBuyer: ctx.upsertBuyer,
      hasCustomUpsert: ctx.hasCustomUpsert,
      order,
      eventName: ctx.eventName
    });
    if (String(order?.status || '').trim().toLowerCase() !== 'paid') {
      return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'order_not_paid', orderId: String(order?.id || entryId) } } };
    }
    orderVerifiedPaid = true;
  }

  const rawOrderId = String(order?.id || entryId).trim();
  if (ORDER_ID_PREFIX_RE.test(rawOrderId)) {
    return { done: true, outcome: { statusCode: 400, bodyObj: { ok: false, error: 'invalid_order_id_prefix', orderId: rawOrderId } } };
  }
  const email = String(order?.customer?.email || entryEmail || '').trim().toLowerCase();
  if (!email) {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'missing_order_or_email', orderId: rawOrderId } } };
  }

  let { productId, irIds, lookupError, lookupErrorCode, lookupNoSideEffect, lookupStatus } = await resolveIrIdsForOrder({
    sql: ctx.sql,
    order: order || entry,
    entry,
    findOrderItems: ctx.findOrderItems,
    findOrderItemsByOffer: ctx.findOrderItemsByOffer
  });
  let areas = resolveAreas(irIds, ctx.memberMapOverride);

  // Never close a shared-parent Kit order as legacy_only before checking authoritative GET /orders/{id}/.
  if (areas.length === 0 && !order && !lookupError) {
    try {
      order = await fetchOrderBounded(ctx, entryId);
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] offer resolve fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, failureKind: 'cakto_error', orderId: entryId, errorCount: 1 } } };
    }
    await persistBrlBuyerDirectoryEntry({
      sql: ctx.sql,
      upsertBuyer: ctx.upsertBuyer,
      hasCustomUpsert: ctx.hasCustomUpsert,
      order,
      eventName: ctx.eventName
    });
    if (String(order?.status || '').trim().toLowerCase() !== 'paid') {
      return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'order_not_paid', orderId: String(order?.id || entryId) } } };
    }
    orderVerifiedPaid = true;
    const resolvedAfterFetch = await resolveIrIdsForOrder({
      sql: ctx.sql,
      order,
      entry,
      findOrderItems: ctx.findOrderItems,
      findOrderItemsByOffer: ctx.findOrderItemsByOffer
    });
    productId = resolvedAfterFetch.productId;
    irIds = resolvedAfterFetch.irIds;
    lookupError = resolvedAfterFetch.lookupError;
    lookupErrorCode = resolvedAfterFetch.lookupErrorCode;
    lookupNoSideEffect = resolvedAfterFetch.lookupNoSideEffect;
    lookupStatus = resolvedAfterFetch.lookupStatus;
    areas = resolveAreas(irIds, ctx.memberMapOverride);
  }

  if (areas.length === 0) {
    if (lookupError) {
      if (lookupNoSideEffect) {
        return {
          done: true,
          outcome: {
            statusCode: 503,
            bodyObj: {
              ok: false,
              error: 'Offer lookup rejected',
              errorCode: lookupErrorCode,
              failureKind: lookupStatus === 409 ? 'ownership_blocked' : 'backend_db_unavailable',
              noSideEffect: true,
              orderId: rawOrderId,
              errorCount: 1
            }
          }
        };
      }
      return {
        done: true,
        outcome: { statusCode: 500, bodyObj: { ok: false, error: 'Offer lookup failed', errorCode: lookupErrorCode, orderId: rawOrderId, errorCount: 1 } }
      };
    }
    const legacyOrder = order || entry;
    const outcome = await processLegacyNonV3Order(ctx, { order: legacyOrder, entry, rawOrderId, productId, irIds });
    return { done: true, outcome };
  }

  const claimKey = `brl:${rawOrderId}`;
  let claim;
  try {
    claim = await ctx.claimJob(ctx.sql, {
      orderId: claimKey,
      rawOrderId,
      customerEmail: email,
      caktoProductId: productId || null,
      itemIds: irIds,
      areas,
      orderVerifiedPaid,
      leaseSeconds: ctx.leaseSeconds,
      nowIso: new Date(ctx.nowMs).toISOString()
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] claim failed:', errorCode);
    if (err?.noSideEffect === true) {
      return {
        done: true,
        outcome: {
          statusCode: 503,
          bodyObj: { ok: false, error: 'Order claim rejected', errorCode, failureKind: Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable', noSideEffect: true, orderId: rawOrderId, errorCount: 1 }
        }
      };
    }
    return {
      done: true,
      outcome: {
        statusCode: 500,
        ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
        bodyObj: { ok: false, error: 'Order claim failed', errorCode, orderId: rawOrderId, errorCount: 1 }
      }
    };
  }

  if (claim.action === 'duplicate') {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, duplicate: true, orderId: rawOrderId } } };
  }
  if (claim.action === 'terminal') {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, terminal: true, status: claim.status, orderId: rawOrderId } } };
  }
  if (claim.action === 'in_progress') {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, inProgress: true, orderId: rawOrderId } } };
  }

  return {
    done: false,
    item: {
      rawOrderId,
      claimKey,
      email,
      productId,
      irIds,
      authoritativeOrder: order,
      job: claim.job
    }
  };
}

async function deferClaimedWebhookJob(ctx, item, reason = 'deferred_webhook_deadline') {
  const { rawOrderId, claimKey, email, productId, irIds, job } = item;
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
    summary: summarizeBrlAreasState(areasState)
  };

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, {
      claimKey,
      rawOrderId,
      email,
      productId,
      irIds,
      job,
      outcome,
      ga4Sent: Boolean(job.ga4Sent),
      ga4Skipped: Boolean(job.ga4Skipped),
      legacyLicenseSent: Boolean(job.legacyLicenseSent),
      legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
      sideEffectsAttempts: Number(job.sideEffectsAttempts || 0)
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] defer failed:', claimKey, errorCode);
    return {
      statusCode: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      bodyObj: { ok: false, error: 'Order defer failed', errorCode, persisted: true, status: resumableStatus, orderId: rawOrderId, errorCount: 1 }
    };
  }
  if (!saveRes?.saved) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }
  return {
    statusCode: 202,
    bodyObj: { ok: true, queued: true, status: resumableStatus, orderId: rawOrderId, nextRetryAt }
  };
}

async function executeClaimedWebhookJob(ctx, item) {
  let { rawOrderId, claimKey, email, productId, irIds, job } = item;
  if ((ctx.deadlineAt - Date.now()) < MIN_PROCESS_BUDGET_MS) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  let token;
  try {
    token = await getTokenBounded(ctx);
  } catch (err) {
    const code = sanitizeErrorCode(err);
    const tokenOutcome = buildBrlTokenFailureOutcome(job, code, ctx.nowMs, err?.retryAfterSeconds);
    const saveRes = await persistAndMirrorOutcome(ctx, {
      claimKey, rawOrderId, email, productId, irIds, job, outcome: tokenOutcome,
      ga4Sent: Boolean(job.ga4Sent), ga4Skipped: Boolean(job.ga4Skipped),
      legacyLicenseSent: Boolean(job.legacyLicenseSent), legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
      sideEffectsAttempts: Number(job.sideEffectsAttempts || 0)
    }).catch((saveErr) => {
      const saveTag = safeDbErrorTag(saveErr);
      console.error('[cakto-webhook] save token fail:', claimKey, saveTag);
      return { saved: false, fencedOut: false, uncertain: saveErr?.uncertain === true, uncertainReason: saveTag };
    });
    if (saveRes?.uncertain) {
      return {
        statusCode: 503,
        uncertain: true,
        uncertainReason: saveRes.uncertainReason,
        bodyObj: { ok: false, error: 'Enrollment persistence uncertain', orderId: rawOrderId, errorCount: 1 }
      };
    }
    if (saveRes?.fencedOut) {
      return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
    }
    return {
      statusCode: 500,
      bodyObj: { ok: false, error: 'Enrollment failed', failureKind: 'cakto_error', status: tokenOutcome.overallStatus, orderId: rawOrderId, nextRetryAt: tokenOutcome.nextRetryAt, errorCount: 1 }
    };
  }

  let order = item.authoritativeOrder;
  const needsSideEffects = (!job.ga4Sent && !job.ga4Skipped) || (!job.legacyLicenseSent && !job.legacyLicenseSkipped);
  const needsOrderFetch = !order && (!job.orderVerifiedPaid || needsSideEffects);
  if (needsOrderFetch) {
    try {
      order = await fetchOrderBounded(ctx, rawOrderId);
    } catch (err) {
      if (!job.orderVerifiedPaid) {
        const code = sanitizeErrorCode(err);
        const failOutcome = buildBrlTokenFailureOutcome(job, `order_${code}`, ctx.nowMs, err?.retryAfterSeconds);
        const saveRes = await persistAndMirrorOutcome(ctx, {
          claimKey, rawOrderId, email, productId, irIds, job, outcome: failOutcome,
          ga4Sent: Boolean(job.ga4Sent), ga4Skipped: Boolean(job.ga4Skipped),
          legacyLicenseSent: Boolean(job.legacyLicenseSent), legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
          sideEffectsAttempts: Number(job.sideEffectsAttempts || 0)
        }).catch((saveErr) => {
          const saveTag = safeDbErrorTag(saveErr);
          console.error('[cakto-webhook] save fetch fail:', claimKey, saveTag);
          return { saved: false, fencedOut: false, uncertain: saveErr?.uncertain === true, uncertainReason: saveTag };
        });
        if (saveRes?.uncertain) {
          return {
            statusCode: 503,
            uncertain: true,
            uncertainReason: saveRes.uncertainReason,
            bodyObj: { ok: false, error: 'Enrollment persistence uncertain', orderId: rawOrderId, errorCount: 1 }
          };
        }
        if (saveRes?.fencedOut) {
          return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
        }
        return {
          statusCode: 500,
          bodyObj: { ok: false, error: 'cakto_order_error', errorCode: code, failureKind: 'cakto_error', status: failOutcome.overallStatus, orderId: rawOrderId, errorCount: 1 }
        };
      }
      console.error('[cakto-webhook] side-effect fetchOrder failed:', rawOrderId, sanitizeErrorCode(err));
    }

    if (order) {
      const orderStatus = String(order?.status || '').trim().toLowerCase();
      if (orderStatus !== 'paid') {
        const keepEnrolled = isAllAreasEnrolled(job);
        const notPaidOutcome = {
          areasState: job.areasState || [],
          overallStatus: keepEnrolled ? 'enrolled_v3' : 'order_not_paid',
          attemptCount: Number(job.attemptCount || 0),
          pollCount: Number(job.pollCount || 0),
          nextRetryAt: null,
          lastError: `order_status_${orderStatus || 'unknown'}`,
          summary: summarizeBrlAreasState(job.areasState || [])
        };
        const saveRes = await persistAndMirrorOutcome(ctx, {
          claimKey, rawOrderId, email, productId, irIds, job, outcome: notPaidOutcome,
          ga4Sent: Boolean(job.ga4Sent), ga4Skipped: Boolean(job.ga4Skipped),
          legacyLicenseSent: Boolean(job.legacyLicenseSent), legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
          sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
          sideEffectsNextRetryAt: null
        });
        if (!saveRes?.saved) {
          return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
        }
        await persistBrlBuyerDirectoryEntry({
          sql: ctx.sql, upsertBuyer: ctx.upsertBuyer, hasCustomUpsert: ctx.hasCustomUpsert, order,
          eventName: deriveLifecycleEventFromOrderStatus(orderStatus) || ctx.eventName
        });
        return { statusCode: 200, bodyObj: { ok: true, status: notPaidOutcome.overallStatus, orderId: rawOrderId } };
      } else {
        if (!job.orderVerifiedPaid) {
          const markRes = await ctx.markVerifiedPaid(ctx.sql, { orderId: claimKey, leaseToken: job.leaseToken });
          if (!markRes?.saved) {
            return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
          }
          job.orderVerifiedPaid = true;
        }

        const authEmail = String(order?.customer?.email || '').trim().toLowerCase();
        if (authEmail && authEmail !== job.customerEmail) {
          const updRes = await ctx.updateCustomerEmail(ctx.sql, {
            orderId: claimKey,
            leaseToken: job.leaseToken,
            customerEmail: authEmail
          });
          if (!updRes?.saved) {
            return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
          }
          job.customerEmail = authEmail;
          email = authEmail;
        }
      }
    }
  }

  // Never call executeBrlDeliveryJob with a token already rejected as 401 after refresh.
  if (ctx.abortUnauthorized) {
    const unauthOutcome = buildBrlTokenFailureOutcome(job, 'cakto_http_401', ctx.nowMs);
    const saveRes = await persistAndMirrorOutcome(ctx, {
      claimKey, rawOrderId, email, productId, irIds, job, outcome: unauthOutcome,
      ga4Sent: Boolean(job.ga4Sent), ga4Skipped: Boolean(job.ga4Skipped),
      legacyLicenseSent: Boolean(job.legacyLicenseSent), legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
      sideEffectsAttempts: Number(job.sideEffectsAttempts || 0)
    }).catch((saveErr) => ({ saved: false, fencedOut: false, uncertain: saveErr?.uncertain === true, uncertainReason: safeDbErrorTag(saveErr) }));
    if (saveRes?.uncertain) {
      return {
        statusCode: 503,
        uncertain: true,
        uncertainReason: saveRes.uncertainReason,
        bodyObj: { ok: false, error: 'Enrollment persistence uncertain', orderId: rawOrderId, errorCount: 1 }
      };
    }
    if (saveRes?.fencedOut) {
      return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
    }
    return {
      statusCode: 500,
      bodyObj: { ok: false, error: 'Enrollment failed', errorCode: 'cakto_http_401', failureKind: 'cakto_error', status: unauthOutcome.overallStatus, orderId: rawOrderId, errorCount: 1 }
    };
  }

  let execOutcome;
  try {
    execOutcome = await executeBrlDeliveryJob({
      job,
      token: ctx.cachedToken || token,
      deadlineAt: ctx.deadlineAt,
      httpTimeoutMs: ctx.httpTimeoutMs,
      nowMs: ctx.nowMs,
      forcePreflight: Boolean(ctx.forcePreflight || job.prevStatus === 'processing'),
      assertStillOwner: ctx.assertStillOwner,
      checkpointAreas: (areasState) => ctx.checkpointAreas(ctx.sql, {
        orderId: claimKey,
        leaseToken: job.leaseToken,
        areasState
      }),
      importEmail: ctx.importEmail,
      checkEnrollment: ctx.checkEnrollment,
      checkInvitation: ctx.checkInvitation,
      onUnauthorized: () => {
        ctx.cachedToken = null;
        ctx.clearTokenCache();
      }
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] execute failed:', rawOrderId, errorCode);
    return {
      statusCode: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      bodyObj: { ok: false, error: 'Enrollment failed', orderId: rawOrderId, errorCount: 1 }
    };
  }

  if (execOutcome.fencedOut) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }

  let ga4Sent = Boolean(job.ga4Sent);
  let ga4Skipped = Boolean(job.ga4Skipped);
  let legacyLicenseSent = Boolean(job.legacyLicenseSent);
  let legacyLicenseSkipped = Boolean(job.legacyLicenseSkipped);
  let effectsAmbiguous = false;
  const orderIsPaid = !order || String(order?.status || '').trim().toLowerCase() === 'paid';
  if (order && orderIsPaid) {
    const effects = await runBrlOrderSideEffects({
      sql: ctx.sql,
      rawOrderId,
      claimKey,
      email,
      resolvedItems: buildResolvedBrlItems(irIds, order),
      order,
      eventName: ctx.eventName,
      leaseToken: job.leaseToken,
      ga4Sent,
      ga4Skipped,
      legacyLicenseSent,
      legacyLicenseSkipped,
      upsertBuyer: ctx.upsertBuyer,
      hasCustomUpsert: ctx.hasCustomUpsert,
      saveLegacyLicense: ctx.saveLegacyLicense,
      sendGa4: ctx.sendGa4,
      markSideEffects: ctx.markSideEffects,
      getSideEffectState: ctx.getSideEffectState,
      assertStillOwner: ctx.assertStillOwner,
      deadlineAt: ctx.deadlineAt,
      httpTimeoutMs: ctx.httpTimeoutMs
    });
    if (effects.fencedOut) {
      return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
    }
    ga4Sent = effects.ga4Sent;
    ga4Skipped = effects.ga4Skipped;
    legacyLicenseSent = effects.legacyLicenseSent;
    legacyLicenseSkipped = effects.legacyLicenseSkipped;
    effectsAmbiguous = Boolean(effects.ambiguous);
  }

  const sideRetryPlan = execOutcome.overallStatus === 'enrolled_v3'
    ? computeSideEffectsRetryPlan({
        orderId: claimKey,
        orderIsPaid,
        ga4Sent,
        ga4Skipped,
        legacyLicenseSent,
        legacyLicenseSkipped,
        ambiguous: effectsAmbiguous,
        prevAttempts: job.sideEffectsAttempts,
        maxAttempts: job.maxAttempts,
        nowMs: ctx.nowMs
      })
    : { sideEffectsAttempts: Number(job.sideEffectsAttempts || 0), sideEffectsNextRetryAt: null };

  const outcomeToSave = effectsAmbiguous
    ? { ...execOutcome, lastError: 'side_effect_ambiguous_no_replay' }
    : execOutcome;

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, {
      claimKey, rawOrderId, email, productId, irIds, job, outcome: outcomeToSave,
      ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
      sideEffectsAttempts: sideRetryPlan.sideEffectsAttempts,
      sideEffectsNextRetryAt: sideRetryPlan.sideEffectsNextRetryAt
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] saveOutcome failed:', claimKey, errorCode);
    return {
      statusCode: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      bodyObj: { ok: false, error: 'Enrollment persistence failed', orderId: rawOrderId, errorCount: 1 }
    };
  }

  if (!saveRes?.saved) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }

  return buildOrderHttpResponse(rawOrderId, execOutcome, { sideEffectAmbiguous: effectsAmbiguous });
}

/**
 * Processa eventos do webhook BRL da Cakto com validação HMAC v1, ingestão durável em 2 fases,
 * estado por área, preflight GET anti-duplicidade, lease/fencing e reconciliação assíncrona.
 */
export async function processCaktoWebhookEvent(event = {}, deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const requestDeadlineMs = Number.isFinite(deps.requestDeadlineMs)
    ? deps.requestDeadlineMs
    : DEFAULT_REQUEST_DEADLINE_MS;
  const deadlineAt = Date.now() + requestDeadlineMs;

  if (event?.httpMethod && String(event.httpMethod).toUpperCase() !== 'POST') {
    return { statusCode: 200, body: 'ok' };
  }

  const rawBody = decodeEventBody(event);
  let payload;
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    return { statusCode: 400, body: 'invalid_json' };
  }

  const secret = deps.secret ?? getEnv('CAKTO_WEBHOOK_SECRET');
  const originValid = verifyCaktoWebhookOrigin({
    rawBody,
    headers: event?.headers || {},
    payload,
    secret,
    nowSeconds: deps.nowSeconds
  });
  if (!originValid) {
    return { statusCode: 401, body: 'unauthorized' };
  }

  const eventName = String(payload?.event || '').trim();
  const isTrackedLifecycleEvent = STATUS_TRACKED_EVENTS.has(eventName);
  if (eventName && eventName !== 'purchase_approved' && !isTrackedLifecycleEvent) {
    return { statusCode: 200, body: 'ignored_event' };
  }

  const entries = Array.isArray(payload?.data)
    ? payload.data
    : (payload?.data && typeof payload.data === 'object' ? [payload.data] : []);
  if (entries.length === 0) {
    return { statusCode: 200, body: 'ignored' };
  }

  const ownershipResult = await runWithOwnershipGate({
    deps,
    market: 'brl',
    opId: deps.opId || `brl-wh-${crypto.randomUUID()}`,
    fn: async (ownerCtx = {}) => {
      const epoch = Number.isSafeInteger(ownerCtx?.epoch)
        ? ownerCtx.epoch
        : (Number.isSafeInteger(deps.epoch) ? deps.epoch : null);
      const activeBackend = ownerCtx?.backend ?? deps.backend;
      const assertStillOwner = typeof ownerCtx?.assertStillOwner === 'function'
        ? ownerCtx.assertStillOwner
        : (deps.assertStillOwner || null);
      const forcePreflight = Boolean(deps.forcePreflight || (epoch != null && epoch > 1));

      // Wake after origin verification and before any DB mutation.
      if (deps.markWake) {
        if (epoch !== null || activeBackend !== undefined) {
          await deps.markWake({ epoch, backend: activeBackend });
        } else {
          await deps.markWake();
        }
      }
      const hasInjectedSqlMocks = Boolean(
        deps.getSql || deps.ensureSchema || deps.findOrderItems || deps.findOrderItemsByOffer
        || deps.claimOrder || deps.markOrderResult || deps.claimJob || deps.checkpointAreas
        || deps.markVerifiedPaid || deps.updateCustomerEmail || deps.getSideEffectState
        || deps.markSideEffects || deps.saveOutcome || deps.mirrorLegacy || deps.upsertBuyer
      );
      const resolvedMode = ownerCtx?.mode ?? (deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy'));

      let adapter = null;
      let sql;
      try {
        adapter = resolveDeliveryAdapter({
          deps,
          mode: resolvedMode,
          backend: activeBackend,
          epoch,
          hasInjectedSqlMocks,
          getSql: getSqlClient
        });
        if (adapter) {
          sql = adapter;
          await adapter.ensureSchema({ market: 'brl' });
        } else {
          const getSql = deps.getSql || getSqlClient;
          sql = getSql();
          if (!sql) {
            throw new Error('Postgres client unavailable');
          }
          const ensureSchema = deps.ensureSchema || (async (s) => {
            await ensureCartSchema(s);
            await ensureBrlDeliverySchema(s);
          });
          await ensureSchema(sql);
        }
      } catch (err) {
        const rpcMissing = isRpcNotConfiguredError(err);
        const errorCode = rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err);
        console.error('[cakto-webhook] database init failed:', errorCode);
        return {
          statusCode: rpcMissing || err?.noSideEffect === true ? 503 : 500,
          body: JSON.stringify({
            ok: false,
            error: rpcMissing ? 'Oracle RPC not configured' : 'Database unavailable',
            errorCode,
            failureKind: rpcMissing ? 'rpc_not_configured' : 'backend_db_unavailable',
            ...(rpcMissing || err?.noSideEffect === true ? { noSideEffect: true } : {})
          })
        };
      }

      const ctx = {
        sql,
        nowMs,
        deadlineAt,
        eventName,
        isTrackedLifecycleEvent,
        epoch,
        backend: activeBackend,
        assertStillOwner,
        forcePreflight,
        cachedToken: null,
        tokenRefreshed: false,
        abortUnauthorized: false,
        leaseSeconds: Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_BRL_WEBHOOK_LEASE_SECONDS,
        httpTimeoutMs: Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS,
        getToken: deps.getAccessToken || ((t) => getBrlCaktoAccessToken(fetch, { timeoutMs: t })),
        clearTokenCache: deps.clearTokenCache || (() => clearBrlCaktoTokenCache()),
        fetchOrder: deps.fetchOrder || ((tok, id, t) => fetchBrlCaktoOrder(tok, id, fetch, { timeoutMs: t })),
        findOrderItems: deps.findOrderItems || (adapter ? ((_s, id) => adapter.brl.resolveProduct(id)) : findOrderItemsByProductId),
        findOrderItemsByOffer: deps.findOrderItemsByOffer || (adapter ? ((_s, id) => adapter.brl.resolveOffer(id)) : findOrderItemsByOfferId),
        claimOrder: deps.claimOrder || (adapter ? ((_s, args) => adapter.brl.legacyClaim(args)) : claimWebhookOrder),
        markOrderResult: deps.markOrderResult || (adapter ? ((_s, orderId, res) => adapter.brl.legacyMarkResult({ orderId, enrollmentStatus: res?.enrollmentStatus, ga4Sent: res?.ga4Sent })) : markWebhookOrderResult),
        claimJob: deps.claimJob || (adapter ? ((_s, args) => adapter.brl.claim(args)) : claimBrlJobForWebhook),
        checkpointAreas: deps.checkpointAreas || (adapter ? ((_s, args) => adapter.brl.checkpoint(args)) : checkpointBrlAreasState),
        markVerifiedPaid: deps.markVerifiedPaid || (adapter ? ((_s, args) => adapter.brl.markPaid(args)) : markBrlOrderVerifiedPaid),
        updateCustomerEmail: deps.updateCustomerEmail || (deps.claimJob
          ? (async () => ({ saved: true }))
          : (adapter ? ((_s, rec) => adapter.brl.updateEmail(rec)) : updateBrlJobCustomerEmail)),
        getSideEffectState: deps.getSideEffectState || (deps.claimJob
          ? null
          : (adapter ? ((_s, rec) => adapter.brl.getSideEffects(rec)) : getBrlJobSideEffectState)),
        markSideEffects: deps.markSideEffects || (adapter ? ((_s, args) => adapter.brl.markSideEffects(args)) : markBrlSideEffects),
        saveOutcome: deps.saveOutcome || (adapter ? ((_s, args) => adapter.brl.saveOutcome(args)) : saveBrlJobOutcome),
        mirrorLegacy: deps.mirrorLegacy || (adapter ? ((_s, args) => adapter.brl.mirrorLegacy(args)) : mirrorLegacyBrlOrderSummary),
        upsertBuyer: deps.upsertBuyer || (adapter ? ((_s, args) => adapter.brl.buyerUpsert(args)) : upsertBuyerDirectoryRecord),
        hasCustomUpsert: Boolean(adapter) || typeof deps.upsertBuyer === 'function',
        importEmail: deps.importEmail || ((tok, areaId, email, t) => importBrlMemberEmail(tok, areaId, email, fetch, { timeoutMs: t })),
        checkEnrollment: deps.checkEnrollment || ((tok, areaId, email, t) => checkBrlMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t })),
        checkInvitation: deps.checkInvitation || ((tok, areaId, email, t, now) => checkBrlMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t, nowMs: now })),
        saveLegacyLicense: deps.saveLegacyLicense || null,
        sendGa4: deps.sendGa4 || sendGa4Purchase,
        memberMapOverride: deps.memberMapOverride || null
      };

      // Phase 1: durably ingest ALL valid entries before heavy enrollment calls.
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
          console.error('[cakto-webhook] batch ingest failed:', id, errorCode);
          outcomes[i] = {
            statusCode: 500,
            ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
            bodyObj: { ok: false, error: 'Order ingestion failed', errorCode, orderId: id || null, errorCount: 1 }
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
          console.error('[cakto-webhook] batch execute failed:', item.rawOrderId, errorCode);
          outcomes[index] = {
            statusCode: 500,
            ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
            bodyObj: { ok: false, error: 'Order processing failed', errorCode, orderId: item.rawOrderId, errorCount: 1 }
          };
        }
      }

      const uncertainOutcome = outcomes.find((o) => o?.uncertain === true);
      if (entries.length === 1) {
        return {
          statusCode: outcomes[0].statusCode,
          ...(uncertainOutcome ? { uncertain: true, uncertainReason: uncertainOutcome.uncertainReason } : {}),
          body: JSON.stringify(outcomes[0].bodyObj)
        };
      }

      const hasFailure = outcomes.some((o) => o.statusCode >= 500);
      const hasQueued = outcomes.some((o) => o.statusCode === 202);
      const enrolledCount = outcomes.reduce((acc, o) => acc + Number(o.bodyObj?.enrolledCount || 0), 0);
      const invitedCount = outcomes.reduce((acc, o) => acc + Number(o.bodyObj?.invitedCount || 0), 0);
      const queuedCount = outcomes.reduce((acc, o) => acc + (o.bodyObj?.queued ? 1 : 0), 0);
      const errorCount = outcomes.reduce((acc, o) => acc + Number(o.bodyObj?.errorCount || 0), 0);

      return {
        statusCode: hasFailure ? 500 : (hasQueued ? 202 : 200),
        ...(uncertainOutcome ? { uncertain: true, uncertainReason: uncertainOutcome.uncertainReason } : {}),
        body: JSON.stringify({
          ok: !hasFailure,
          batch: true,
          enrolledCount,
          invitedCount,
          queuedCount,
          errorCount,
          orders: outcomes.map((o) => o.bodyObj)
        })
      };
    }
  });

  if (!ownershipResult?.admitted) {
    return {
      statusCode: 503,
      body: JSON.stringify({
        ok: false,
        skipped: ownershipResult?.skipped || 'ownership_blocked',
        failureKind: 'ownership_blocked'
      })
    };
  }
  if (ownershipResult?.uncertain) {
    return {
      statusCode: 503,
      body: JSON.stringify({
        ok: false,
        skipped: 'ownership_uncertain',
        failureKind: 'ownership_blocked'
      })
    };
  }
  return ownershipResult.value;
}
