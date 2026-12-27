import crypto from 'node:crypto';
import { getEnv } from './env.mjs';
import { resolveDatabaseBackend } from './oracle-local-sql.mjs';
import { createOracleRpcClient } from './oracle-rpc-client.mjs';
import {
  claimWebhookOrder,
  ensureCartSchema,
  findCachedCheckout,
  findOrderItemsByOfferId,
  findOrderItemsByProductId,
  getSqlClient,
  markWebhookOrderResult,
  saveCachedCheckout,
  upsertBuyerDirectoryRecord
} from './db.mjs';
import {
  DEFAULT_CHECKOUT_RL_MAX_REQUESTS,
  DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
  consumeRateLimit
} from './rate-limit.mjs';
import {
  checkpointBrlAreasState,
  claimBrlJobForWebhook,
  claimDueBrlJobsForReconcile,
  ensureBrlDeliverySchema,
  getBrlJobSideEffectState,
  markBrlOrderVerifiedPaid,
  markBrlSideEffects,
  mirrorLegacyBrlOrderSummary,
  safeDbErrorTag,
  saveBrlJobOutcome,
  updateBrlJobCustomerEmail
} from './brl-delivery-store.mjs';
import {
  checkpointAreasState,
  claimDueJobsForReconcile,
  claimJobForWebhook,
  ensureUsdDeliverySchema,
  mirrorLegacyOrderSummary,
  saveJobOutcome
} from './usd-delivery-store.mjs';
import { nextBrlDeliveryDue, nextUsdDeliveryDue } from './delivery-next-due.mjs';

function makeConfigError(message) {
  const err = new Error(message);
  err.code = 'rpc_not_configured';
  err.noSideEffect = true;
  err.uncertain = false;
  return err;
}

export function isRpcNotConfiguredError(err) {
  return err?.code === 'rpc_not_configured';
}

function pickDefined(record = {}) {
  const out = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function isEpochMismatchError(err) {
  return err?.status === 409 && err?.message === 'rpc_epoch_mismatch';
}

function makeDegradedRateLimitResult({ bucket, windowSeconds, failClosed, err }) {
  const tag = safeDbErrorTag(err);
  console.error('[rate-limit]', bucket, tag);
  if (failClosed === true) {
    return { allowed: false, count: 0, retryAfterSeconds: 60, failedClosed: true, error: tag };
  }
  return { allowed: true, count: 0, retryAfterSeconds: windowSeconds, degraded: true };
}

export function createOracleRpcClientFromEnv({
  getEnvFn = getEnv,
  fetchFn = fetch,
  timeoutMs = 8500,
  allowInsecureLoopbackForTest = false
} = {}) {
  const baseUrl = String(getEnvFn('TB_ORACLE_SERVICE_URL', '') || '').trim();
  const keyId = String(getEnvFn('TB_ORACLE_RPC_KEY_ID', '') || '').trim();
  const secret = String(getEnvFn('TB_ORACLE_RPC_SECRET', '') || '').trim();
  if (!baseUrl || !keyId || !secret) {
    throw makeConfigError('Oracle RPC environment variables not configured');
  }
  try {
    return createOracleRpcClient({
      baseUrl,
      keyId,
      secret,
      fetchFn,
      timeoutMs,
      allowInsecureLoopbackForTest
    });
  } catch (err) {
    if (err && typeof err === 'object') {
      err.noSideEffect = true;
      err.uncertain = false;
    }
    throw err;
  }
}

function buildOracleRpcBrlOps(callRpc) {
  return {
    resolveOffer: async (caktoOfferId) => {
      const res = await callRpc('webhook.brl.resolveOffer', 'brl', { caktoOfferId }, 'brl-roff');
      return Array.isArray(res) ? res : [];
    },
    resolveProduct: async (caktoProductId) => {
      const res = await callRpc('webhook.brl.resolveProduct', 'brl', { caktoProductId }, 'brl-rprod');
      return Array.isArray(res) ? res : [];
    },
    claim: (args = {}) => callRpc('webhook.brl.claim', 'brl', pickDefined({
      orderId: args.orderId,
      rawOrderId: args.rawOrderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      areas: args.areas,
      orderVerifiedPaid: args.orderVerifiedPaid,
      leaseSeconds: args.leaseSeconds,
      maxAttempts: args.maxAttempts,
      maxPolls: args.maxPolls,
      nowIso: args.nowIso,
      checkLegacy: args.checkLegacy
    }), 'brl-claim'),
    checkpoint: (args = {}) => callRpc('webhook.brl.checkpoint', 'brl', {
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      areasState: args.areasState
    }, 'brl-ckpt'),
    markPaid: (args = {}) => callRpc('webhook.brl.markPaid', 'brl', {
      orderId: args.orderId,
      leaseToken: args.leaseToken
    }, 'brl-paid'),
    updateEmail: (args = {}) => callRpc('webhook.brl.updateEmail', 'brl', {
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      customerEmail: args.customerEmail
    }, 'brl-email'),
    getSideEffects: (args = {}) => callRpc('webhook.brl.getSideEffects', 'brl', {
      orderId: args.orderId,
      leaseToken: args.leaseToken
    }, 'brl-gse'),
    markSideEffects: (args = {}) => callRpc('webhook.brl.markSideEffects', 'brl', {
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      ga4Sent: Boolean(args.ga4Sent),
      ga4Skipped: Boolean(args.ga4Skipped),
      legacyLicenseSent: Boolean(args.legacyLicenseSent),
      legacyLicenseSkipped: Boolean(args.legacyLicenseSkipped)
    }, 'brl-mse'),
    saveOutcome: (args = {}) => callRpc('webhook.brl.saveOutcome', 'brl', pickDefined({
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      areasState: args.areasState,
      overallStatus: args.overallStatus,
      attemptCount: args.attemptCount,
      pollCount: args.pollCount,
      nextRetryAt: args.nextRetryAt,
      lastError: args.lastError,
      ga4Sent: args.ga4Sent,
      ga4Skipped: args.ga4Skipped,
      legacyLicenseSent: args.legacyLicenseSent,
      legacyLicenseSkipped: args.legacyLicenseSkipped,
      sideEffectsAttempts: args.sideEffectsAttempts,
      sideEffectsNextRetryAt: args.sideEffectsNextRetryAt
    }), 'brl-save'),
    mirrorLegacy: (args = {}) => callRpc('webhook.brl.mirrorLegacy', 'brl', pickDefined({
      rawOrderId: args.rawOrderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      outcome: args.outcome,
      ga4Sent: args.ga4Sent
    }), 'brl-mirror'),
    legacyClaim: async (args = {}) => {
      const res = await callRpc('webhook.brl.legacyClaim', 'brl', pickDefined({
        orderId: args.orderId,
        customerEmail: args.customerEmail,
        caktoProductId: args.caktoProductId,
        itemIds: args.itemIds
      }), 'brl-lclaim');
      return Boolean(res?.claimed);
    },
    legacyMarkResult: ({ orderId, enrollmentStatus, ga4Sent } = {}) => callRpc(
      'webhook.brl.legacyMarkResult',
      'brl',
      pickDefined({ orderId, enrollmentStatus, ga4Sent }),
      'brl-lmark'
    ),
    buyerUpsert: (args = {}) => callRpc('webhook.brl.buyerUpsert', 'brl', pickDefined({
      orderId: args.orderId,
      customerEmail: args.customerEmail,
      customerPhone: args.customerPhone,
      phoneLast8: args.phoneLast8,
      customerName: args.customerName,
      productName: args.productName,
      orderStatus: args.orderStatus
    }), 'brl-buyer'),
    claimDue: async ({ limit, leaseSeconds } = {}) => {
      const res = await callRpc('webhook.brl.claimDue', 'brl', pickDefined({ limit, leaseSeconds }), 'brl-cdue');
      return Array.isArray(res) ? res : [];
    },
    nextDue: async () => {
      const res = await callRpc('webhook.brl.nextDue', 'brl', {}, 'brl-ndue');
      return res?.nextDueMs ?? null;
    }
  };
}

function buildOracleRpcUsdOps(callRpc) {
  return {
    resolveOffer: async (caktoOfferId) => {
      const res = await callRpc('webhook.usd.resolveOffer', 'usd', { caktoOfferId }, 'usd-roff');
      return Array.isArray(res) ? res : [];
    },
    claim: (args = {}) => callRpc('webhook.usd.claim', 'usd', pickDefined({
      orderId: args.orderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      areas: args.areas,
      leaseSeconds: args.leaseSeconds,
      maxAttempts: args.maxAttempts,
      maxPolls: args.maxPolls,
      nowIso: args.nowIso,
      checkLegacy: args.checkLegacy
    }), 'usd-claim'),
    checkpoint: (args = {}) => callRpc('webhook.usd.checkpoint', 'usd', {
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      areasState: args.areasState
    }, 'usd-ckpt'),
    saveOutcome: (args = {}) => callRpc('webhook.usd.saveOutcome', 'usd', pickDefined({
      orderId: args.orderId,
      leaseToken: args.leaseToken,
      areasState: args.areasState,
      overallStatus: args.overallStatus,
      attemptCount: args.attemptCount,
      pollCount: args.pollCount,
      nextRetryAt: args.nextRetryAt,
      lastError: args.lastError
    }), 'usd-save'),
    mirrorLegacy: (args = {}) => callRpc('webhook.usd.mirrorLegacy', 'usd', pickDefined({
      orderId: args.orderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      outcome: args.outcome
    }), 'usd-mirror'),
    claimDue: async ({ limit, leaseSeconds } = {}) => {
      const res = await callRpc('webhook.usd.claimDue', 'usd', pickDefined({ limit, leaseSeconds }), 'usd-cdue');
      return Array.isArray(res) ? res : [];
    },
    nextDue: async () => {
      const res = await callRpc('webhook.usd.nextDue', 'usd', {}, 'usd-ndue');
      return res?.nextDueMs ?? null;
    }
  };
}

function buildOracleRpcAdapter({ epoch, client }) {
  const callRpc = async (op, market, params, prefix) => {
    const requestId = `${prefix}-${crypto.randomUUID()}`;
    const res = await client.call({ op, requestId, epoch, market, params });
    return res?.result;
  };

  return {
    transport: 'oracle-rpc',
    backend: 'oracle-local',
    epoch,
    ensureSchema: async () => {},
    findCached: (cartKey, priceCents) => callRpc('cart.find', 'shared', { cartKey, priceCents }, 'cart-find'),
    saveCached: (record = {}) => callRpc('cart.save', 'shared', {
      cartKey: record.cartKey,
      priceCents: record.priceCents,
      caktoProductId: record.caktoProductId,
      caktoOfferId: record.caktoOfferId ?? null,
      checkoutUrl: record.checkoutUrl,
      itemIds: record.itemIds
    }, 'cart-save'),
    checkRateLimit: async ({
      bucket = 'checkout',
      ip = 'unknown',
      windowSeconds = DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
      maxRequests = DEFAULT_CHECKOUT_RL_MAX_REQUESTS,
      failClosed = false
    } = {}) => {
      try {
        return await callRpc('rateLimit.consume', 'shared', {
          bucket,
          ip,
          windowSeconds,
          maxRequests
        }, 'rl');
      } catch (err) {
        if (isEpochMismatchError(err) || err?.status === 401 || err?.status === 409 || err?.status === 503 || err?.uncertain === true) {
          throw err;
        }
        return makeDegradedRateLimitResult({ bucket, windowSeconds, failClosed, err });
      }
    },
    brl: buildOracleRpcBrlOps(callRpc),
    usd: buildOracleRpcUsdOps(callRpc)
  };
}

function buildNeonSqlAdapter({ epoch, sql, getSql }) {
  let activeSql = sql;
  const getActiveSql = () => {
    if (!activeSql) activeSql = getSql();
    return activeSql;
  };

  return {
    transport: 'neon-sql',
    backend: 'neon',
    epoch,
    ensureSchema: async ({ market = 'all' } = {}) => {
      const s = getActiveSql();
      await ensureCartSchema(s);
      if (market === 'brl' || market === 'all') await ensureBrlDeliverySchema(s);
      if (market === 'usd' || market === 'all') await ensureUsdDeliverySchema(s);
    },
    findCached: (cartKey, priceCents) => findCachedCheckout(getActiveSql(), cartKey, priceCents),
    saveCached: (record) => saveCachedCheckout(getActiveSql(), record),
    checkRateLimit: async ({
      bucket = 'checkout',
      ip = 'unknown',
      windowSeconds = DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
      maxRequests = DEFAULT_CHECKOUT_RL_MAX_REQUESTS,
      failClosed = false
    } = {}) => {
      const s = getActiveSql();
      if (typeof s !== 'function') {
        return { allowed: true, count: 0, retryAfterSeconds: windowSeconds };
      }
      try {
        return await consumeRateLimit(s, { bucket, ip, windowSeconds, maxRequests });
      } catch (err) {
        return makeDegradedRateLimitResult({ bucket, windowSeconds, failClosed, err });
      }
    },
    brl: {
      resolveOffer: (caktoOfferId) => findOrderItemsByOfferId(getActiveSql(), caktoOfferId),
      resolveProduct: (caktoProductId) => findOrderItemsByProductId(getActiveSql(), caktoProductId),
      claim: (args) => claimBrlJobForWebhook(getActiveSql(), args),
      checkpoint: (args) => checkpointBrlAreasState(getActiveSql(), args),
      markPaid: (args) => markBrlOrderVerifiedPaid(getActiveSql(), args),
      updateEmail: (args) => updateBrlJobCustomerEmail(getActiveSql(), args),
      getSideEffects: (args) => getBrlJobSideEffectState(getActiveSql(), args),
      markSideEffects: (args) => markBrlSideEffects(getActiveSql(), args),
      saveOutcome: (args) => saveBrlJobOutcome(getActiveSql(), args),
      mirrorLegacy: (args) => mirrorLegacyBrlOrderSummary(getActiveSql(), args),
      legacyClaim: (args) => claimWebhookOrder(getActiveSql(), args),
      legacyMarkResult: ({ orderId, enrollmentStatus, ga4Sent }) => markWebhookOrderResult(
        getActiveSql(),
        orderId,
        { enrollmentStatus, ga4Sent }
      ),
      buyerUpsert: (args) => upsertBuyerDirectoryRecord(getActiveSql(), args),
      claimDue: (args) => claimDueBrlJobsForReconcile(getActiveSql(), args),
      nextDue: () => nextBrlDeliveryDue(getActiveSql())
    },
    usd: {
      resolveOffer: (caktoOfferId) => findOrderItemsByOfferId(getActiveSql(), caktoOfferId),
      claim: (args) => claimJobForWebhook(getActiveSql(), args),
      checkpoint: (args) => checkpointAreasState(getActiveSql(), args),
      saveOutcome: (args) => saveJobOutcome(getActiveSql(), args),
      mirrorLegacy: (args) => mirrorLegacyOrderSummary(getActiveSql(), args),
      claimDue: (args) => claimDueJobsForReconcile(getActiveSql(), args),
      nextDue: () => nextUsdDeliveryDue(getActiveSql())
    }
  };
}

export function createDeliveryBackendAdapter({
  mode = getEnv('TB_ROUTING_MODE') || 'legacy',
  backend,
  epoch = null,
  rpcClient = null,
  sql = null,
  getSql = getSqlClient,
  getEnvFn = getEnv,
  fetchFn = fetch,
  timeoutMs = 4500,
  allowInsecureLoopbackForTest = false
} = {}) {
  const resolvedBackend = backend !== undefined
    ? backend
    : resolveDatabaseBackend(getEnvFn('TB_SQL_BACKEND', ''));

  if (mode === 'managed' && resolvedBackend === 'oracle-local') {
    if (!Number.isSafeInteger(epoch) || epoch <= 0 || epoch >= Number.MAX_SAFE_INTEGER) {
      const err = new Error('Invalid epoch for oracle-local RPC adapter');
      err.noSideEffect = true;
      err.uncertain = false;
      throw err;
    }
    const client = rpcClient || createOracleRpcClientFromEnv({
      getEnvFn,
      fetchFn,
      timeoutMs,
      allowInsecureLoopbackForTest
    });
    return buildOracleRpcAdapter({ epoch, client });
  }

  if ((mode === 'legacy' || mode === 'managed') && resolvedBackend === 'neon') {
    return buildNeonSqlAdapter({ epoch, sql, getSql: () => getSql({backend:'neon'}) });
  }

  const err = new Error('Invalid delivery backend routing');
  err.noSideEffect = true;
  err.uncertain = false;
  throw err;
}

export function resolveDeliveryAdapter({
  deps = {},
  mode,
  backend,
  epoch = null,
  hasInjectedSqlMocks = false,
  getSql = getSqlClient
} = {}) {
  if (deps.adapter) return deps.adapter;
  if (deps.rpcClient && backend === 'oracle-local') {
    return createDeliveryBackendAdapter({
      mode: mode || 'managed',
      backend: 'oracle-local',
      epoch,
      rpcClient: deps.rpcClient,
      allowInsecureLoopbackForTest: deps.allowInsecureLoopbackForTest
    });
  }
  if (hasInjectedSqlMocks && (deps.getSql || !(mode === 'managed' && backend === 'oracle-local'))) {
    return null;
  }
  if (mode === 'managed' && backend === 'oracle-local') {
    return createDeliveryBackendAdapter({
      mode,
      backend,
      epoch,
      rpcClient: deps.rpcClient,
      allowInsecureLoopbackForTest: deps.allowInsecureLoopbackForTest
    });
  }
  return createDeliveryBackendAdapter({
    mode,
    backend,
    epoch,
    getSql: deps.getSql || getSql
  });
}
