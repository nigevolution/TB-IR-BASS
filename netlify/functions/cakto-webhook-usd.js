import { verifyCaktoWebhookOrigin } from './lib/cakto-webhook-processor.mjs';
import {
  resolveUsdIrIdsFromOfferName,
  resolveUsdMemberAreasForIrIds
} from './lib/cart-catalog-usd.mjs';
import {
  getEnv,
  getSqlClient,
  ensureCartSchema,
  findOrderItemsByOfferId,
  claimWebhookOrder,
  markWebhookOrderResult,
  releaseWebhookOrderClaim
} from './lib/db.mjs';
import { getCaktoAccessToken, enrollEmailInMemberArea } from './lib/cakto-client.mjs';

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

export async function processUsdWebhookRequest(req, deps = {}) {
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

  const data = Array.isArray(payload?.data) ? (payload.data[0] || {}) : (payload?.data || {});
  const orderId = String(data.id || '').trim();
  const email = String(data.customer?.email || '').trim().toLowerCase();
  const offerId = String(data.offer?.id || '').trim();
  const offerName = String(data.offer?.name || data.product?.name || '').trim();

  if (!orderId || !email) {
    return json({ ok: true, skipped: 'missing_order_or_email' }, 200);
  }

  const sql = (deps.getSql || getSqlClient)();
  await (deps.ensureSchema || ensureCartSchema)(sql);

  let irIds = [];
  if (offerId) {
    const cachedItems = await (deps.findByOffer || findOrderItemsByOfferId)(sql, offerId);
    if (Array.isArray(cachedItems) && cachedItems.length > 0) irIds = cachedItems;
  }
  if (irIds.length === 0) {
    irIds = resolveUsdIrIdsFromOfferName(offerName);
  }
  if (irIds.length === 0) {
    return json({ ok: true, skipped: 'no_matching_usd_bundle_items' }, 200);
  }

  const claimKey = `usd:${orderId}`;
  const claimed = await (deps.claimOrder || claimWebhookOrder)(sql, {
    orderId: claimKey,
    customerEmail: email,
    caktoProductId: String(data.product?.id || ''),
    itemIds: irIds
  });
  if (!claimed) {
    return json({ ok: true, duplicate: true, orderId }, 200);
  }

  const areas = resolveUsdMemberAreasForIrIds(irIds);
  const enroll = deps.enroll || enrollEmailInMemberArea;
  const getToken = deps.getAccessToken || (() => getCaktoAccessToken(fetch, {
    clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
    clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', '')
  }));

  try {
    const token = await getToken();
    const results = [];
    for (const area of areas) {
      await enroll(token, area.memberAreaId, email);
      results.push({ irId: area.irId, memberAreaId: area.memberAreaId, status: 'enrolled' });
    }
    await (deps.markOrder || markWebhookOrderResult)(sql, claimKey, {
      enrollmentStatus: { status: 'enrolled_v3', enrolled: results, count: results.length },
      ga4Sent: false
    });
    return json({ ok: true, orderId, enrolledCount: results.length, enrolled: results }, 200);
  } catch (err) {
    await (deps.releaseOrder || releaseWebhookOrderClaim)(sql, claimKey).catch(() => {});
    console.error('[cakto-webhook-usd]', err?.message || err);
    return json({ error: 'Enrollment failed' }, 500);
  }
}

export default async function handler(req) {
  return processUsdWebhookRequest(req);
}
