import crypto from 'node:crypto';
import { getUsdCartParentProductId, resolveUsdServerCartQuote } from './lib/cart-catalog-usd.mjs';
import { resolveDatabaseBackend } from './lib/oracle-local-sql.mjs';
import {
  isRpcNotConfiguredError,
  resolveDeliveryAdapter
} from './lib/delivery-backend-adapter.mjs';
import { safeDbErrorTag } from './lib/brl-delivery-store.mjs';
import {
  ensureCartSchema,
  findCachedCheckout,
  getEnv,
  getSqlClient,
  saveCachedCheckout
} from './lib/db.mjs';
import {
  createCaktoDynamicOffer,
  getCaktoAccessToken,
  syncProductToWebhook
} from './lib/cakto-client.mjs';
import {
  DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
  evaluateCheckoutRateLimit,
  extractClientIp
} from './lib/rate-limit.mjs';

const syncedUsdWebhookProducts = new Set();
const DEFAULT_USD_CAKTO_TIMEOUT_MS = 5000;

function fetchWithTimeout(timeoutMs = DEFAULT_USD_CAKTO_TIMEOUT_MS) {
  return async (url, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const err = new Error('cakto_request_timeout');
      err.isTimeout = true;
      controller.abort(err);
    }, timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
}

function safeCaktoErrorCode(err) {
  if (err?.isTimeout) return 'cakto_timeout';
  const status = Number(err?.status);
  if (Number.isFinite(status) && status >= 400) return `cakto_http_${status}`;
  return 'cakto_oauth_failed';
}

async function runWithOwnershipGate({ deps, market, opId, fn }) {
  const mode = deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy');
  let backend;
  try {
    backend = deps.backend ?? resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
  } catch (err) {
    console.error('[create-cart-checkout-usd] invalid database backend:', safeDbErrorTag(err));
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
    const { withOwnedDeliveryOperation } = await import('./lib/ownership-controller.mjs');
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
    console.error('[create-cart-checkout-usd] ownership controller unavailable:', safeDbErrorTag(err));
    return { admitted: false, skipped: 'ownership_unavailable', statusCode: 503, failureKind: 'ownership_blocked' };
  }
}

const ALLOWED_TRACKING_KEYS = new Set([
  'gclid', 'gbraid', 'wbraid',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'sck', 'ga_client_id', 'ga_session_id'
]);

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function appendTrackingParams(rawUrl, rawTracking) {
  if (!rawTracking || typeof rawTracking !== 'object') return rawUrl;
  const target = new URL(rawUrl);
  for (const [key, value] of Object.entries(rawTracking)) {
    if (!ALLOWED_TRACKING_KEYS.has(key) || typeof value !== 'string') continue;
    const trimmed = value.trim().slice(0, 200);
    if (trimmed && !target.searchParams.has(key)) target.searchParams.set(key, trimmed);
  }
  return target.toString();
}

function buildUsdDynamicOfferMetadata(quote) {
  const labels = quote.items.map((item) => item.nome.replace(/\s+IR$/i, ''));
  const name = `Custom Bundle TB-BASS IR USD (${quote.count} IRs - ${quote.discountPercent}% OFF): ${labels.join(' + ')}`.slice(0, 255);
  return {
    parentProductId: getUsdCartParentProductId(),
    name,
    price: quote.finalTotal,
    currency: 'USD'
  };
}

export async function createUsdCartCheckoutHandler(req, deps = {}) {
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  let body;
  try {
    body = await req.json();
  } catch (_err) {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  let quote;
  try {
    quote = resolveUsdServerCartQuote(body?.irIds);
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  if (quote.mode === 'single') {
    return jsonResponse({
      mode: 'single',
      currency: 'USD',
      cached: true,
      discountPercent: quote.discountPercent,
      total: quote.finalTotal,
      checkoutUrl: appendTrackingParams(quote.directCheckoutUrl, body?.tracking)
    }, 200);
  }

  const mode = deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy');
  const webhookId = deps.webhookId ?? getEnv('CAKTO_USD_WEBHOOK_ID', '');

  const ownershipResult = await runWithOwnershipGate({
    deps,
    market: 'usd',
    opId: deps.opId || `checkout-usd-${crypto.randomUUID()}`,
    fn: async (ownerCtx = {}) => {
      if ((mode === 'managed' || deps.requireWebhookId === true) && !webhookId) {
        return jsonResponse({
          ok: false,
          error: 'USD webhook ID required',
          failureKind: 'config_missing'
        }, 503);
      }

      const epoch = Number.isSafeInteger(ownerCtx?.epoch)
        ? ownerCtx.epoch
        : (Number.isSafeInteger(deps.epoch) ? deps.epoch : null);
      const resolvedMode = ownerCtx?.mode ?? mode;
      const activeBackend = ownerCtx?.backend ?? deps.backend ?? resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
      const hasInjectedSqlMocks = Boolean(
        deps.getSql || deps.ensureSchema || deps.findCached || deps.saveCached || deps.checkRateLimit
      );
      const getSql = deps.getSql || getSqlClient;
      const ensureSchema = deps.ensureSchema || ensureCartSchema;
      const findCached = deps.findCached || findCachedCheckout;
      const saveCached = deps.saveCached || saveCachedCheckout;
      const timedFetch = fetchWithTimeout(DEFAULT_USD_CAKTO_TIMEOUT_MS);
      const createOffer = deps.createOffer || ((tok, meta) => createCaktoDynamicOffer(tok, meta, timedFetch));
      const syncWebhook = deps.syncWebhook || ((tok, whId, prodId) => syncProductToWebhook(tok, whId, prodId, timedFetch));

      const clientId = deps.clientId ?? getEnv('CAKTO_USD_CLIENT_ID', '');
      const clientSecret = deps.clientSecret ?? getEnv('CAKTO_USD_CLIENT_SECRET', '');
      const getToken = deps.getAccessToken || ((fetchFn) => {
        if (!clientId || !clientSecret) {
          throw new Error('CAKTO_USD_CLIENT_ID / CAKTO_USD_CLIENT_SECRET not configured');
        }
        return getCaktoAccessToken(fetchFn || timedFetch, { clientId, clientSecret });
      });

      let adapter = null;
      let sql;
      let cached;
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
          await adapter.ensureSchema({ market: 'shared' });
          cached = deps.findCached
            ? await deps.findCached(sql, quote.cartKey, quote.priceCents)
            : await adapter.findCached(quote.cartKey, quote.priceCents);
        } else {
          sql = getSql();
          await ensureSchema(sql);
          cached = await findCached(sql, quote.cartKey, quote.priceCents);
        }
      } catch (err) {
        const rpcMissing = isRpcNotConfiguredError(err);
        const errorCode = rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err);
        console.error('[create-cart-checkout-usd] pre-effect db error:', errorCode);
        return jsonResponse({
          ok: false,
          error: rpcMissing ? 'Oracle RPC not configured' : 'USD checkout database temporarily unavailable',
          errorCode,
          failureKind: rpcMissing ? 'rpc_not_configured' : (Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable'),
          noSideEffect: true
        }, 503);
      }
      if (cached?.checkout_url) {
        return jsonResponse({
          mode: 'dynamic',
          currency: 'USD',
          cached: true,
          discountPercent: quote.discountPercent,
          total: quote.finalTotal,
          checkoutUrl: appendTrackingParams(cached.checkout_url, body?.tracking)
        }, 200);
      }

      let rlResult;
      try {
        rlResult = (adapter && !deps.checkRateLimit)
          ? await adapter.checkRateLimit({
              bucket: 'checkout-usd',
              ip: extractClientIp(req),
              failClosed: false
            })
          : await evaluateCheckoutRateLimit(req, sql, 'checkout-usd', deps.checkRateLimit);
      } catch (err) {
        const errorCode = safeDbErrorTag(err);
        console.error('[create-cart-checkout-usd] rate limit error:', errorCode);
        return jsonResponse({
          ok: false,
          error: 'USD checkout rate limit temporarily unavailable',
          errorCode,
          failureKind: Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable',
          noSideEffect: true
        }, 503);
      }
      if (!rlResult.allowed) {
        return new Response(JSON.stringify({ error: 'Too many checkout requests. Please try again later.' }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Retry-After': String(rlResult.retryAfterSeconds || DEFAULT_CHECKOUT_RL_WINDOW_SECONDS)
          }
        });
      }

      let token;
      let meta;
      try {
        token = await getToken();
        meta = buildUsdDynamicOfferMetadata(quote);
      } catch (err) {
        const errorCode = safeCaktoErrorCode(err);
        console.error('[create-cart-checkout-usd] pre-effect oauth error:', errorCode);
        return jsonResponse({
          ok: false,
          error: 'USD payment provider authentication failed',
          errorCode,
          failureKind: 'cakto_error',
          noSideEffect: true
        }, 503);
      }
      const created = await createOffer(token, meta);

      if (webhookId) {
        const syncKey = `${webhookId}:${created.productId}`;
        if (deps.syncWebhook || !syncedUsdWebhookProducts.has(syncKey)) {
          await syncWebhook(token, webhookId, created.productId);
          if (!deps.syncWebhook) syncedUsdWebhookProducts.add(syncKey);
        }
      }

      const savePayload = {
        cartKey: quote.cartKey,
        priceCents: quote.priceCents,
        caktoProductId: created.productId,
        caktoOfferId: created.offerId,
        checkoutUrl: created.checkoutUrl,
        itemIds: quote.itemIds
      };
      const saved = (adapter && !deps.saveCached)
        ? await adapter.saveCached(savePayload)
        : await saveCached(sql, savePayload);

      const persistedUrl = saved?.checkout_url || saved?.checkoutUrl || created.checkoutUrl;
      return jsonResponse({
        mode: 'dynamic',
        currency: 'USD',
        cached: false,
        discountPercent: quote.discountPercent,
        total: quote.finalTotal,
        checkoutUrl: appendTrackingParams(persistedUrl, body?.tracking)
      }, 200);
    }
  });

  if (!ownershipResult?.admitted) {
    return jsonResponse({
      ok: false,
      skipped: ownershipResult?.skipped || 'ownership_blocked',
      failureKind: 'ownership_blocked'
    }, 503);
  }
  if (ownershipResult?.uncertain) {
    return jsonResponse({
      ok: false,
      skipped: 'ownership_uncertain',
      failureKind: 'ownership_blocked'
    }, 503);
  }
  return ownershipResult.value;
}

export default async function handler(req) {
  try {
    return await createUsdCartCheckoutHandler(req);
  } catch (err) {
    console.error('[create-cart-checkout-usd]', err?.message || err);
    return jsonResponse({ error: 'USD bundle checkout not configured or temporarily unavailable' }, 503);
  }
}
