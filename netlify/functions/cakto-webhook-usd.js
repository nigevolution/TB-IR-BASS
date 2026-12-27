import crypto from 'node:crypto';
import { markDeliveryWake } from './lib/delivery-wake-gate.mjs';
import { resolveDatabaseBackend } from './lib/oracle-local-sql.mjs';
import {
  isRpcNotConfiguredError,
  resolveDeliveryAdapter
} from './lib/delivery-backend-adapter.mjs';
import { verifyCaktoWebhookOrigin } from './lib/cakto-webhook-processor.mjs';
import {
  resolveUsdIrIdsFromOfferName,
  resolveUsdMemberAreasForIrIds
} from './lib/cart-catalog-usd.mjs';
import {
  getEnv,
  getSqlClient,
  ensureCartSchema,
  findOrderItemsByOfferId
} from './lib/db.mjs';
import {
  clearUsdCaktoTokenCache,
  getUsdCaktoAccessToken,
  checkUsdMemberEnrollment,
  checkUsdMemberInvitation,
  importUsdMemberEmail
} from './lib/usd-cakto-client.mjs';
import {
  DEFAULT_WEBHOOK_LEASE_SECONDS,
  safeDbErrorTag,
  ensureUsdDeliverySchema,
  claimJobForWebhook,
  checkpointAreasState,
  saveJobOutcome,
  mirrorLegacyOrderSummary
} from './lib/usd-delivery-store.mjs';
import {
  buildTokenFailureOutcome,
  executeDeliveryJob,
  sanitizeErrorCode,
  summarizeAreasState
} from './lib/usd-delivery-engine.mjs';

const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS = 3500;
const MIN_PROCESS_BUDGET_MS = 500;
const ORDER_ID_PREFIX_RE = /^(usd|brl):/i;

async function runWithOwnershipGate({ deps, market, opId, fn }) {
  const mode = deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy');
  let backend;
  try {
    backend = deps.backend ?? resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
  } catch (err) {
    console.error('[cakto-webhook-usd] invalid database backend:', safeDbErrorTag(err));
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
    console.error('[cakto-webhook-usd] ownership controller unavailable:', safeDbErrorTag(err));
    return { admitted: false, skipped: 'ownership_unavailable', statusCode: 503, failureKind: 'ownership_blocked' };
  }
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function normalizeEntries(rawData) {
  if (Array.isArray(rawData)) return rawData;
  if (rawData && typeof rawData === 'object') return [rawData];
  return [];
}

async function resolveAreasForOrder(data, ctx) {
  const offerId = String(data?.offer?.id || '').trim();
  const offerName = String(data?.offer?.name || data?.product?.name || '').trim();
  let irIds = [];
  let lookupError = false;
  let lookupErrorCode = null;
  let lookupNoSideEffect = false;
  let lookupStatus = 0;

  if (offerId) {
    try {
      const cachedItems = await ctx.findByOffer(ctx.sql, offerId);
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        irIds = cachedItems;
      }
    } catch (err) {
      lookupError = true;
      lookupErrorCode = safeDbErrorTag(err);
      lookupNoSideEffect = err?.noSideEffect === true;
      lookupStatus = Number(err?.status || 0);
      console.error('[cakto-webhook-usd] findByOffer failed:', lookupErrorCode);
    }
  }

  let areas = resolveUsdMemberAreasForIrIds(irIds);
  if (areas.length === 0 && !lookupNoSideEffect) {
    const fallbackIrIds = resolveUsdIrIdsFromOfferName(offerName);
    const fallbackAreas = resolveUsdMemberAreasForIrIds(fallbackIrIds);
    if (fallbackAreas.length > 0) {
      irIds = fallbackIrIds;
      areas = fallbackAreas;
      if (lookupError) {
        console.warn('[cakto-webhook-usd] findByOffer fallback_used:', lookupErrorCode);
      }
    }
  }
  return { irIds, areas, lookupError, lookupErrorCode, lookupNoSideEffect, lookupStatus };
}

function buildOrderHttpResponse(orderId, execOutcome) {
  const { summary, overallStatus, areasState, nextRetryAt } = execOutcome;
  const isRetryableFailure = overallStatus === 'failed'
    || overallStatus === 'partial_error'
    || overallStatus === 'exhausted';
  return {
    httpStatus: isRetryableFailure ? 500 : 200,
    body: {
      ok: !isRetryableFailure,
      status: overallStatus,
      orderId,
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

async function persistAndMirrorOutcome(ctx, { orderId, email, productId, irIds, job, outcome }) {
  const saveRes = await ctx.saveOutcome(ctx.sql, {
    orderId,
    leaseToken: job.leaseToken,
    areasState: outcome.areasState,
    overallStatus: outcome.overallStatus,
    attemptCount: outcome.attemptCount,
    pollCount: outcome.pollCount,
    nextRetryAt: outcome.nextRetryAt,
    lastError: outcome.lastError
  });
  if (!saveRes?.saved) {
    return saveRes;
  }
  await ctx.mirrorLegacy(ctx.sql, {
    orderId,
    customerEmail: email,
    caktoProductId: productId,
    itemIds: irIds,
    outcome
  }).catch((err) => {
    console.error('[cakto-webhook-usd] mirrorLegacy failed:', orderId, safeDbErrorTag(err));
  });
  return saveRes;
}

/**
 * Phase 1: validates and durably persists an order into usd_delivery_jobs
 * without deadline short-circuiting or heavy external Cakto HTTP calls.
 */
async function ingestWebhookOrderEntry(data, ctx, seenIds) {
  const orderId = String(data?.id || '').trim();
  const email = String(data?.customer?.email || '').trim().toLowerCase();
  const rawStatus = data?.status !== undefined && data?.status !== null
    ? String(data.status).trim().toLowerCase()
    : '';

  if (ORDER_ID_PREFIX_RE.test(orderId)) {
    return { done: true, outcome: { httpStatus: 400, body: { ok: false, error: 'invalid_order_id_prefix', orderId } } };
  }
  if (rawStatus && rawStatus !== 'paid') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: 'order_not_paid', orderId } } };
  }
  if (!orderId || !email) {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: 'missing_order_or_email' } } };
  }
  if (seenIds.has(orderId)) {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, duplicateInBatch: true, orderId } } };
  }
  seenIds.add(orderId);

  const { irIds, areas, lookupError, lookupErrorCode, lookupNoSideEffect, lookupStatus } = await resolveAreasForOrder(data, ctx);
  if (areas.length === 0) {
    if (lookupError) {
      if (lookupNoSideEffect) {
        return {
          done: true,
          outcome: {
            httpStatus: 503,
            body: {
              ok: false,
              error: 'Offer lookup rejected',
              errorCode: lookupErrorCode,
              failureKind: lookupStatus === 409 ? 'ownership_blocked' : 'backend_db_unavailable',
              noSideEffect: true,
              orderId,
              errorCount: 1
            }
          }
        };
      }
      return {
        done: true,
        outcome: {
          httpStatus: 500,
          body: { ok: false, error: 'Offer lookup failed', errorCode: lookupErrorCode, orderId, errorCount: 1 }
        }
      };
    }
    const reason = irIds.length === 0 ? 'no_matching_usd_bundle_items' : 'no_matching_usd_member_areas';
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, skipped: reason, orderId } } };
  }

  const claimKey = `usd:${orderId}`;
  const productId = String(data?.product?.id || '');
  let claim;
  try {
    claim = await ctx.claimJob(ctx.sql, {
      orderId: claimKey,
      customerEmail: email,
      caktoProductId: productId,
      itemIds: irIds,
      areas,
      leaseSeconds: ctx.leaseSeconds,
      nowIso: new Date(ctx.nowMs).toISOString()
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] claim failed:', errorCode);
    if (err?.noSideEffect === true) {
      return {
        done: true,
        outcome: {
          httpStatus: 503,
          body: { ok: false, error: 'Order claim rejected', errorCode, failureKind: Number(err?.status) === 409 ? 'ownership_blocked' : 'backend_db_unavailable', noSideEffect: true, orderId, errorCount: 1 }
        }
      };
    }
    return {
      done: true,
      outcome: {
        httpStatus: 500,
        ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
        body: { ok: false, error: 'Order claim failed', errorCode, orderId, errorCount: 1 }
      }
    };
  }

  if (claim.action === 'duplicate') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, duplicate: true, orderId } } };
  }
  if (claim.action === 'terminal') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, terminal: true, status: claim.status, orderId } } };
  }
  if (claim.action === 'in_progress') {
    return { done: true, outcome: { httpStatus: 200, body: { ok: true, inProgress: true, orderId } } };
  }

  return {
    done: false,
    item: { orderId, claimKey, email, productId, irIds, job: claim.job }
  };
}

async function deferClaimedWebhookJob(ctx, item, reason = 'deferred_webhook_deadline') {
  const { orderId, claimKey, email, productId, irIds, job } = item;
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
    summary: summarizeAreasState(areasState)
  };

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, { orderId: claimKey, email, productId, irIds, job, outcome });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] defer failed:', claimKey, errorCode);
    return {
      httpStatus: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      body: {
        ok: false,
        error: 'Order defer failed',
        errorCode,
        persisted: true,
        status: resumableStatus,
        orderId,
        errorCount: 1
      }
    };
  }
  if (!saveRes?.saved) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }
  return {
    httpStatus: 202,
    body: {
      ok: true,
      queued: true,
      status: resumableStatus,
      orderId,
      nextRetryAt
    }
  };
}

/**
 * Phase 2: executes an already-claimed durable job within the remaining request budget.
 */
async function executeClaimedWebhookJob(ctx, item) {
  const { orderId, claimKey, email, productId, irIds, job } = item;
  if ((ctx.deadlineAt - Date.now()) < MIN_PROCESS_BUDGET_MS) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  const remainingForToken = ctx.deadlineAt - Date.now() - 250;
  if (remainingForToken < 250) {
    return deferClaimedWebhookJob(ctx, item, 'deferred_webhook_deadline');
  }

  let token;
  try {
    token = await ctx.getToken(Math.min(ctx.httpTimeoutMs, remainingForToken));
  } catch (err) {
    const code = sanitizeErrorCode(err);
    const tokenOutcome = buildTokenFailureOutcome(job, code, ctx.nowMs, err?.retryAfterSeconds);
    const saveRes = await persistAndMirrorOutcome(ctx, { orderId: claimKey, email, productId, irIds, job, outcome: tokenOutcome })
      .catch((saveErr) => {
        const saveTag = safeDbErrorTag(saveErr);
        console.error('[cakto-webhook-usd] save token fail:', claimKey, saveTag);
        return { saved: false, fencedOut: false, uncertain: saveErr?.uncertain === true, uncertainReason: saveTag };
      });
    if (saveRes?.uncertain) {
      return {
        httpStatus: 503,
        uncertain: true,
        uncertainReason: saveRes.uncertainReason,
        body: { error: 'Enrollment persistence uncertain', orderId, errorCount: 1 }
      };
    }
    console.error('[cakto-webhook-usd] token failed:', orderId, code);
    return {
      httpStatus: 500,
      body: { error: 'Enrollment failed', failureKind: 'cakto_error', status: tokenOutcome.overallStatus, orderId, nextRetryAt: tokenOutcome.nextRetryAt, errorCount: 1 }
    };
  }

  let execOutcome;
  try {
    execOutcome = await executeDeliveryJob({
      job,
      token,
      deadlineAt: ctx.deadlineAt,
      httpTimeoutMs: ctx.httpTimeoutMs,
      nowMs: ctx.nowMs,
      forcePreflight: Boolean(ctx.forcePreflight || job.prevStatus === 'processing'),
      assertStillOwner: ctx.assertStillOwner,
      checkpointAreas: (areasState) => ctx.checkpointAreas(ctx.sql, {
        orderId: claimKey,
        leaseToken: job.leaseToken,
        areasState
      }),
      importEmail: ctx.importEmail,
      checkEnrollment: ctx.checkEnrollment,
      checkInvitation: ctx.checkInvitation,
      onUnauthorized: () => clearUsdCaktoTokenCache()
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] execute failed:', orderId, errorCode);
    return {
      httpStatus: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      body: { error: 'Enrollment failed', orderId, errorCount: 1 }
    };
  }

  if (execOutcome.fencedOut) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }

  let saveRes;
  try {
    saveRes = await persistAndMirrorOutcome(ctx, {
      orderId: claimKey,
      email,
      productId,
      irIds,
      job,
      outcome: execOutcome
    });
  } catch (err) {
    const errorCode = safeDbErrorTag(err);
    console.error('[cakto-webhook-usd] saveOutcome failed:', claimKey, errorCode);
    return {
      httpStatus: 500,
      ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
      body: { error: 'Enrollment persistence failed', orderId, errorCount: 1 }
    };
  }

  if (!saveRes?.saved) {
    return { httpStatus: 200, body: { ok: true, inProgress: true, fencedOut: true, orderId } };
  }

  return buildOrderHttpResponse(orderId, execOutcome);
}

export async function processUsdWebhookRequest(req, deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const requestDeadlineMs = Number.isFinite(deps.requestDeadlineMs)
    ? deps.requestDeadlineMs
    : DEFAULT_REQUEST_DEADLINE_MS;
  const deadlineAt = Date.now() + requestDeadlineMs;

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

  const entries = normalizeEntries(payload?.data);
  if (entries.length === 0) {
    return json({ ok: true, skipped: 'empty_data' }, 200);
  }

  const ownershipResult = await runWithOwnershipGate({
    deps,
    market: 'usd',
    opId: deps.opId || `usd-wh-${crypto.randomUUID()}`,
    fn: async (ownerCtx = {}) => {
      const epoch = Number.isSafeInteger(ownerCtx?.epoch)
        ? ownerCtx.epoch
        : (Number.isSafeInteger(deps.epoch) ? deps.epoch : null);
      const activeBackend = ownerCtx?.backend ?? deps.backend;
      const assertStillOwner = typeof ownerCtx?.assertStillOwner === 'function'
        ? ownerCtx.assertStillOwner
        : (deps.assertStillOwner || null);
      const forcePreflight = Boolean(deps.forcePreflight || (epoch != null && epoch > 1));

      // Wake is sent only after the purchase webhook has been authenticated.
      if (deps.markWake) {
        if (epoch !== null || activeBackend !== undefined) {
          await deps.markWake({ epoch, backend: activeBackend });
        } else {
          await deps.markWake();
        }
      }
      const hasInjectedSqlMocks = Boolean(
        deps.getSql || deps.ensureSchema || deps.findByOffer
        || deps.claimJob || deps.checkpointAreas || deps.saveOutcome || deps.mirrorLegacy
      );
      const resolvedMode = ownerCtx?.mode ?? (deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy'));

      let adapter = null;
      let sql;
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
          await adapter.ensureSchema({ market: 'usd' });
        } else {
          sql = (deps.getSql || getSqlClient)();
          const ensureSchema = deps.ensureSchema || (async (s) => {
            await ensureCartSchema(s);
            await ensureUsdDeliverySchema(s);
          });
          await ensureSchema(sql);
        }
      } catch (err) {
        const rpcMissing = isRpcNotConfiguredError(err);
        const errorCode = rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err);
        console.error('[cakto-webhook-usd] database init failed:', errorCode);
        return json({
          ok: false,
          error: rpcMissing ? 'Oracle RPC not configured' : 'Database unavailable',
          errorCode,
          failureKind: rpcMissing ? 'rpc_not_configured' : 'backend_db_unavailable',
          ...(rpcMissing || err?.noSideEffect === true ? { noSideEffect: true } : {})
        }, rpcMissing || err?.noSideEffect === true ? 503 : 500);
      }

      const ctx = {
        sql,
        nowMs,
        deadlineAt,
        epoch,
        backend: activeBackend,
        assertStillOwner,
        forcePreflight,
        leaseSeconds: Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_WEBHOOK_LEASE_SECONDS,
        httpTimeoutMs: Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_WEBHOOK_HTTP_TIMEOUT_MS,
        findByOffer: deps.findByOffer || (adapter ? ((_s, id) => adapter.usd.resolveOffer(id)) : findOrderItemsByOfferId),
        claimJob: deps.claimJob || (adapter ? ((_s, args) => adapter.usd.claim(args)) : claimJobForWebhook),
        checkpointAreas: deps.checkpointAreas || (adapter ? ((_s, args) => adapter.usd.checkpoint(args)) : checkpointAreasState),
        saveOutcome: deps.saveOutcome || (adapter ? ((_s, args) => adapter.usd.saveOutcome(args)) : saveJobOutcome),
        mirrorLegacy: deps.mirrorLegacy || (adapter ? ((_s, args) => adapter.usd.mirrorLegacy(args)) : mirrorLegacyOrderSummary),
        importEmail: deps.importEmail || ((tok, areaId, email, t) => importUsdMemberEmail(tok, areaId, email, fetch, { timeoutMs: t })),
        checkEnrollment: deps.checkEnrollment || ((tok, areaId, email, t) => checkUsdMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t })),
        checkInvitation: deps.checkInvitation || ((tok, areaId, email, t, now) => checkUsdMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t, nowMs: now })),
        getToken: deps.getAccessToken || ((t) => getUsdCaktoAccessToken(fetch, {
          clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
          clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', ''),
          timeoutMs: t
        }))
      };

      // Phase 1: durably ingest ALL valid entries before any heavy Cakto processing.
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
          console.error('[cakto-webhook-usd] batch ingest failed:', id, errorCode);
          outcomes[i] = {
            httpStatus: 500,
            ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
            body: { ok: false, error: 'Order ingestion failed', errorCode, orderId: id || null, errorCount: 1 }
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
          console.error('[cakto-webhook-usd] batch execute failed:', item.orderId, errorCode);
          outcomes[index] = {
            httpStatus: 500,
            ...(err?.uncertain === true ? { uncertain: true, uncertainReason: errorCode } : {}),
            body: { ok: false, error: 'Order processing failed', errorCode, orderId: item.orderId, errorCount: 1 }
          };
        }
      }

      const uncertainOutcome = outcomes.find((o) => o?.uncertain === true);
      if (uncertainOutcome) {
        return {
          uncertain: true,
          uncertainReason: uncertainOutcome.uncertainReason,
          response: json({ ok: false, skipped: 'ownership_uncertain', failureKind: 'ownership_blocked' }, 503)
        };
      }

      if (entries.length === 1) {
        return json(outcomes[0].body, outcomes[0].httpStatus);
      }

      const hasFailure = outcomes.some((o) => o.httpStatus >= 500);
      const hasQueued = outcomes.some((o) => o.httpStatus === 202);
      const enrolledCount = outcomes.reduce((acc, o) => acc + Number(o.body?.enrolledCount || 0), 0);
      const invitedCount = outcomes.reduce((acc, o) => acc + Number(o.body?.invitedCount || 0), 0);
      const queuedCount = outcomes.reduce((acc, o) => acc + (o.body?.queued ? 1 : 0), 0);
      const errorCount = outcomes.reduce((acc, o) => acc + Number(o.body?.errorCount || 0), 0);

      return json({
        ok: !hasFailure,
        batch: true,
        enrolledCount,
        invitedCount,
        queuedCount,
        errorCount,
        orders: outcomes.map((o) => o.body)
      }, hasFailure ? 500 : (hasQueued ? 202 : 200));
    }
  });

  if (!ownershipResult?.admitted) {
    return json({
      ok: false,
      skipped: ownershipResult?.skipped || 'ownership_blocked',
      failureKind: 'ownership_blocked'
    }, 503);
  }
  if (ownershipResult?.uncertain) {
    return json({
      ok: false,
      skipped: 'ownership_uncertain',
      failureKind: 'ownership_blocked'
    }, 503);
  }
  if (ownershipResult?.value?.uncertain === true) {
    return ownershipResult.value.response || json({
      ok: false,
      skipped: 'ownership_uncertain',
      failureKind: 'ownership_blocked'
    }, 503);
  }
  return ownershipResult.value;
}

export default async function handler(req) {
  return processUsdWebhookRequest(req, { markWake: (opts) => markDeliveryWake('usd', opts) });
}
