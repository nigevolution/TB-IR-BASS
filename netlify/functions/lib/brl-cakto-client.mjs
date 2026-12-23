import { getEnv } from './db.mjs';

export const DEFAULT_BRL_CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';
export const DEFAULT_BRL_HTTP_TIMEOUT_MS = 4000;
const DEFAULT_ACCESS_PLAN_TTL_MS = 10 * 60 * 1000;
const MAX_LOOKUP_PAGES = 5;
const INVITATION_STATUS_FILTER = 'active,accepted,refused,expired,revoked,deleted';
const INVITATION_STATUS_PRIORITY = Object.freeze({
  accepted: 3,
  active: 2,
  expired: 1,
  refused: 1,
  revoked: 1,
  deleted: 1
});

const tokenCacheByScope = new Map();
const defaultPlanCacheByScope = new Map();

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || DEFAULT_BRL_CAKTO_API_BASE).replace(/\/+$/, '');
}

function resolveBrlClientId(clientId) {
  if (clientId !== undefined) return String(clientId).trim();
  return String(getEnv('CACKTO_CLIENT_ID') || getEnv('CAKTO_CLIENT_ID') || '').trim();
}

function resolveBrlClientSecret(clientSecret) {
  if (clientSecret !== undefined) return String(clientSecret).trim();
  return String(getEnv('CACKTO_CLIENT_SECRET') || getEnv('CAKTO_CLIENT_SECRET') || '').trim();
}

function buildTimeoutError(message = 'Cakto BRL request timed out') {
  const err = new Error(message);
  err.isTimeout = true;
  return err;
}

function buildTruncatedLookupError() {
  const err = new Error('Cakto BRL paginated lookup truncated');
  err.code = 'lookup_truncated';
  return err;
}

function parseRetryAfterSeconds(headerValue) {
  if (!headerValue) return null;
  const num = Number(String(headerValue).trim());
  if (Number.isFinite(num) && num >= 0 && num <= 3600) {
    return Math.ceil(num);
  }
  return null;
}

async function fetchWithTimeout(url, init, fetchFn, timeoutMs) {
  const safeTimeout = Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_BRL_HTTP_TIMEOUT_MS));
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

export function clearBrlCaktoCaches() {
  tokenCacheByScope.clear();
  defaultPlanCacheByScope.clear();
}

export function clearBrlCaktoTokenCache({ clientId, baseUrl } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  const id = resolveBrlClientId(clientId);
  if (id) tokenCacheByScope.delete(`${base}|${id}`);
}

export async function getBrlCaktoAccessToken(
  fetchFn = fetch,
  {
    clientId,
    clientSecret,
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const hasExplicitCreds = clientId !== undefined || clientSecret !== undefined;
  const staticToken = hasExplicitCreds ? '' : String(getEnv('CAKTO_TOKEN', '')).trim();
  if (staticToken) return staticToken;

  const base = normalizeBaseUrl(baseUrl);
  const resolvedId = resolveBrlClientId(clientId);
  const resolvedSecret = resolveBrlClientSecret(clientSecret);
  if (!resolvedId || !resolvedSecret) {
    throw new Error('Cakto BRL OAuth credentials not configured');
  }

  const cacheKey = `${base}|${resolvedId}`;
  const now = Date.now();
  const cached = tokenCacheByScope.get(cacheKey);
  if (cached && now < cached.expiresAt - 60_000) {
    return cached.token;
  }

  const res = await fetchWithTimeout(
    `${base}/token/`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: resolvedId,
        client_secret: resolvedSecret
      }).toString()
    },
    fetchFn,
    timeoutMs
  );

  if (!res.ok) {
    const err = new Error(`Cakto BRL OAuth failed (${res.status})`);
    err.status = res.status;
    err.retryAfterSeconds = parseRetryAfterSeconds(res.headers?.get?.('retry-after'));
    throw err;
  }

  let data;
  try {
    data = await res.json();
  } catch (_err) {
    const err = new Error('Cakto BRL OAuth returned invalid JSON');
    err.isInvalidJson = true;
    throw err;
  }
  if (!data?.access_token) {
    throw new Error('Cakto BRL OAuth returned empty access_token');
  }
  const ttlSec = Number(data.expires_in) || 36000;
  tokenCacheByScope.set(cacheKey, {
    token: data.access_token,
    expiresAt: now + ttlSec * 1000
  });
  return data.access_token;
}

async function brlCaktoRequest(
  path,
  {
    method = 'GET',
    token,
    body,
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  },
  fetchFn = fetch
) {
  const base = normalizeBaseUrl(baseUrl);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json'
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetchWithTimeout(`${base}${path}`, init, fetchFn, timeoutMs);
  if (!res.ok) {
    const err = new Error(`Cakto BRL ${method} request failed (${res.status})`);
    err.status = res.status;
    err.retryAfterSeconds = parseRetryAfterSeconds(res.headers?.get?.('retry-after'));
    throw err;
  }
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch (_err) {
    const err = new Error('Cakto BRL response returned invalid JSON');
    err.isInvalidJson = true;
    throw err;
  }
}

export async function fetchBrlCaktoOrder(
  token,
  orderId,
  fetchFn = fetch,
  {
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const id = String(orderId || '').trim();
  if (!id) throw new Error('orderId is required');
  return brlCaktoRequest(
    `/orders/${encodeURIComponent(id)}/`,
    { method: 'GET', token, timeoutMs, baseUrl },
    fetchFn
  );
}

export async function resolveBrlDefaultAccessPlanId(
  token,
  areaId,
  fetchFn = fetch,
  {
    forceRefresh = false,
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const base = normalizeBaseUrl(baseUrl);
  const scopeKey = `${base}|${areaId}`;
  const now = Date.now();
  const cached = defaultPlanCacheByScope.get(scopeKey);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { planId: cached.planId, fromCache: true };
  }

  const data = await brlCaktoRequest(
    `/members/areas/${encodeURIComponent(areaId)}/access-plans/`,
    { method: 'GET', token, timeoutMs, baseUrl: base },
    fetchFn
  );
  const plans = Array.isArray(data?.results) ? data.results : (Array.isArray(data) ? data : []);
  const activeDefault = plans.find((plan) => plan?.is_default && plan?.status === 'active')
    || plans.find((plan) => plan?.status === 'active');

  if (!activeDefault?.id) {
    throw new Error('No active BRL access plan found');
  }

  const planId = String(activeDefault.id).trim();
  defaultPlanCacheByScope.set(scopeKey, {
    planId,
    expiresAt: now + DEFAULT_ACCESS_PLAN_TTL_MS
  });
  return { planId, fromCache: false };
}

export async function checkBrlMemberEnrollment(
  token,
  areaId,
  email,
  fetchFn = fetch,
  {
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const targetEmail = String(email || '').trim().toLowerCase();
  if (!areaId || !targetEmail) throw new Error('areaId and email are required');

  const deadlineAt = Date.now() + Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_BRL_HTTP_TIMEOUT_MS));
  let best = null;
  let truncated = false;
  for (let page = 1; page <= MAX_LOOKUP_PAGES; page += 1) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw buildTimeoutError();
    const query = `?search=${encodeURIComponent(targetEmail)}&limit=50&page=${page}`;
    const data = await brlCaktoRequest(
      `/members/areas/${encodeURIComponent(areaId)}/enrollments/${query}`,
      { method: 'GET', token, timeoutMs: remaining, baseUrl },
      fetchFn
    );
    const results = Array.isArray(data?.results) ? data.results : [];
    for (const enr of results) {
      const enrEmail = String(enr?.user?.email || '').trim().toLowerCase();
      if (enrEmail !== targetEmail) continue;
      const status = String(enr?.status || '').trim().toLowerCase();
      if (status === 'active') {
        return { found: true, status: 'active', enrollmentId: enr?.id || null };
      }
      if (!best) {
        best = { found: true, status: status || 'unknown', enrollmentId: enr?.id || null };
      }
    }
    if (!data?.next || results.length === 0) break;
    if (page === MAX_LOOKUP_PAGES) truncated = true;
  }
  if (truncated) throw buildTruncatedLookupError();
  return best || { found: false };
}

export async function checkBrlMemberInvitation(
  token,
  areaId,
  email,
  fetchFn = fetch,
  {
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const targetEmail = String(email || '').trim().toLowerCase();
  if (!areaId || !targetEmail) throw new Error('areaId and email are required');

  const deadlineAt = Date.now() + Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_BRL_HTTP_TIMEOUT_MS));
  let best = null;
  let bestRank = -1;
  let truncated = false;
  for (let page = 1; page <= MAX_LOOKUP_PAGES; page += 1) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw buildTimeoutError();
    const query = `?search=${encodeURIComponent(targetEmail)}&status=${encodeURIComponent(INVITATION_STATUS_FILTER)}&limit=50&page=${page}`;
    const data = await brlCaktoRequest(
      `/members/areas/${encodeURIComponent(areaId)}/invitations/${query}`,
      { method: 'GET', token, timeoutMs: remaining, baseUrl },
      fetchFn
    );
    const results = Array.isArray(data?.results) ? data.results : [];
    for (const inv of results) {
      const invEmail = String(inv?.email || '').trim().toLowerCase();
      if (invEmail !== targetEmail) continue;
      const status = String(inv?.status || '').trim().toLowerCase();
      const rank = INVITATION_STATUS_PRIORITY[status] || 0;
      if (rank > bestRank) {
        bestRank = rank;
        best = {
          found: true,
          status: status || 'unknown',
          invitationId: inv?.id || null,
          expiresAt: inv?.expires_at || null
        };
      }
    }
    if (best?.status === 'accepted') break;
    if (!data?.next || results.length === 0) break;
    if (page === MAX_LOOKUP_PAGES) truncated = true;
  }
  if (truncated) throw buildTruncatedLookupError();
  return best || { found: false };
}

export async function importBrlMemberEmail(
  token,
  areaId,
  email,
  fetchFn = fetch,
  {
    timeoutMs = DEFAULT_BRL_HTTP_TIMEOUT_MS,
    baseUrl = DEFAULT_BRL_CAKTO_API_BASE
  } = {}
) {
  const resolvedAreaId = String(areaId || '').trim();
  const targetEmail = String(email || '').trim().toLowerCase();
  if (!resolvedAreaId) throw new Error('memberAreaId is required');
  if (!targetEmail) throw new Error('email is required');

  const base = normalizeBaseUrl(baseUrl);
  const deadlineAt = Date.now() + Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_BRL_HTTP_TIMEOUT_MS));
  const { planId, fromCache } = await resolveBrlDefaultAccessPlanId(token, resolvedAreaId, fetchFn, {
    timeoutMs: Math.max(50, deadlineAt - Date.now()),
    baseUrl: base
  });

  const postImport = (selectedPlanId) => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw buildTimeoutError();
    return brlCaktoRequest(
      `/members/areas/${encodeURIComponent(resolvedAreaId)}/enrollments/import/`,
      {
        method: 'POST',
        token,
        timeoutMs: remaining,
        baseUrl: base,
        body: {
          items: [{ email: targetEmail }],
          access_plan: selectedPlanId
        }
      },
      fetchFn
    );
  };

  try {
    return await postImport(planId);
  } catch (err) {
    // Only refresh cached plan on explicit HTTP 400 (invalid plan ID) — never blind-retry 5xx/timeouts.
    if (err?.status === 400 && fromCache && (deadlineAt - Date.now()) > 200) {
      defaultPlanCacheByScope.delete(`${base}|${resolvedAreaId}`);
      const refreshed = await resolveBrlDefaultAccessPlanId(token, resolvedAreaId, fetchFn, {
        forceRefresh: true,
        timeoutMs: Math.max(50, deadlineAt - Date.now()),
        baseUrl: base
      });
      if (refreshed.planId !== planId) {
        return postImport(refreshed.planId);
      }
    }
    throw err;
  }
}
