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
  releaseWebhookOrderClaim,
  upsertBuyerDirectoryRecord
} from './db.mjs';
import {
  getCaktoAccessToken,
  fetchCaktoOrder,
  enrollEmailInMemberArea
} from './cakto-client.mjs';
import { normalizePhoneVariants } from './buyer-verification.mjs';
import { sendGa4Purchase } from './ga4-purchase.mjs';

const MAX_CLOCK_SKEW_SECONDS = 300;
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

function resolveAreaIds(irIds, memberMapOverride) {
  if (!Array.isArray(irIds) || irIds.length === 0) return [];
  if (memberMapOverride && typeof memberMapOverride === 'object') {
    return [...new Set(irIds.map((id) => memberMapOverride[id]).filter(Boolean))];
  }
  return resolveMemberAreasForIrIds(irIds)
    .map((entry) => (typeof entry === 'string' ? entry : entry?.memberAreaId))
    .filter(Boolean);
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

  let activeSql = sql;
  if (activeSql && findOrderItemsByOffer) {
    for (const offerId of candidateOfferIds) {
      try {
        const offerItems = await findOrderItemsByOffer(activeSql, offerId);
        if (Array.isArray(offerItems) && offerItems.length > 0) {
          return { productId: primaryProductId, irIds: offerItems };
        }
      } catch (err) {
        console.error('Webhook offer lookup failed', { offerId, message: err?.message || 'unknown' });
        activeSql = null;
        break;
      }
    }
  }

  const sharedParentId = getCartParentProductId();
  for (const productId of candidateProductIds) {
    if (activeSql && productId !== sharedParentId) {
      try {
        const dbItems = await findOrderItems(activeSql, productId);
        if (Array.isArray(dbItems) && dbItems.length > 0) {
          return { productId, irIds: dbItems };
        }
      } catch (err) {
        console.error('Webhook product lookup failed', { productId, message: err?.message || 'unknown' });
        activeSql = null;
      }
    }
    const staticItems = resolveStaticIrIdsForProduct(productId);
    if (staticItems.length > 0) {
      return { productId, irIds: staticItems };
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
      return { productId: primaryProductId, irIds: parsedItems };
    }
  }

  return { productId: primaryProductId, irIds: [] };
}

function isInviteOnlySummary(enrollmentResult) {
  const summary = enrollmentResult?.summary;
  if (!summary || typeof summary !== 'object') return false;
  return Number(summary.convites || 0) > 0
    && Number(summary.criados || 0) === 0
    && Number(summary.ja_existe || 0) === 0;
}

async function enrollAreasWithProvisionRetry({
  areaIds,
  token,
  email,
  enrollInArea,
  provisionRetryDelayMs = 1500
}) {
  const enrolledAreas = [];
  const enrollmentErrors = [];
  if (!email || !Array.isArray(areaIds) || areaIds.length === 0) {
    return { enrolledAreas, enrollmentErrors };
  }

  const firstPass = await Promise.allSettled(
    areaIds.map((areaId) => enrollInArea(token, areaId, email))
  );

  const inviteOnlyAreaIds = [];
  firstPass.forEach((outcome, index) => {
    const areaId = areaIds[index];
    if (outcome.status === 'fulfilled') {
      enrolledAreas.push(areaId);
      if (isInviteOnlySummary(outcome.value)) {
        inviteOnlyAreaIds.push(areaId);
      }
      return;
    }
    enrollmentErrors.push({
      areaId,
      message: outcome.reason?.message || 'enrollment_failed'
    });
  });

  if (inviteOnlyAreaIds.length > 0 && provisionRetryDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, provisionRetryDelayMs));
    await Promise.allSettled(
      inviteOnlyAreaIds.map((areaId) => enrollInArea(token, areaId, email))
    );
  }

  return { enrolledAreas, enrollmentErrors };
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
    console.error('Buyer directory upsert failed', {
      orderId: String(order?.id || ''),
      message: err?.message || 'unknown'
    });
  }
}

/**
 * Processa eventos do webhook da Cakto com validação de origem, idempotência no Postgres,
 * matrícula automática na Cakto Members V3 e disparo de compra multi-item no GA4.
 */
export async function processCaktoWebhookEvent(event = {}, deps = {}) {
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

  const getSql = deps.getSql || (() => {
    if (!getEnv('NETLIFY_DATABASE_URL') && !getEnv('NETLIFY_DB_URL')) return null;
    return getSqlClient();
  });
  const ensureSchema = deps.ensureSchema || ensureCartSchema;
  const getAccessToken = deps.getAccessToken || getCaktoAccessToken;
  const fetchOrder = deps.fetchOrder || fetchCaktoOrder;
  const findOrderItems = deps.findOrderItems || findOrderItemsByProductId;
  const findOrderItemsByOffer = deps.findOrderItemsByOffer || findOrderItemsByOfferId;
  const claimOrder = deps.claimOrder || claimWebhookOrder;
  const markOrderResult = deps.markOrderResult || markWebhookOrderResult;
  const releaseClaim = deps.releaseClaim || releaseWebhookOrderClaim;
  const upsertBuyer = deps.upsertBuyer || upsertBuyerDirectoryRecord;
  const enrollInArea = deps.enrollInArea || enrollEmailInMemberArea;
  const provisionRetryDelayMs = Number.isFinite(deps.provisionRetryDelayMs)
    ? deps.provisionRetryDelayMs
    : 1500;
  const saveLegacyLicense = deps.saveLegacyLicense || null;
  const sendGa4 = deps.sendGa4 || sendGa4Purchase;
  const memberMapOverride = deps.memberMapOverride || null;

  let sql = null;
  try {
    sql = getSql();
    if (sql) {
      await ensureSchema(sql);
    }
  } catch (err) {
    console.error('Webhook Postgres unavailable, continuing without cache', {
      message: err?.message || 'unknown'
    });
    sql = null;
  }

  let caktoToken = null;
  const getTokenOnce = async () => {
    if (!caktoToken) {
      caktoToken = await getAccessToken();
    }
    return caktoToken;
  };

  let hadPaidOrder = false;
  let hadPendingOnly = true;

  for (const entry of entries) {
    const entryOrderId = entry?.id;
    if (!entryOrderId) continue;

    const token = await getTokenOnce();
    let order;
    try {
      order = await fetchOrder(token, entryOrderId);
    } catch {
      return { statusCode: 502, body: 'cakto_order_error' };
    }

    await persistBuyerDirectoryEntry({
      sql,
      upsertBuyer,
      hasCustomUpsert: typeof deps.upsertBuyer === 'function',
      order,
      eventName
    });
    if (isTrackedLifecycleEvent && eventName !== 'subscription_renewed') {
      hadPendingOnly = false;
      continue;
    }

    if (order?.status !== 'paid') {
      continue;
    }

    hadPaidOrder = true;
    hadPendingOnly = false;

    const rawEmail = String(order?.customer?.email || '').trim().toLowerCase();
    const fallbackEmail = rawEmail || 'cliente@tbbassir.com.br';
    const canonicalOrderId = String(order?.id || entryOrderId);

    const { productId, irIds } = await resolveIrIdsForOrder({
      sql,
      order,
      entry,
      findOrderItems,
      findOrderItemsByOffer
    });

    let dbOrderSql = sql;
    if (dbOrderSql) {
      try {
        const claimed = await claimOrder(dbOrderSql, {
          orderId: canonicalOrderId,
          customerEmail: fallbackEmail,
          caktoProductId: productId || null,
          itemIds: irIds
        });
        if (!claimed) {
          continue;
        }
      } catch (err) {
        console.error('Webhook order claim failed, proceeding to enroll', {
          orderId: canonicalOrderId,
          message: err?.message || 'unknown'
        });
        dbOrderSql = null;
      }
    }

    const areaIds = resolveAreaIds(irIds, memberMapOverride);
    const { enrolledAreas, enrollmentErrors } = await enrollAreasWithProvisionRetry({
      areaIds,
      token,
      email: rawEmail,
      enrollInArea,
      provisionRetryDelayMs
    });

    if (rawEmail && areaIds.length > 0 && enrolledAreas.length === 0 && enrollmentErrors.length > 0) {
      if (dbOrderSql && (deps.releaseClaim || typeof dbOrderSql === 'function')) {
        try {
          await releaseClaim(dbOrderSql, canonicalOrderId);
        } catch (err) {
          console.error('Webhook claim release failed', { orderId: canonicalOrderId, message: err?.message || 'unknown' });
        }
      }
      const reason = enrollmentErrors.map((e) => e.message).filter(Boolean).join(' | ').slice(0, 300);
      console.error('Webhook V3 enrollment failed', { orderId: canonicalOrderId, reason });
      return {
        statusCode: 502,
        body: reason ? `cakto_enrollment_failed: ${reason}` : 'cakto_enrollment_failed'
      };
    }

    const resolvedItems = buildResolvedItems(irIds, order);

    if (saveLegacyLicense) {
      const productLabel = resolvedItems.length > 0
        ? resolvedItems.map((item) => item.item_name).join(', ')
        : (order?.product?.name || order?.items?.map((i) => i.name).join(', ') || 'IR Combo');
      try {
        await saveLegacyLicense({
          email: fallbackEmail,
          product: productLabel,
          token: crypto.randomUUID(),
          used: false,
          expires_at: new Date(Date.now() + 1000 * 60 * 30).toISOString()
        });
      } catch (err) {
        console.error('Legacy license insert failed', {
          orderId: canonicalOrderId,
          message: err?.message || 'unknown'
        });
      }
    }

    let ga4Sent = false;
    try {
      const ga4Payload = resolvedItems.length > 0
        ? { ...order, resolvedItems }
        : order;
      const ga4Res = await sendGa4(ga4Payload);
      ga4Sent = Boolean(ga4Res && (ga4Res.ok || !ga4Res.skipped));
      if (ga4Res && !ga4Res.skipped && !ga4Res.ok) {
        ga4Sent = false;
        console.error('GA4 purchase failed', {
          orderId: canonicalOrderId,
          status: ga4Res.status
        });
      }
    } catch (err) {
      console.error('GA4 purchase error', {
        orderId: canonicalOrderId,
        message: err?.message || 'unknown'
      });
    }

    if (dbOrderSql) {
      const resultStatus = enrollmentErrors.length > 0
        ? 'partial_error'
        : (enrolledAreas.length > 0 ? 'enrolled_v3' : 'legacy_only');
      try {
        await markOrderResult(dbOrderSql, canonicalOrderId, {
          enrollmentStatus: {
            status: resultStatus,
            enrolledAreas,
            errors: enrollmentErrors
          },
          ga4Sent
        });
      } catch (err) {
        console.error('Webhook order result update failed', {
          orderId: canonicalOrderId,
          message: err?.message || 'unknown'
        });
      }
    }
  }

  if (!hadPaidOrder && hadPendingOnly && entries.some((e) => e?.id)) {
    return { statusCode: 200, body: 'pending' };
  }

  return { statusCode: 200, body: 'ok' };
}
