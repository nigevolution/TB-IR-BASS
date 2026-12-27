import crypto from 'node:crypto';
import { getCaktoAccessToken } from './cakto-client.mjs';
import { getEnv } from './env.mjs';

const CAKTO_API_BASE = 'https://api.cakto.com.br/public_api';
const DEFAULT_BUYER_HTTP_TIMEOUT_MS = 5000;
const ACTIVE_STATUSES = new Set(['paid', 'approved', 'active']);
const REVOKED_STATUSES = new Set(['refunded', 'chargedback', 'chargeback', 'canceled', 'cancelled']);

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extracts normalized Brazilian phone variants (with/without +55 and 9th digit).
 */
export function normalizePhoneVariants(rawPhone = '') {
  const digits = String(rawPhone || '').split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!digits) {
    return { digits: '', national: '', ddd: '', last8: '', candidates: [] };
  }

  let national = digits;
  if (digits.startsWith('55') && digits.length >= 12) {
    national = digits.slice(2);
  }

  const ddd = national.length >= 10 ? national.slice(0, 2) : '';
  const local = national.length >= 10 ? national.slice(2) : national;
  const last8 = local.length >= 8 ? local.slice(-8) : digits.slice(-8);

  const candidates = new Set([digits, national]);
  if (ddd && last8.length === 8) {
    const with9 = `${ddd}9${last8}`;
    const without9 = `${ddd}${last8}`;
    candidates.add(with9);
    candidates.add(without9);
    candidates.add(`55${with9}`);
    candidates.add(`55${without9}`);
  }

  return {
    digits,
    national,
    ddd,
    last8,
    candidates: [...candidates].filter(Boolean)
  };
}

/**
 * Compares two phone strings tolerating +55 and missing/extra 9th mobile digit while enforcing DDD.
 */
export function matchesBrazilianPhone(phoneA, phoneB) {
  const a = normalizePhoneVariants(phoneA);
  const b = normalizePhoneVariants(phoneB);
  if (!a.last8 || !b.last8 || a.last8.length < 8 || a.last8 !== b.last8) {
    return false;
  }
  if (a.ddd && b.ddd) {
    return a.ddd === b.ddd;
  }
  return a.digits === b.digits || a.candidates.some((c) => b.candidates.includes(c));
}

function getBearerToken(headers = {}) {
  for (const [key, value] of Object.entries(headers || {})) {
    if (String(key).toLowerCase() === 'authorization') {
      const raw = Array.isArray(value) ? value[0] : value;
      const match = String(raw || '').trim().match(/^Bearer\s+(.+)$/i);
      return match ? match[1].trim() : '';
    }
  }
  return '';
}

function parseJsonBody(rawBody) {
  if (!rawBody) return {};
  if (typeof rawBody === 'object') return rawBody;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

async function fetchCaktoOrdersBySearch(token, searchTerm, fetchFn = fetch, timeoutMs = DEFAULT_BUYER_HTTP_TIMEOUT_MS) {
  const url = `${CAKTO_API_BASE}/orders/?search=${encodeURIComponent(searchTerm)}&limit=50`;
  const safeTimeout = Math.max(50, Math.floor(Number(timeoutMs) || DEFAULT_BUYER_HTTP_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error('Cakto orders search timed out');
    err.isTimeout = true;
    controller.abort(err);
  }, safeTimeout);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`Cakto orders search failed (${res.status})`);
    }
    const data = await res.json();
    return Array.isArray(data?.results) ? data.results : [];
  } catch (err) {
    if (err?.isTimeout || err?.name === 'AbortError' || controller.signal.aborted) {
      const timeoutErr = new Error('Cakto orders search timed out');
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Evaluates matched Cakto orders and determines group authorization status.
 */
export function evaluateBuyerOrders(orders = []) {
  const list = Array.isArray(orders) ? orders : [];
  if (list.length === 0) {
    return {
      authorized: false,
      reason: 'not_found',
      customer: null,
      activeProducts: [],
      refundedProducts: [],
      orderCount: 0
    };
  }

  const activeProducts = new Set();
  const refundedProducts = new Set();
  let customer = null;

  for (const order of list) {
    const status = String(order?.status || '').trim().toLowerCase();
    const productName = String(order?.product?.name || order?.offer?.name || 'Produto TB-BASS IR').trim();
    if (!customer && order?.customer) {
      customer = {
        name: String(order.customer.name || '').trim(),
        email: String(order.customer.email || '').trim().toLowerCase(),
        phone: String(order.customer.phone || '').trim()
      };
    }

    if (ACTIVE_STATUSES.has(status)) {
      activeProducts.add(productName);
    } else if (REVOKED_STATUSES.has(status)) {
      refundedProducts.add(productName);
    }
  }

  if (activeProducts.size > 0) {
    return {
      authorized: true,
      reason: 'active',
      customer,
      activeProducts: [...activeProducts],
      refundedProducts: [...refundedProducts],
      orderCount: list.length
    };
  }

  if (refundedProducts.size > 0) {
    return {
      authorized: false,
      reason: 'refunded',
      customer,
      activeProducts: [],
      refundedProducts: [...refundedProducts],
      orderCount: list.length
    };
  }

  return {
    authorized: false,
    reason: 'pending_or_refused',
    customer,
    activeProducts: [],
    refundedProducts: [],
    orderCount: list.length
  };
}

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload)
  };
}

/**
 * Handles authenticated POST /verify-buyer lookups against Cakto orders.
 */
export async function handleVerifyBuyerRequest(event = {}, deps = {}) {
  const expectedToken = String(deps.verifyToken ?? getEnv('BOT_VERIFY_TOKEN')).trim();
  const providedToken = getBearerToken(event?.headers || {});
  if (!expectedToken || !providedToken || !safeTimingEqual(providedToken, expectedToken)) {
    return jsonResponse(401, { error: 'unauthorized' });
  }

  const payload = parseJsonBody(event?.body);
  if (!payload || typeof payload !== 'object') {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  const rawPhone = String(payload.phone || '').trim();
  const rawEmail = String(payload.email || '').trim().toLowerCase();
  if (!rawPhone && !rawEmail) {
    return jsonResponse(400, { error: 'phone_or_email_required' });
  }

  const getAccessToken = deps.getAccessToken || getCaktoAccessToken;
  const fetchOrdersBySearch = deps.fetchOrdersBySearch
    || ((token, term) => fetchCaktoOrdersBySearch(token, term, deps.fetchFn, deps.timeoutMs));

  try {
    const token = await getAccessToken();
    const matchedOrders = new Map();

    if (rawPhone) {
      const targetPhone = normalizePhoneVariants(rawPhone);
      if (targetPhone.last8.length >= 8) {
        const phoneResults = await fetchOrdersBySearch(token, targetPhone.last8);
        for (const order of phoneResults) {
          if (matchesBrazilianPhone(targetPhone.digits, order?.customer?.phone)) {
            matchedOrders.set(order.id, order);
          }
        }
      }
    }

    if (rawEmail && rawEmail.includes('@')) {
      const emailResults = await fetchOrdersBySearch(token, rawEmail);
      for (const order of emailResults) {
        const orderEmail = String(order?.customer?.email || '').trim().toLowerCase();
        if (orderEmail === rawEmail) {
          matchedOrders.set(order.id, order);
        }
      }
    }

    const evaluation = evaluateBuyerOrders([...matchedOrders.values()]);
    return jsonResponse(200, evaluation);
  } catch (err) {
    return jsonResponse(502, {
      error: 'cakto_lookup_failed',
      message: String(err?.message || 'unknown').slice(0, 180)
    });
  }
}
