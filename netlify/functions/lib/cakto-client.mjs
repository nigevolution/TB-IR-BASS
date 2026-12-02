import { getEnv } from './db.mjs';

const CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';

let cachedToken = null;
let cachedTokenExpiresAt = 0;

/**
 * Authenticates against Cakto OAuth2 endpoint and caches token briefly in memory.
 */
export async function getCaktoAccessToken(fetchFn = fetch) {
  const staticToken = getEnv('CAKTO_TOKEN');
  if (staticToken) return staticToken;

  const now = Date.now();
  if (cachedToken && now < cachedTokenExpiresAt - 60_000) {
    return cachedToken;
  }

  const clientId = getEnv('CACKTO_CLIENT_ID') || getEnv('CAKTO_CLIENT_ID');
  const clientSecret = getEnv('CACKTO_CLIENT_SECRET') || getEnv('CAKTO_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('Cakto OAuth credentials not configured');
  }

  const res = await fetchFn(`${CAKTO_API_BASE}/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret
    }).toString()
  });

  if (!res.ok) {
    throw new Error(`Cakto OAuth failed with HTTP ${res.status}`);
  }

  const data = await res.json();
  cachedToken = data.access_token;
  const ttlSec = Number(data.expires_in) || 36000;
  cachedTokenExpiresAt = now + ttlSec * 1000;
  return cachedToken;
}

async function caktoRequest(path, { method = 'GET', token, body }, fetchFn = fetch) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json'
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetchFn(`${CAKTO_API_BASE}${path}`, init);
  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 240);
    throw new Error(`Cakto ${method} ${path} failed (${res.status}): ${snippet}`);
  }
  return res.status === 204 ? null : res.json();
}

export async function createCaktoDynamicProduct(token, { name, description, price }, fetchFn = fetch) {
  const created = await caktoRequest('/products/', {
    method: 'POST',
    token,
    body: {
      name: String(name).slice(0, 255),
      description: String(description),
      price: Number(price).toFixed(2),
      currency: 'BRL',
      type: 'unique',
      status: 'active',
      contentDeliveries: ['disabled'],
      salesPage: 'https://tbbassir.com.br/',
      paymentMethods: [
        'pix',
        'credit_card',
        'picpay',
        'applepay',
        'googlepay',
        'pagaleve',
        'multi_card',
        'card_pix'
      ]
    }
  }, fetchFn);

  let defaultOffer = Array.isArray(created.offers)
    ? (created.offers.find((o) => o.default) || created.offers[0])
    : null;

  if (!defaultOffer) {
    const offersPage = await caktoRequest('/offers/?limit=50', { method: 'GET', token }, fetchFn);
    defaultOffer = (offersPage.results || []).find((o) => o.product === created.id) || null;
  }

  if (!defaultOffer?.id) {
    throw new Error(`Created product ${created.id} has no offer id`);
  }

  return {
    productId: created.id,
    offerId: defaultOffer.id,
    checkoutUrl: `https://pay.cakto.com.br/${defaultOffer.id}`
  };
}

/**
 * Creates a priced offer under an existing coproduced parent product so checkout inherits revenue split.
 */
export async function createCaktoDynamicOffer(token, { parentProductId, name, price }, fetchFn = fetch) {
  if (!parentProductId) {
    throw new Error('parentProductId is required to create offer');
  }
  const offer = await caktoRequest('/offers/', {
    method: 'POST',
    token,
    body: {
      name: String(name).slice(0, 255),
      price: Number(Number(price).toFixed(2)),
      product: parentProductId,
      status: 'active',
      type: 'unique',
      currency: 'BRL',
      intervalType: 'lifetime',
      interval: 1
    }
  }, fetchFn);

  if (!offer?.id) {
    throw new Error(`Created offer for ${parentProductId} has no id`);
  }

  return {
    productId: parentProductId,
    offerId: offer.id,
    checkoutUrl: `https://pay.cakto.com.br/${offer.id}`
  };
}

export async function syncProductToWebhook(token, webhookId, productId, fetchFn = fetch) {
  const hook = await caktoRequest(`/webhook/${webhookId}/`, { method: 'GET', token }, fetchFn);
  const existingIds = (hook.products || [])
    .map((entry) => (typeof entry === 'string' ? entry : entry?.id))
    .filter(Boolean);

  if (existingIds.includes(productId)) {
    return { updated: false, productCount: existingIds.length };
  }

  const nextProducts = [...existingIds, productId];
  const rawEvents = (hook.events || [])
    .map((entry) => (typeof entry === 'string' ? entry : entry?.custom_id))
    .filter(Boolean);
  const nextEvents = rawEvents.length > 0 ? rawEvents : ['purchase_approved'];

  await caktoRequest(`/webhook/${webhookId}/`, {
    method: 'PUT',
    token,
    body: {
      status: hook.status || 'active',
      name: hook.name,
      url: hook.url,
      events: nextEvents,
      products: nextProducts
    }
  }, fetchFn);

  return { updated: true, productCount: nextProducts.length };
}

export async function fetchCaktoOrder(token, orderId, fetchFn = fetch) {
  return caktoRequest(`/orders/${encodeURIComponent(orderId)}/`, { method: 'GET', token }, fetchFn);
}

export async function enrollEmailInMemberArea(token, memberAreaId, email, fetchFn = fetch) {
  const resolvedAreaId = typeof memberAreaId === 'string'
    ? memberAreaId.trim()
    : String(memberAreaId?.memberAreaId || '').trim();
  if (!resolvedAreaId) {
    throw new Error('memberAreaId is required');
  }
  return caktoRequest(`/members/areas/${encodeURIComponent(resolvedAreaId)}/enrollments/import/`, {
    method: 'POST',
    token,
    body: { items: [{ email }] }
  }, fetchFn);
}
