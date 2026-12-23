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
import { normalizePhoneVariants } from './buyer-verification.mjs';
import { sendGa4Purchase } from './ga4-purchase.mjs';

const MAX_CLOCK_SKEW_SECONDS = 300;
const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS = 3500;
const MIN_PROCESS_BUDGET_MS = 500;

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

function buildResolvedItems(irIds, order) {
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
  let activeSql = sql;

  if (activeSql && findOrderItemsByOffer) {
    for (const offerId of candidateOfferIds) {
      try {
        const offerItems = await findOrderItemsByOffer(activeSql, offerId);
        if (Array.isArray(offerItems) && offerItems.length > 0) {
          return { productId: primaryProductId, irIds: offerItems, lookupError: false, lookupErrorCode: null };
        }
      } catch (err) {
        lookupError = true;
        lookupErrorCode = safeDbErrorTag(err);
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
          return { productId, irIds: dbItems, lookupError: false, lookupErrorCode: null };
        }
      } catch (err) {
        lookupError = true;
        lookupErrorCode = safeDbErrorTag(err);
        console.error('[cakto-webhook] product lookup failed:', lookupErrorCode);
        activeSql = null;
      }
    }
    const staticItems = resolveStaticIrIdsForProduct(productId);
    if (staticItems.length > 0) {
      return { productId, irIds: staticItems, lookupError: false, lookupErrorCode: null };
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
      return { productId: primaryProductId, irIds: parsedItems, lookupError: false, lookupErrorCode: null };
    }
  }

  return { productId: primaryProductId, irIds: [], lookupError, lookupErrorCode };
}

async function persistBuyerDirectoryEntry({ sql, upsertBuyer, hasCustomUpsert, order, eventName }) {
  if (!sql || typeof upsertBuyer !== 'function' || !order?.id) return;
  if (!hasCustomUpsert && typeof sql !== 'function') return;
  try {
    const phoneDigits = String(order?.customer?.phone || '').replace(/\D/g, '');
    const phoneInfo = normalizePhoneVariants(phoneDigits);
    const derivedStatus = eventName === 'refund'
      ? 'refunded'
      : (eventName === 'chargeback'
        ? 'chargedback'
        : (eventName === 'subscription_canceled'
          ? 'canceled'
          : (order?.status || 'paid')));
    await upsertBuyer(sql, {
      orderId: String(order.id),
      customerEmail: order?.customer?.email || '',
      customerPhone: phoneDigits || null,
      phoneLast8: phoneInfo.last8 || null,
      customerName: order?.customer?.name || null,
      productName: order?.product?.name || order?.offer?.name || null,
      orderStatus: derivedStatus
    });
  } catch (err) {
    console.error('[cakto-webhook] buyer directory upsert failed:', safeDbErrorTag(err));
  }
}

async function runOrderSideEffects(ctx, { rawOrderId, email, irIds, order, job }) {
  const resolvedItems = buildResolvedItems(irIds, order);
  const fallbackEmail = email || 'cliente@tbbassir.com.br';
  let ga4Sent = Boolean(job?.ga4Sent);
  let legacyLicenseSent = Boolean(job?.legacyLicenseSent);

  await persistBuyerDirectoryEntry({
    sql: ctx.sql,
    upsertBuyer: ctx.upsertBuyer,
    hasCustomUpsert: ctx.hasCustomUpsert,
    order,
    eventName: ctx.eventName
  });

  if (ctx.saveLegacyLicense && !legacyLicenseSent) {
    const productLabel = resolvedItems.length > 0
      ? resolvedItems.map((item) => item.item_name).join(', ')
      : (order?.product?.name || order?.items?.map((i) => i.name).join(', ') || 'IR Combo');
    try {
      await ctx.saveLegacyLicense({
        email: fallbackEmail,
        product: productLabel,
        token: crypto.randomUUID(),
        used: false,
        expires_at: new Date(Date.now() + 1000 * 60 * 30).toISOString()
      });
      legacyLicenseSent = true;
    } catch (err) {
      console.error('[cakto-webhook] legacy license insert failed:', rawOrderId, safeDbErrorTag(err));
    }
  }

  if (!ga4Sent && ctx.sendGa4) {
    try {
      const ga4Payload = resolvedItems.length > 0
        ? { ...order, resolvedItems }
        : order;
      const ga4Res = await ctx.sendGa4(ga4Payload);
      ga4Sent = Boolean(ga4Res && (ga4Res.ok || (!ga4Res.skipped && ga4Res.status == null)));
      if (ga4Res && !ga4Res.skipped && !ga4Res.ok) {
        ga4Sent = false;
        console.error('[cakto-webhook] GA4 purchase failed:', rawOrderId, ga4Res.status);
      }
    } catch (err) {
      console.error('[cakto-webhook] GA4 purchase error:', rawOrderId, safeDbErrorTag(err));
    }
  }

  return { ga4Sent, legacyLicenseSent };
}

function buildOrderHttpResponse(rawOrderId, execOutcome) {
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
      enrolled: summary.enrolled,
      invited: summary.invited,
      errors: summary.errors,
      manual: summary.manual,
      results: areasState
    }
  };
}

async function persistAndMirrorOutcome(ctx, { claimKey, rawOrderId, email, productId, irIds, job, outcome, ga4Sent, legacyLicenseSent }) {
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
    legacyLicenseSent: Boolean(legacyLicenseSent)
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
  const remaining = ctx.deadlineAt - Date.now() - 250;
  if (remaining < 250) {
    const err = new Error('Deadline exceeded before token');
    err.isTimeout = true;
    throw err;
  }
  ctx.cachedToken = await ctx.getToken(Math.min(ctx.httpTimeoutMs, remaining));
  return ctx.cachedToken;
}

async function processLegacyNonV3Order(ctx, { order, entry, rawOrderId, productId, irIds }) {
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
    return { statusCode: 500, bodyObj: { ok: false, error: 'Legacy order claim failed', errorCode, orderId: rawOrderId, errorCount: 1 } };
  }

  const { ga4Sent } = await runOrderSideEffects(ctx, {
    rawOrderId,
    email,
    irIds,
    order,
    job: { ga4Sent: false, legacyLicenseSent: false }
  });

  try {
    await ctx.markOrderResult(ctx.sql, rawOrderId, {
      enrollmentStatus: { status: 'legacy_only', enrolledAreas: [], errors: [] },
      ga4Sent
    });
  } catch (err) {
    console.error('[cakto-webhook] legacy markOrderResult failed:', rawOrderId, safeDbErrorTag(err));
  }
  return { statusCode: 200, bodyObj: { ok: true, status: 'legacy_only', orderId: rawOrderId } };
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

  // Lifecycle events (refund/chargeback/canceled) never enroll; fetch authoritative order to update buyer directory.
  if (ctx.isTrackedLifecycleEvent && ctx.eventName !== 'subscription_renewed') {
    let token;
    try {
      token = await getTokenBounded(ctx);
      order = await ctx.fetchOrder(token, entryId, Math.min(ctx.httpTimeoutMs, Math.max(250, ctx.deadlineAt - Date.now() - 250)));
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] lifecycle fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, orderId: entryId, errorCount: 1 } } };
    }
    await persistBuyerDirectoryEntry({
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

  // Minimal payloads missing status or email require authoritative fetchOrder before claim.
  if (!entryStatus || !entryEmail) {
    let token;
    try {
      token = await getTokenBounded(ctx);
      const budget = Math.max(250, Math.min(ctx.httpTimeoutMs, ctx.deadlineAt - Date.now() - 250));
      order = await ctx.fetchOrder(token, entryId, budget);
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] minimal fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, orderId: entryId, errorCount: 1 } } };
    }
    await persistBuyerDirectoryEntry({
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
  const email = String(order?.customer?.email || entryEmail || '').trim().toLowerCase();
  if (!email) {
    return { done: true, outcome: { statusCode: 200, bodyObj: { ok: true, skipped: 'missing_order_or_email', orderId: rawOrderId } } };
  }

  let { productId, irIds, lookupError, lookupErrorCode } = await resolveIrIdsForOrder({
    sql: ctx.sql,
    order: order || entry,
    entry,
    findOrderItems: ctx.findOrderItems,
    findOrderItemsByOffer: ctx.findOrderItemsByOffer
  });
  let areas = resolveAreas(irIds, ctx.memberMapOverride);

  // Never close a shared-parent Kit order as legacy_only before checking authoritative GET /orders/{id}/.
  if (areas.length === 0 && !order && !lookupError) {
    let token;
    try {
      token = await getTokenBounded(ctx);
      const budget = Math.max(250, Math.min(ctx.httpTimeoutMs, ctx.deadlineAt - Date.now() - 250));
      order = await ctx.fetchOrder(token, entryId, budget);
    } catch (err) {
      const errorCode = sanitizeErrorCode(err);
      console.error('[cakto-webhook] offer resolve fetchOrder failed:', entryId, errorCode);
      return { done: true, outcome: { statusCode: 502, bodyObj: { ok: false, error: 'cakto_order_error', errorCode, orderId: entryId, errorCount: 1 } } };
    }
    await persistBuyerDirectoryEntry({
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
    areas = resolveAreas(irIds, ctx.memberMapOverride);
  }

  if (areas.length === 0) {
    if (lookupError) {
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
    return {
      done: true,
      outcome: { statusCode: 500, bodyObj: { ok: false, error: 'Order claim failed', errorCode, orderId: rawOrderId, errorCount: 1 } }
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
      ga4Sent: Boolean(job.ga4Sent)
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook] defer failed:', claimKey, errorCode);
    return {
      statusCode: 500,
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
  const { rawOrderId, claimKey, email, productId, irIds, job } = item;
  if ((ctx.deadlineAt - Date.now()) < MIN_PROCESS_BUDGET_MS) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  let token;
  try {
    token = await getTokenBounded(ctx);
  } catch (err) {
    const code = sanitizeErrorCode(err);
    const tokenOutcome = buildBrlTokenFailureOutcome(job, code, ctx.nowMs, err?.retryAfterSeconds);
    await persistAndMirrorOutcome(ctx, {
      claimKey, rawOrderId, email, productId, irIds, job, outcome: tokenOutcome, ga4Sent: Boolean(job.ga4Sent)
    }).catch((saveErr) => console.error('[cakto-webhook] save token fail:', claimKey, safeDbErrorTag(saveErr)));
    return {
      statusCode: 500,
      bodyObj: { ok: false, error: 'Enrollment failed', status: tokenOutcome.overallStatus, orderId: rawOrderId, nextRetryAt: tokenOutcome.nextRetryAt, errorCount: 1 }
    };
  }

  let order = item.authoritativeOrder;
  if (!order && !job.orderVerifiedPaid) {
    const budget = ctx.deadlineAt - Date.now() - 250;
    if (budget < 250) {
      return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
    }
    try {
      order = await ctx.fetchOrder(token, rawOrderId, Math.min(ctx.httpTimeoutMs, budget));
    } catch (err) {
      const code = sanitizeErrorCode(err);
      if (Number(err?.status) === 401) {
        ctx.cachedToken = null;
        clearBrlCaktoTokenCache();
      }
      const failOutcome = buildBrlTokenFailureOutcome(job, `order_${code}`, ctx.nowMs, err?.retryAfterSeconds);
      await persistAndMirrorOutcome(ctx, {
        claimKey, rawOrderId, email, productId, irIds, job, outcome: failOutcome, ga4Sent: Boolean(job.ga4Sent)
      }).catch((saveErr) => console.error('[cakto-webhook] save fetch fail:', claimKey, safeDbErrorTag(saveErr)));
      return {
        statusCode: 500,
        bodyObj: { ok: false, error: 'cakto_order_error', errorCode: code, status: failOutcome.overallStatus, orderId: rawOrderId, errorCount: 1 }
      };
    }

    const orderStatus = String(order?.status || '').trim().toLowerCase();
    if (orderStatus !== 'paid') {
      await persistBuyerDirectoryEntry({
        sql: ctx.sql, upsertBuyer: ctx.upsertBuyer, hasCustomUpsert: ctx.hasCustomUpsert, order, eventName: ctx.eventName
      });
      const notPaidOutcome = {
        areasState: job.areasState || [],
        overallStatus: 'order_not_paid',
        attemptCount: Number(job.attemptCount || 0),
        pollCount: Number(job.pollCount || 0),
        nextRetryAt: null,
        lastError: `order_status_${orderStatus || 'unknown'}`,
        summary: summarizeBrlAreasState(job.areasState || [])
      };
      const saveRes = await persistAndMirrorOutcome(ctx, {
        claimKey, rawOrderId, email, productId, irIds, job, outcome: notPaidOutcome, ga4Sent: Boolean(job.ga4Sent)
      });
      if (!saveRes?.saved) {
        return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
      }
      return { statusCode: 200, bodyObj: { ok: true, status: 'order_not_paid', orderId: rawOrderId } };
    }

    const markRes = await ctx.markVerifiedPaid(ctx.sql, { orderId: claimKey, leaseToken: job.leaseToken });
    if (!markRes?.saved) {
      return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
    }
    job.orderVerifiedPaid = true;
  }

  let execOutcome;
  try {
    execOutcome = await executeBrlDeliveryJob({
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
      onUnauthorized: () => {
        ctx.cachedToken = null;
        clearBrlCaktoTokenCache();
      }
    });
  } catch (err) {
    console.error('[cakto-webhook] execute failed:', rawOrderId, safeDbErrorTag(err));
    return { statusCode: 500, bodyObj: { ok: false, error: 'Enrollment failed', orderId: rawOrderId, errorCount: 1 } };
  }

  if (execOutcome.fencedOut) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }

  let ga4Sent = Boolean(job.ga4Sent);
  let legacyLicenseSent = Boolean(job.legacyLicenseSent);
  if (order) {
    const effects = await runOrderSideEffects(ctx, { rawOrderId, email, irIds, order, job });
    ga4Sent = effects.ga4Sent;
    legacyLicenseSent = effects.legacyLicenseSent;
    if ((ga4Sent && !job.ga4Sent) || (legacyLicenseSent && !job.legacyLicenseSent)) {
      await ctx.markSideEffects(ctx.sql, {
        orderId: claimKey,
        leaseToken: job.leaseToken,
        ga4Sent,
        legacyLicenseSent
      }).catch((err) => console.error('[cakto-webhook] markSideEffects failed:', claimKey, safeDbErrorTag(err)));
    }
  }

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, {
      claimKey, rawOrderId, email, productId, irIds, job, outcome: execOutcome, ga4Sent, legacyLicenseSent
    });
  } catch (err) {
    console.error('[cakto-webhook] saveOutcome failed:', claimKey, safeDbErrorTag(err));
    return { statusCode: 500, bodyObj: { ok: false, error: 'Enrollment persistence failed', orderId: rawOrderId, errorCount: 1 } };
  }

  if (!saveRes?.saved) {
    return { statusCode: 200, bodyObj: { ok: true, inProgress: true, fencedOut: true, orderId: rawOrderId } };
  }

  return buildOrderHttpResponse(rawOrderId, execOutcome);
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

  let sql;
  try {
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
  } catch (err) {
    console.error('[cakto-webhook] database init failed:', safeDbErrorTag(err));
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: 'Database unavailable', errorCode: safeDbErrorTag(err) }) };
  }

  const ctx = {
    sql,
    nowMs,
    deadlineAt,
    eventName,
    isTrackedLifecycleEvent,
    cachedToken: null,
    leaseSeconds: Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_BRL_WEBHOOK_LEASE_SECONDS,
    httpTimeoutMs: Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS,
    getToken: deps.getAccessToken || ((t) => getBrlCaktoAccessToken(fetch, { timeoutMs: t })),
    fetchOrder: deps.fetchOrder || ((tok, id, t) => fetchBrlCaktoOrder(tok, id, fetch, { timeoutMs: t })),
    findOrderItems: deps.findOrderItems || findOrderItemsByProductId,
    findOrderItemsByOffer: deps.findOrderItemsByOffer || findOrderItemsByOfferId,
    claimOrder: deps.claimOrder || claimWebhookOrder,
    markOrderResult: deps.markOrderResult || markWebhookOrderResult,
    claimJob: deps.claimJob || claimBrlJobForWebhook,
    checkpointAreas: deps.checkpointAreas || checkpointBrlAreasState,
    markVerifiedPaid: deps.markVerifiedPaid || markBrlOrderVerifiedPaid,
    markSideEffects: deps.markSideEffects || markBrlSideEffects,
    saveOutcome: deps.saveOutcome || saveBrlJobOutcome,
    mirrorLegacy: deps.mirrorLegacy || mirrorLegacyBrlOrderSummary,
    upsertBuyer: deps.upsertBuyer || upsertBuyerDirectoryRecord,
    hasCustomUpsert: typeof deps.upsertBuyer === 'function',
    importEmail: deps.importEmail || ((tok, areaId, email, t) => importBrlMemberEmail(tok, areaId, email, fetch, { timeoutMs: t })),
    checkEnrollment: deps.checkEnrollment || ((tok, areaId, email, t) => checkBrlMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t })),
    checkInvitation: deps.checkInvitation || ((tok, areaId, email, t) => checkBrlMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t })),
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
        bodyObj: { ok: false, error: 'Order processing failed', errorCode, orderId: item.rawOrderId, errorCount: 1 }
      };
    }
  }

  if (entries.length === 1) {
    return {
      statusCode: outcomes[0].statusCode,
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
