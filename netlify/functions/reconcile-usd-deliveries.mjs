import { runWhenBackendActive } from './lib/backend-ownership.mjs';
import { runGatedReconciliation, peekDeliveryWake } from './lib/delivery-wake-gate.mjs';
import { nextUsdDeliveryDue } from './lib/delivery-next-due.mjs';
import { getEnv, getSqlClient, ensureCartSchema } from './lib/db.mjs';
import { resolveDatabaseBackend } from './lib/oracle-local-sql.mjs';
import {
  isRpcNotConfiguredError,
  resolveDeliveryAdapter
} from './lib/delivery-backend-adapter.mjs';
import {
  clearUsdCaktoTokenCache,
  getUsdCaktoAccessToken,
  checkUsdMemberEnrollment,
  checkUsdMemberInvitation,
  importUsdMemberEmail
} from './lib/usd-cakto-client.mjs';
import {
  DEFAULT_RECONCILE_LEASE_SECONDS,
  safeDbErrorTag,
  ensureUsdDeliverySchema,
  claimDueJobsForReconcile,
  checkpointAreasState,
  saveJobOutcome,
  mirrorLegacyOrderSummary
} from './lib/usd-delivery-store.mjs';
import {
  buildTokenFailureOutcome,
  computeErrorBackoffSeconds,
  executeDeliveryJob,
  sanitizeErrorCode
} from './lib/usd-delivery-engine.mjs';

export const config = {
  schedule: '*/5 * * * *'
};

const DEFAULT_RECONCILE_DEADLINE_MS = 22_000;
const DEFAULT_BATCH_LIMIT = 10;
const DEFAULT_RECONCILE_HTTP_TIMEOUT_MS = 5000;
const MIN_JOB_BUDGET_MS = 1500;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function deferJobForNextTick(saveOutcome, sql, job, nowMs, reason = 'deferred_reconcile_deadline') {
  const resumableStatus = ['pending_retry', 'invited_pending', 'partial_error', 'failed'].includes(job.prevStatus)
    ? job.prevStatus
    : 'pending_retry';
  const retryMs = reason === 'deferred_token_unauthorized'
    ? nowMs + computeErrorBackoffSeconds(Math.max(1, Number(job.attemptCount || 0) + 1)) * 1000
    : nowMs;
  return saveOutcome(sql, {
    orderId: job.orderId,
    leaseToken: job.leaseToken,
    areasState: job.areasState || [],
    overallStatus: resumableStatus,
    attemptCount: Number(job.attemptCount || 0),
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: new Date(retryMs).toISOString(),
    lastError: reason
  });
}

export async function reconcileUsdDeliveries(deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const deadlineAt = Date.now() + (Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : DEFAULT_RECONCILE_DEADLINE_MS);
  const httpTimeoutMs = Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_RECONCILE_HTTP_TIMEOUT_MS;
  const batchLimit = Number.isFinite(deps.batchLimit) ? deps.batchLimit : DEFAULT_BATCH_LIMIT;
  const leaseSeconds = Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_RECONCILE_LEASE_SECONDS;
  const epoch = Number.isSafeInteger(deps.epoch) ? deps.epoch : null;
  const assertStillOwner = typeof deps.assertStillOwner === 'function' ? deps.assertStillOwner : null;
  const forcePreflight = Boolean(deps.forcePreflight || (epoch != null && epoch > 1));

  const getSql = deps.getSql || getSqlClient;
  const hasInjectedSqlMocks = Boolean(
    deps.getSql || deps.ensureSchema || deps.claimDueJobs
    || deps.checkpointAreas || deps.saveOutcome || deps.mirrorLegacy
  );
  const resolvedMode = deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy');

  let adapter = null;
  let sql;
  let jobs;
  try {
    const resolvedBackend = deps.backend !== undefined
      ? deps.backend
      : resolveDatabaseBackend(getEnv('TB_SQL_BACKEND', ''));
    adapter = resolveDeliveryAdapter({
      deps,
      mode: resolvedMode,
      backend: resolvedBackend,
      epoch,
      hasInjectedSqlMocks,
      getSql: getSqlClient
    });
    if (adapter) {
      sql = adapter;
      await adapter.ensureSchema({ market: 'usd' });
      jobs = deps.claimDueJobs
        ? await deps.claimDueJobs(sql, { limit: batchLimit, leaseSeconds })
        : await adapter.usd.claimDue({ limit: batchLimit, leaseSeconds });
    } else {
      sql = getSql();
      const ensureSchema = deps.ensureSchema || (async (s) => {
        await ensureCartSchema(s);
        await ensureUsdDeliverySchema(s);
      });
      await ensureSchema(sql);
      const claimDueJobs = deps.claimDueJobs || claimDueJobsForReconcile;
      jobs = await claimDueJobs(sql, { limit: batchLimit, leaseSeconds });
    }
  } catch (err) {
    const rpcMissing = isRpcNotConfiguredError(err);
    const errorTag = rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err);
    console.error('[reconcile-usd] pre-effect db error:', errorTag);
    return {
      ok: false,
      claimed: 0,
      saved: 0,
      fencedOut: 0,
      deferred: 0,
      errors: 0,
      results: [],
      error: errorTag,
      failureKind: rpcMissing ? 'rpc_not_configured' : 'backend_db_unavailable',
      noSideEffect: true
    };
  }

  const checkpointAreas = deps.checkpointAreas || (adapter ? ((_s, args) => adapter.usd.checkpoint(args)) : checkpointAreasState);
  const saveOutcome = deps.saveOutcome || (adapter ? ((_s, args) => adapter.usd.saveOutcome(args)) : saveJobOutcome);
  const mirrorLegacy = deps.mirrorLegacy || (adapter ? ((_s, args) => adapter.usd.mirrorLegacy(args)) : mirrorLegacyOrderSummary);
  const importEmail = deps.importEmail || ((tok, areaId, email, t) => importUsdMemberEmail(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkEnrollment = deps.checkEnrollment || ((tok, areaId, email, t) => checkUsdMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkInvitation = deps.checkInvitation || ((tok, areaId, email, t, now) => checkUsdMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t, nowMs: now }));
  const clearToken = deps.clearTokenCache || (() => clearUsdCaktoTokenCache());
  const getToken = deps.getAccessToken || ((t) => getUsdCaktoAccessToken(fetch, {
    clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
    clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', ''),
    timeoutMs: t
  }));

  if (!jobs || jobs.length === 0) {
    return { ok: true, claimed: 0, saved: 0, fencedOut: 0, deferred: 0, errors: 0, results: [] };
  }

  let sawUncertain = false;
  let uncertainReason = null;

  let token;
  try {
    const tokenBudget = Math.max(250, Math.min(httpTimeoutMs, deadlineAt - Date.now() - 250));
    token = await getToken(tokenBudget);
  } catch (err) {
    const code = sanitizeErrorCode(err);
    let saved = 0;
    let fencedOut = 0;
    for (const job of jobs) {
      const outcome = buildTokenFailureOutcome(job, code, nowMs, err?.retryAfterSeconds);
      const res = await saveOutcome(sql, outcome).catch((saveErr) => {
        const tag = safeDbErrorTag(saveErr);
        if (saveErr?.uncertain === true) {
          sawUncertain = true;
          uncertainReason = uncertainReason || tag;
        }
        console.error('[reconcile-usd] save token fail error:', job.orderId, tag);
        return { saved: false, fencedOut: false };
      });
      if (res?.saved) {
        saved += 1;
        await mirrorLegacy(sql, {
          orderId: job.orderId,
          customerEmail: job.customerEmail,
          caktoProductId: job.caktoProductId,
          itemIds: job.itemIds,
          outcome
        }).catch((mErr) => {
          console.error('[reconcile-usd] mirrorLegacy failed:', job.orderId, safeDbErrorTag(mErr));
        });
      } else if (res?.fencedOut) {
        fencedOut += 1;
      }
    }
    return {
      ok: false,
      error: code,
      failureKind: 'cakto_error',
      backendHealthy: true,
      ...(sawUncertain ? { uncertain: true, uncertainReason } : {}),
      claimed: jobs.length,
      saved,
      fencedOut,
      deferred: 0,
      errors: 0,
      results: []
    };
  }

  let saved = 0;
  let fencedOut = 0;
  let deferred = 0;
  let errors = 0;
  let tokenRefreshed = false;
  let abortRestUnauthorized = false;
  const results = [];

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    if (abortRestUnauthorized || deadlineAt - Date.now() < MIN_JOB_BUDGET_MS) {
      const reason = abortRestUnauthorized ? 'deferred_token_unauthorized' : 'deferred_reconcile_deadline';
      const remainingJobs = jobs.slice(i);
      const deferResults = await Promise.allSettled(
        remainingJobs.map((remJob) => deferJobForNextTick(saveOutcome, sql, remJob, nowMs, reason))
      );
      deferResults.forEach((d, idx) => {
        if (d.status === 'fulfilled' && d.value?.saved) {
          deferred += 1;
        } else if (d.status === 'fulfilled' && d.value?.fencedOut) {
          fencedOut += 1;
        } else {
          errors += 1;
          const tag = d.status === 'rejected' ? safeDbErrorTag(d.reason) : 'save_not_applied';
          if (d.status === 'rejected' && d.reason?.uncertain === true) {
            sawUncertain = true;
            uncertainReason = uncertainReason || tag;
          }
          console.error('[reconcile-usd] defer failed:', remainingJobs[idx].orderId, tag);
        }
      });
      break;
    }

    try {
      const execOutcome = await executeDeliveryJob({
        job,
        token,
        deadlineAt,
        httpTimeoutMs,
        nowMs,
        forcePreflight: Boolean(forcePreflight || job.prevStatus === 'processing'),
        assertStillOwner,
        checkpointAreas: (areasState) => checkpointAreas(sql, {
          orderId: job.orderId,
          leaseToken: job.leaseToken,
          areasState
        }),
        importEmail,
        checkEnrollment,
        checkInvitation,
        onUnauthorized: clearToken
      });

      if (execOutcome.sawUnauthorized) {
        if (!tokenRefreshed && deadlineAt - Date.now() >= MIN_JOB_BUDGET_MS) {
          tokenRefreshed = true;
          try {
            token = await getToken(Math.max(250, Math.min(httpTimeoutMs, deadlineAt - Date.now() - 250)));
          } catch (_refreshErr) {
            abortRestUnauthorized = true;
          }
        } else {
          abortRestUnauthorized = true;
        }
      }

      if (execOutcome.fencedOut) {
        fencedOut += 1;
        results.push({ orderId: job.orderId, fencedOut: true });
        continue;
      }

      const savePayload = {
        orderId: job.orderId,
        leaseToken: job.leaseToken,
        areasState: execOutcome.areasState,
        overallStatus: execOutcome.overallStatus,
        attemptCount: execOutcome.attemptCount,
        pollCount: execOutcome.pollCount,
        nextRetryAt: execOutcome.nextRetryAt,
        lastError: execOutcome.lastError,
        summary: execOutcome.summary
      };
      const saveRes = await saveOutcome(sql, savePayload);
      if (!saveRes?.saved) {
        if (saveRes?.fencedOut) fencedOut += 1;
        results.push({ orderId: job.orderId, status: execOutcome.overallStatus, fencedOut: Boolean(saveRes?.fencedOut) });
        continue;
      }
      saved += 1;
      await mirrorLegacy(sql, {
        orderId: job.orderId,
        customerEmail: job.customerEmail,
        caktoProductId: job.caktoProductId,
        itemIds: job.itemIds,
        outcome: execOutcome
      }).catch((err) => {
        console.error('[reconcile-usd] mirrorLegacy failed:', job.orderId, safeDbErrorTag(err));
      });
      results.push({ orderId: job.orderId, status: execOutcome.overallStatus, nextRetryAt: execOutcome.nextRetryAt });
    } catch (err) {
      errors += 1;
      const tag = safeDbErrorTag(err);
      if (err?.uncertain === true) {
        sawUncertain = true;
        uncertainReason = uncertainReason || tag;
      }
      console.error('[reconcile-usd] job failed:', job.orderId, tag);
      results.push({ orderId: job.orderId, error: 'reconcile_job_failed' });
    }
  }

  return {
    ok: errors === 0 && !abortRestUnauthorized,
    ...(abortRestUnauthorized ? { failureKind: 'cakto_error', backendHealthy: true, error: 'cakto_http_401' } : {}),
    ...(sawUncertain ? { uncertain: true, uncertainReason } : {}),
    claimed: jobs.length,
    saved,
    fencedOut,
    deferred,
    errors,
    results
  };
}

export async function handleReconcileUsd(deps = {}) {
  try {
    const report = await runWhenBackendActive({
      market: 'usd',
      mode: deps.routingMode,
      backend: deps.backend,
      readOwnership: deps.readOwnership,
      store: deps.ownershipStore,
      opId: deps.opId,
      now: deps.now,
      shouldAcquire: async ({ epoch, backend }) => (
        await peekDeliveryWake('usd', { store: deps.wakeStore, nowMs: deps.nowMs, backend, epoch })
      ).shouldWake,
      run: async (ownerCtx) => {
        const epoch = Number.isSafeInteger(ownerCtx?.epoch) ? ownerCtx.epoch : null;
        const backend = ownerCtx?.backend ?? deps.backend;
        const mode = ownerCtx?.mode ?? (deps.routingMode ?? (getEnv('TB_ROUTING_MODE', 'legacy') || 'legacy'));
        const assertStillOwner = typeof ownerCtx?.assertStillOwner === 'function' ? ownerCtx.assertStillOwner : null;
        const forcePreflight = epoch != null && epoch > 1;
        let adapter = null;
        try {
          adapter = resolveDeliveryAdapter({
            deps,
            mode,
            backend,
            epoch,
            hasInjectedSqlMocks: Boolean(
              deps.getSql || deps.ensureSchema || deps.claimDueJobs
              || deps.checkpointAreas || deps.saveOutcome || deps.mirrorLegacy
            ),
            getSql: getSqlClient
          });
        } catch (err) {
          const rpcMissing = isRpcNotConfiguredError(err);
          return {
            ok: false,
            claimed: 0,
            saved: 0,
            fencedOut: 0,
            deferred: 0,
            errors: 0,
            results: [],
            error: rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err),
            failureKind: rpcMissing ? 'rpc_not_configured' : 'backend_db_unavailable',
            noSideEffect: true
          };
        }
        return runGatedReconciliation({
          market: 'usd',
          epoch,
          backend,
          store: deps.wakeStore,
          nowMs: deps.nowMs,
          run: () => reconcileUsdDeliveries({
            ...deps,
            routingMode: mode,
            backend,
            epoch,
            assertStillOwner,
            forcePreflight,
            ...(adapter ? { adapter } : {})
          }),
          nextDue: () => (adapter ? adapter.usd.nextDue() : nextUsdDeliveryDue((deps.getSql || getSqlClient)()))
        });
      }
    });
    const status = report.ok ? 200 : (report.failureKind === 'rpc_not_configured' || report.failureKind === 'ownership_blocked' ? 503 : 500);
    return json(report, status);
  } catch (err) {
    console.error('[reconcile-usd] fatal error:', safeDbErrorTag(err));
    return json({ ok: false, error: 'Reconciliation failed' }, 500);
  }
}

export default async function handler() {
  return handleReconcileUsd();
}
