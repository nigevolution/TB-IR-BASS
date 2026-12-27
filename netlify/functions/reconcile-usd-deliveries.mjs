import { runGatedReconciliation } from './lib/delivery-wake-gate.mjs';
import { nextUsdDeliveryDue } from './lib/delivery-next-due.mjs';
import { getEnv, getSqlClient, ensureCartSchema } from './lib/db.mjs';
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
  return saveOutcome(sql, {
    orderId: job.orderId,
    leaseToken: job.leaseToken,
    areasState: job.areasState || [],
    overallStatus: resumableStatus,
    attemptCount: Number(job.attemptCount || 0),
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: new Date(nowMs).toISOString(),
    lastError: reason
  });
}

export async function reconcileUsdDeliveries(deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const deadlineAt = Date.now() + (Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : DEFAULT_RECONCILE_DEADLINE_MS);
  const httpTimeoutMs = Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_RECONCILE_HTTP_TIMEOUT_MS;
  const batchLimit = Number.isFinite(deps.batchLimit) ? deps.batchLimit : DEFAULT_BATCH_LIMIT;
  const leaseSeconds = Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_RECONCILE_LEASE_SECONDS;

  const getSql = deps.getSql || getSqlClient;
  const ensureSchema = deps.ensureSchema || (async (s) => {
    await ensureCartSchema(s);
    await ensureUsdDeliverySchema(s);
  });
  const claimDueJobs = deps.claimDueJobs || claimDueJobsForReconcile;
  const checkpointAreas = deps.checkpointAreas || checkpointAreasState;
  const saveOutcome = deps.saveOutcome || saveJobOutcome;
  const mirrorLegacy = deps.mirrorLegacy || mirrorLegacyOrderSummary;
  const importEmail = deps.importEmail || ((tok, areaId, email, t) => importUsdMemberEmail(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkEnrollment = deps.checkEnrollment || ((tok, areaId, email, t) => checkUsdMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkInvitation = deps.checkInvitation || ((tok, areaId, email, t) => checkUsdMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t }));
  const clearToken = deps.clearTokenCache || (() => clearUsdCaktoTokenCache());
  const getToken = deps.getAccessToken || ((t) => getUsdCaktoAccessToken(fetch, {
    clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
    clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', ''),
    timeoutMs: t
  }));

  const sql = getSql();
  await ensureSchema(sql);
  const jobs = await claimDueJobs(sql, { limit: batchLimit, leaseSeconds });
  if (!jobs || jobs.length === 0) {
    return { ok: true, claimed: 0, saved: 0, fencedOut: 0, deferred: 0, errors: 0, results: [] };
  }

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
        console.error('[reconcile-usd] save token fail error:', job.orderId, safeDbErrorTag(saveErr));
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
    return { ok: false, error: code, claimed: jobs.length, saved, fencedOut, deferred: 0, errors: 0, results: [] };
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
        if (d.status === 'fulfilled' && d.value?.saved) deferred += 1;
        else if (d.status === 'rejected') {
          console.error('[reconcile-usd] defer failed:', remainingJobs[idx].orderId, safeDbErrorTag(d.reason));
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
      console.error('[reconcile-usd] job failed:', job.orderId, safeDbErrorTag(err));
      results.push({ orderId: job.orderId, error: 'reconcile_job_failed' });
    }
  }

  return { ok: errors === 0, claimed: jobs.length, saved, fencedOut, deferred, errors, results };
}

export default async function handler() {
  try {
    const report = await runGatedReconciliation({market:'usd',run:()=>reconcileUsdDeliveries(),nextDue:()=>nextUsdDeliveryDue(getSqlClient())});
    return json(report, report.ok ? 200 : 500);
  } catch (err) {
    console.error('[reconcile-usd] fatal error:', safeDbErrorTag(err));
    return json({ ok: false, error: 'Reconciliation failed' }, 500);
  }
}
