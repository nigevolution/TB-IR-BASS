import { resolveBrlCaktoCredentials } from './brl-cakto-client.mjs';

const CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';
const DEFAULT_CAKTO_HTTP_TIMEOUT_MS = 5000;

const tokenCacheByKey = new Map();

function buildTimeoutError(message = 'Cakto request timed out') {
  const err = new Error(message);
  err.isTimeout = true;
  return err;
}

async function fetchWithTimeout(url, init, fetchFn, timeoutMs = DEFAULT_CAKTO_HTTP_TIMEOUT_MS) {
  const safeTimeout = Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_CAKTO_HTTP_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(buildTimeoutError()), safeTimeout);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err?.isTimeout || err?.name === 'AbortError' || controller.signal.aborted) {
      throw buildTimeoutError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Authenticates against Cakto OAuth2 endpoint and caches token briefly per credential scope.
 */
export async function getCaktoAccessToken(fetchFn = fetch, credentials = null, timeoutMs = DEFAULT_CAKTO_HTTP_TIMEOUT_MS) {
  const { staticToken, clientId, clientSecret } = resolveBrlCaktoCredentials(credentials);
  if (staticToken) return staticToken;
  if (!clientId || !clientSecret) {
    throw new Error('Cakto OAuth credentials not configured');
  }

  const cacheKey = `${clientId}`;
  const now = Date.now();
  const entry = tokenCacheByKey.get(cacheKey);
  if (entry && now < entry.expiresAt - 60_000) {
    return entry.token;
  }

  const res = await fetchWithTimeout(`${CAKTO_API_BASE}/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret
    }).toString()
  }, fetchFn, timeoutMs);

  if (!res.ok) {
    throw new Error(`Cakto OAuth failed with HTTP ${res.status}`);
  }

  const data = await res.json();
  const ttlSec = Number(data.expires_in) || 36000;
  tokenCacheByKey.set(cacheKey, {
    token: data.access_token,
    expiresAt: now + ttlSec * 1000
  });
  return data.access_token;
}

async function caktoRequest(path, { method = 'GET', token, body, timeoutMs = DEFAULT_CAKTO_HTTP_TIMEOUT_MS }, fetchFn = fetch) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json'
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetchWithTimeout(`${CAKTO_API_BASE}${path}`, init, fetchFn, timeoutMs);
  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 240);
    const err = new Error(`Cakto ${method} ${path} failed (${res.status}): ${snippet}`);
    err.status = res.status;
    err.bodySnippet = snippet;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export async function createCaktoDynamicProduct(token, { name, description, price }, fetchFn = fetch) {
  const paymentOrder = [
    'pix',
    'credit_card',
    'picpay',
    'applepay',
    'googlepay',
    'pagaleve',
    'multi_card',
    'card_pix'
  ];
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
      defaultPaymentMethod: 'pix',
      paymentsOrder: paymentOrder,
      paymentMethods: paymentOrder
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
export async function createCaktoDynamicOffer(token, { parentProductId, name, price, currency = 'BRL' }, fetchFn = fetch) {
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
      currency,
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

export async function fetchCaktoOrder(token, orderId, fetchFn = fetch, timeoutMs = DEFAULT_CAKTO_HTTP_TIMEOUT_MS) {
  return caktoRequest(`/orders/${encodeURIComponent(orderId)}/`, { method: 'GET', token, timeoutMs }, fetchFn);
}

const DEFAULT_ACCESS_PLAN_TTL_MS = 10 * 60 * 1000;
const defaultAccessPlanCache = new Map();

export function clearDefaultAccessPlanCache() {
  defaultAccessPlanCache.clear();
}

export async function resolveDefaultAccessPlanId(
  token,
  areaId,
  fetchFn = fetch,
  { forceRefresh = false } = {}
) {
  const now = Date.now();
  const cached = defaultAccessPlanCache.get(areaId);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { planId: cached.planId, fromCache: true };
  }

  const data = await caktoRequest(`/members/areas/${encodeURIComponent(areaId)}/access-plans/`, {
    token
  }, fetchFn);
  const plans = Array.isArray(data?.results) ? data.results : (Array.isArray(data) ? data : []);
  const activeDefault = plans.find((plan) => plan?.is_default && plan?.status === 'active')
    || plans.find((plan) => plan?.status === 'active');

  if (!activeDefault?.id) {
    throw new Error(`No active access plan found for member area ${areaId}`);
  }

  const planId = String(activeDefault.id).trim();
  defaultAccessPlanCache.set(areaId, {
    planId,
    expiresAt: now + DEFAULT_ACCESS_PLAN_TTL_MS
  });
  return { planId, fromCache: false };
}

async function findExistingMemberEnrollment(token, areaId, email, fetchFn = fetch) {
  const targetLower = email.toLowerCase();
  const query = `?search=${encodeURIComponent(email)}`;
  const data = await caktoRequest(`/members/areas/${encodeURIComponent(areaId)}/enrollments/${query}`, {
    token
  }, fetchFn);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results.find((enr) => {
    const enrEmail = String(enr?.user?.email || '').trim().toLowerCase();
    return enrEmail === targetLower && enr?.status === 'active';
  }) || null;
}

function buildImportFailureError(areaId, res) {
  const rows = Array.isArray(res?.results) ? res.results : [];
  const reasons = rows.map((row) => row?.reason).filter(Boolean).join('; ');
  const err = new Error(
    reasons
      ? `Cakto POST /members/areas/${areaId}/enrollments/import/ failed: ${reasons}`
      : `Cakto POST /members/areas/${areaId}/enrollments/import/ returned errors`
  );
  err.isImportFailure = true;
  return err;
}

async function postEnrollmentImport(token, areaId, email, planId, fetchFn) {
  const res = await caktoRequest(`/members/areas/${encodeURIComponent(areaId)}/enrollments/import/`, {
    method: 'POST',
    token,
    body: {
      items: [{ email }],
      access_plan: planId
    }
  }, fetchFn);
  if (Number(res?.summary?.erros || 0) > 0 || res?.status === 'failed') {
    throw buildImportFailureError(areaId, res);
  }
  return res;
}

async function resolveAndRetryImport(token, areaId, email, planId, fromCache, err, fetchFn) {
  if (err?.status !== 400 && !err?.isImportFailure) throw err;

  if (fromCache) {
    defaultAccessPlanCache.delete(areaId);
    const refreshed = await resolveDefaultAccessPlanId(token, areaId, fetchFn, { forceRefresh: true });
    if (refreshed.planId !== planId) {
      try {
        return {
          planId: refreshed.planId,
          result: await postEnrollmentImport(token, areaId, email, refreshed.planId, fetchFn)
        };
      } catch (retryErr) {
        if (retryErr?.status !== 400 && !retryErr?.isImportFailure) throw retryErr;
        err = retryErr;
      }
    }
  }

  const existing = await findExistingMemberEnrollment(token, areaId, email, fetchFn).catch(() => null);
  if (existing) {
    return { planId, result: { ...existing, alreadyExists: true }, shortCircuit: true };
  }
  throw err;
}

/**
 * Enrolls a buyer directly in a Cakto Members V3 area via enrollments/import with active Vitalício access plan.
 */
export async function enrollEmailInMemberArea(
  token,
  memberAreaId,
  email,
  fetchFn = fetch,
  { retryDelayMs = 0 } = {}
) {
  const resolvedAreaId = typeof memberAreaId === 'string'
    ? memberAreaId.trim()
    : String(memberAreaId?.memberAreaId || '').trim();
  if (!resolvedAreaId) throw new Error('memberAreaId is required');

  const targetEmail = String(email || '').trim();
  if (!targetEmail) throw new Error('email is required');

  let { planId, fromCache } = await resolveDefaultAccessPlanId(token, resolvedAreaId, fetchFn);
  let result;

  try {
    result = await postEnrollmentImport(token, resolvedAreaId, targetEmail, planId, fetchFn);
  } catch (err) {
    const recovered = await resolveAndRetryImport(token, resolvedAreaId, targetEmail, planId, fromCache, err, fetchFn);
    if (recovered.shortCircuit) return recovered.result;
    planId = recovered.planId;
    result = recovered.result;
  }

  const needsProvisionRetry = Number(result?.summary?.convites || 0) > 0
    && Number(result?.summary?.criados || 0) === 0
    && Number(result?.summary?.ja_existe || 0) === 0;

  if (needsProvisionRetry && retryDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    const retried = await postEnrollmentImport(token, resolvedAreaId, targetEmail, planId, fetchFn).catch(() => null);
    if (retried) return retried;
  }

  return result;
}
