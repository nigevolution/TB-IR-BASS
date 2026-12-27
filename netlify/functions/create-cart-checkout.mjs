import crypto from 'node:crypto';
import { getCartParentProductId, resolveServerCartQuote } from './lib/cart-catalog.mjs';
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

const syncedWebhookProducts = new Set();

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
    console.error('[create-cart-checkout] invalid database backend:', safeDbErrorTag(err));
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
    console.error('[create-cart-checkout] ownership controller unavailable:', safeDbErrorTag(err));
    return { admitted: false, skipped: 'ownership_unavailable', statusCode: 503, failureKind: 'ownership_blocked' };
  }
}

const ALLOWED_TRACKING_KEYS = new Set([
  'gclid',
  'gbraid',
  'wbraid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'sck',
  'ga_client_id',
  'ga_session_id'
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
    if (trimmed && !target.searchParams.has(key)) {
      target.searchParams.set(key, trimmed);
    }
  }
  return target.toString();
}

function buildDynamicOfferMetadata(quote) {
  const labels = quote.items.map((item) => item.nome.replace(/\s+IR$/i, ''));
  const summary = labels.join(' + ');
  const name = `Kit Personalizado TB-BASS IR (${quote.count} IRs - ${quote.discountPercent}% OFF): ${summary}`.slice(0, 255);
  return {
    parentProductId: getCartParentProductId(),
    name,
    price: quote.finalTotal
  };
}

export async function createCartCheckoutHandler(req, deps = {}) {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await req.json();
  } catch (_err) {
    return jsonResponse({ error: 'JSON inválido' }, 400);
  }

  let quote;
  try {
    quote = resolveServerCartQuote(body?.irIds, { now: deps.now });
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  if (quote.mode === 'single') {
    return jsonResponse({
      mode: quote.mode,
      cached: true,
      discountPercent: quote.discountPercent,
      total: quote.finalTotal,
      checkoutUrl: appendTrackingParams(quote.directCheckoutUrl, body?.tracking)
    }, 200);
  }

  const ownershipResult = await runWithOwnershipGate({
    deps,
    market: 'brl',
    opId: deps.opId || `checkout-brl-${crypto.randomUUID()}`,
    fn: async (ownerCtx = {}) => {
      const epoch = Number.isSafeInteger(ownerCtx?.epoch)
        ? ownerCtx.epoch
        : (Number.isSafeInteger(deps.epoch) ? deps.epoch : null);
      const resolvedMode = ownerCtx?.mode ?? (deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy'));
      const activeBackend = ownerCtx?.backend ?? deps.backend ?? resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
      const hasInjectedSqlMocks = Boolean(
        deps.getSql || deps.ensureSchema || deps.findCached || deps.saveCached || deps.checkRateLimit
      );
      const getSql = deps.getSql || getSqlClient;
      const ensureSchema = deps.ensureSchema || ensureCartSchema;
      const findCached = deps.findCached || findCachedCheckout;
      const saveCached = deps.saveCached || saveCachedCheckout;
      const getToken = deps.getAccessToken || getCaktoAccessToken;
      const createOffer = deps.createOffer || deps.createProduct || createCaktoDynamicOffer;
      const syncWebhook = deps.syncWebhook || syncProductToWebhook;
      const webhookId = deps.webhookId || getEnv('CAKTO_WEBHOOK_ID', '88233');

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
        console.error('[create-cart-checkout] pre-effect db error:', errorCode);
        return jsonResponse({
          ok: false,
          error: rpcMissing ? 'Oracle RPC not configured' : 'Serviço temporariamente indisponível',
          errorCode,
          failureKind: rpcMissing ? 'rpc_not_configured' : (Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable'),
          noSideEffect: true
        }, 503);
      }
      if (cached?.checkout_url) {
        return jsonResponse({
          mode: 'dynamic',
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
              bucket: 'checkout-brl',
              ip: extractClientIp(req),
              failClosed: false
            })
          : await evaluateCheckoutRateLimit(req, sql, 'checkout-brl', deps.checkRateLimit);
      } catch (err) {
        const errorCode = safeDbErrorTag(err);
        console.error('[create-cart-checkout] rate limit error:', errorCode);
        return jsonResponse({
          ok: false,
          error: 'Serviço temporariamente indisponível',
          errorCode,
          failureKind: Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable',
          noSideEffect: true
        }, 503);
      }
      if (!rlResult.allowed) {
        return new Response(JSON.stringify({ error: 'Muitas tentativas de checkout. Tente novamente em alguns minutos.' }), {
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
        meta = buildDynamicOfferMetadata(quote);
      } catch (err) {
        const errorCode = safeCaktoErrorCode(err);
        console.error('[create-cart-checkout] pre-effect oauth error:', errorCode);
        return jsonResponse({
          ok: false,
          error: 'Falha ao autenticar no provedor de pagamento',
          errorCode,
          failureKind: 'cakto_error',
          noSideEffect: true
        }, 503);
      }
      const created = await createOffer(token, meta);
      const syncKey = `${webhookId}:${created.productId}`;
      if (deps.syncWebhook || !syncedWebhookProducts.has(syncKey)) {
        await syncWebhook(token, webhookId, created.productId);
        if (!deps.syncWebhook) {
          syncedWebhookProducts.add(syncKey);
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
    return await createCartCheckoutHandler(req);
  } catch (err) {
    console.error('[create-cart-checkout]', err?.message || err);
    return jsonResponse({ error: 'Erro interno ao gerar checkout' }, 500);
  }
}
