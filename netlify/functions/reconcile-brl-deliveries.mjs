import { runWhenBackendActive } from './lib/backend-ownership.mjs';
import { runGatedReconciliation, peekDeliveryWake } from './lib/delivery-wake-gate.mjs';
import { nextBrlDeliveryDue } from './lib/delivery-next-due.mjs';
import { getEnv, getSqlClient, ensureCartSchema, upsertBuyerDirectoryRecord } from './lib/db.mjs';
import { resolveDatabaseBackend } from './lib/oracle-local-sql.mjs';
import {
  isRpcNotConfiguredError,
  resolveDeliveryAdapter
} from './lib/delivery-backend-adapter.mjs';
import {
  clearBrlCaktoTokenCache,
  getBrlCaktoAccessToken,
  fetchBrlCaktoOrder,
  checkBrlMemberEnrollment,
  checkBrlMemberInvitation,
  importBrlMemberEmail
} from './lib/brl-cakto-client.mjs';
import {
  DEFAULT_BRL_RECONCILE_LEASE_SECONDS,
  safeDbErrorTag,
  ensureBrlDeliverySchema,
  claimDueBrlJobsForReconcile,
  checkpointBrlAreasState,
  markBrlOrderVerifiedPaid,
  updateBrlJobCustomerEmail,
  getBrlJobSideEffectState,
  markBrlSideEffects,
  saveBrlJobOutcome,
  mirrorLegacyBrlOrderSummary
} from './lib/brl-delivery-store.mjs';
import {
  buildBrlTokenFailureOutcome,
  computeErrorBackoffSeconds,
  executeBrlDeliveryJob,
  sanitizeErrorCode,
  summarizeBrlAreasState
} from './lib/brl-delivery-engine.mjs';
import { buildResolvedBrlItems } from './lib/cakto-webhook-processor.mjs';
import {
  computeSideEffectsRetryPlan,
  createDefaultBrlLegacyLicenseWriter,
  deriveLifecycleEventFromOrderStatus,
  persistBrlBuyerDirectoryEntry,
  runBrlOrderSideEffects
} from './lib/brl-side-effects.mjs';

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

function isAllAreasEnrolled(job) {
  return job?.prevStatus === 'enrolled_v3'
    || (Array.isArray(job?.areasState)
      && job.areasState.length > 0
      && job.areasState.every((a) => a?.status === 'enrolled_active'));
}

async function deferJobForNextTick(saveOutcome, sql, job, nowMs, reason = 'deferred_reconcile_deadline') {
  const allEnrolled = isAllAreasEnrolled(job);
  const resumableStatus = allEnrolled
    ? 'enrolled_v3'
    : (['pending_retry', 'invited_pending', 'partial_error', 'failed'].includes(job.prevStatus)
      ? job.prevStatus
      : 'pending_retry');
  const retryMs = reason === 'deferred_token_unauthorized'
    ? nowMs + computeErrorBackoffSeconds(Math.max(1, Number(job.attemptCount || 0) + 1)) * 1000
    : nowMs;
  const retryIso = new Date(retryMs).toISOString();
  return saveOutcome(sql, {
    orderId: job.orderId,
    leaseToken: job.leaseToken,
    areasState: job.areasState || [],
    overallStatus: resumableStatus,
    attemptCount: Number(job.attemptCount || 0),
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: resumableStatus === 'enrolled_v3' ? null : retryIso,
    lastError: reason,
    ga4Sent: Boolean(job.ga4Sent),
    ga4Skipped: Boolean(job.ga4Skipped),
    legacyLicenseSent: Boolean(job.legacyLicenseSent),
    legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
    sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
    sideEffectsNextRetryAt: resumableStatus === 'enrolled_v3' ? retryIso : null
  });
}

export async function reconcileBrlDeliveries(deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const deadlineAt = Date.now() + (Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : DEFAULT_RECONCILE_DEADLINE_MS);
  const httpTimeoutMs = Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_RECONCILE_HTTP_TIMEOUT_MS;
  const batchLimit = Number.isFinite(deps.batchLimit) ? deps.batchLimit : DEFAULT_BATCH_LIMIT;
  const leaseSeconds = Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_BRL_RECONCILE_LEASE_SECONDS;
  const epoch = Number.isSafeInteger(deps.epoch) ? deps.epoch : null;
  const assertStillOwner = typeof deps.assertStillOwner === 'function' ? deps.assertStillOwner : null;
  const forcePreflight = Boolean(deps.forcePreflight || (epoch != null && epoch > 1));

  const getSql = deps.getSql || getSqlClient;
  const hasInjectedSqlMocks = Boolean(
    deps.getSql || deps.ensureSchema || deps.claimDueJobs || deps.checkpointAreas
    || deps.markVerifiedPaid || deps.updateCustomerEmail || deps.getSideEffectState
    || deps.markSideEffects || deps.saveOutcome || deps.mirrorLegacy || deps.upsertBuyer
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
      await adapter.ensureSchema({ market: 'brl' });
      jobs = deps.claimDueJobs
        ? await deps.claimDueJobs(sql, { limit: batchLimit, leaseSeconds })
        : await adapter.brl.claimDue({ limit: batchLimit, leaseSeconds });
    } else {
      sql = getSql();
      const ensureSchema = deps.ensureSchema || (async (s) => {
        await ensureCartSchema(s);
        await ensureBrlDeliverySchema(s);
      });
      await ensureSchema(sql);
      const claimDueJobs = deps.claimDueJobs || claimDueBrlJobsForReconcile;
      jobs = await claimDueJobs(sql, { limit: batchLimit, leaseSeconds });
    }
  } catch (err) {
    const rpcMissing = isRpcNotConfiguredError(err);
    const errorTag = rpcMissing ? 'rpc_not_configured' : safeDbErrorTag(err);
    console.error('[reconcile-brl] pre-effect db error:', errorTag);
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

  const checkpointAreas = deps.checkpointAreas || (adapter ? ((_s, args) => adapter.brl.checkpoint(args)) : checkpointBrlAreasState);
  const markVerifiedPaid = deps.markVerifiedPaid || (adapter ? ((_s, args) => adapter.brl.markPaid(args)) : markBrlOrderVerifiedPaid);
  const updateCustomerEmail = deps.updateCustomerEmail || (deps.claimDueJobs
    ? (async () => ({ saved: true }))
    : (adapter ? ((_s, args) => adapter.brl.updateEmail(args)) : updateBrlJobCustomerEmail));
  const getSideEffectState = deps.getSideEffectState || (deps.claimDueJobs
    ? null
    : (adapter ? ((_s, args) => adapter.brl.getSideEffects(args)) : getBrlJobSideEffectState));
  const markSideEffects = deps.markSideEffects || (adapter ? ((_s, args) => adapter.brl.markSideEffects(args)) : markBrlSideEffects);
  const saveOutcome = deps.saveOutcome || (adapter ? ((_s, args) => adapter.brl.saveOutcome(args)) : saveBrlJobOutcome);
  const mirrorLegacy = deps.mirrorLegacy || (adapter ? ((_s, args) => adapter.brl.mirrorLegacy(args)) : mirrorLegacyBrlOrderSummary);
  const upsertBuyer = deps.upsertBuyer || (adapter ? ((_s, args) => adapter.brl.buyerUpsert(args)) : upsertBuyerDirectoryRecord);
  const hasCustomUpsert = Boolean(adapter) || typeof deps.upsertBuyer === 'function';
  const saveLegacyLicense = deps.saveLegacyLicense !== undefined
    ? deps.saveLegacyLicense
    : createDefaultBrlLegacyLicenseWriter();
  const sendGa4 = deps.sendGa4 !== undefined
    ? deps.sendGa4
    : (async (order, opts) => {
        const { sendGa4Purchase } = await import('./lib/ga4-purchase.mjs');
        return sendGa4Purchase(order, opts);
      });
  const fetchOrder = deps.fetchOrder || ((tok, orderId, t) => fetchBrlCaktoOrder(tok, orderId, fetch, { timeoutMs: t }));
  const importEmail = deps.importEmail || ((tok, areaId, email, t) => importBrlMemberEmail(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkEnrollment = deps.checkEnrollment || ((tok, areaId, email, t) => checkBrlMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkInvitation = deps.checkInvitation || ((tok, areaId, email, t, now) => checkBrlMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t, nowMs: now }));
  const clearToken = deps.clearTokenCache || (() => clearBrlCaktoTokenCache());
  const getToken = deps.getAccessToken || ((t) => getBrlCaktoAccessToken(fetch, { timeoutMs: t }));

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
      const isEnrolledRetry = isAllAreasEnrolled(job);
      const prevSideAttempts = Number(job.sideEffectsAttempts || 0);
      const missingAnySideEffect = (!job.ga4Sent && !job.ga4Skipped) || (!job.legacyLicenseSent && !job.legacyLicenseSkipped);
      const sideRetryPlan = isEnrolledRetry
        ? {
            sideEffectsAttempts: prevSideAttempts,
            sideEffectsNextRetryAt: missingAnySideEffect
              ? new Date(nowMs + computeErrorBackoffSeconds(Math.max(1, prevSideAttempts + 1)) * 1000).toISOString()
              : null
          }
        : { sideEffectsAttempts: prevSideAttempts, sideEffectsNextRetryAt: null };
      const outcome = isEnrolledRetry
        ? {
            orderId: job.orderId,
            leaseToken: job.leaseToken,
            areasState: job.areasState || [],
            overallStatus: 'enrolled_v3',
            attemptCount: 0,
            pollCount: Number(job.pollCount || 0),
            nextRetryAt: null,
            lastError: code,
            summary: summarizeBrlAreasState(job.areasState || [])
          }
        : buildBrlTokenFailureOutcome(job, code, nowMs, err?.retryAfterSeconds);
      const res = await saveOutcome(sql, {
        ...outcome,
        ga4Sent: Boolean(job.ga4Sent),
        ga4Skipped: Boolean(job.ga4Skipped),
        legacyLicenseSent: Boolean(job.legacyLicenseSent),
        legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
        sideEffectsAttempts: sideRetryPlan.sideEffectsAttempts,
        sideEffectsNextRetryAt: sideRetryPlan.sideEffectsNextRetryAt
      }).catch((saveErr) => {
        const tag = safeDbErrorTag(saveErr);
        if (saveErr?.uncertain === true) {
          sawUncertain = true;
          uncertainReason = uncertainReason || tag;
        }
        console.error('[reconcile-brl] save token fail error:', job.orderId, tag);
        return { saved: false, fencedOut: false };
      });
      if (res?.saved) {
        saved += 1;
        await mirrorLegacy(sql, {
          rawOrderId: job.rawOrderId || String(job.orderId).replace(/^brl:/, ''),
          customerEmail: job.customerEmail,
          caktoProductId: job.caktoProductId,
          itemIds: job.itemIds,
          outcome,
          ga4Sent: Boolean(job.ga4Sent)
        }).catch((mErr) => {
          console.error('[reconcile-brl] mirrorLegacy failed:', job.orderId, safeDbErrorTag(mErr));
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
          console.error('[reconcile-brl] defer failed:', remainingJobs[idx].orderId, tag);
        }
      });
      break;
    }

    try {
      const rawOrderId = job.rawOrderId || String(job.orderId).replace(/^brl:/, '');
      const needsSideEffects = (!job.ga4Sent && !job.ga4Skipped) || (!job.legacyLicenseSent && !job.legacyLicenseSkipped);
      const needsOrderFetch = !job.orderVerifiedPaid || needsSideEffects;
      let order = null;

      if (needsOrderFetch) {
        const orderBudget = Math.max(250, Math.min(httpTimeoutMs, deadlineAt - Date.now() - 250));
        try {
          order = await fetchOrder(token, rawOrderId, orderBudget);
        } catch (orderErr) {
          if (Number(orderErr?.status) === 401) {
            clearToken();
            if (!tokenRefreshed && deadlineAt - Date.now() >= MIN_JOB_BUDGET_MS) {
              tokenRefreshed = true;
              try {
                token = await getToken(Math.max(250, Math.min(httpTimeoutMs, deadlineAt - Date.now() - 250)));
                order = await fetchOrder(token, rawOrderId, Math.max(250, Math.min(httpTimeoutMs, deadlineAt - Date.now() - 250)));
              } catch (retryErr) {
                if (Number(retryErr?.status) === 401) abortRestUnauthorized = true;
                orderErr = retryErr;
              }
            } else {
              abortRestUnauthorized = true;
            }
          }
          if (!order) {
            if (!job.orderVerifiedPaid) {
              const code = sanitizeErrorCode(orderErr);
              const keepEnrolled = isAllAreasEnrolled(job);
              const prevSideAttempts = Number(job.sideEffectsAttempts || 0);
              const failOutcome = keepEnrolled
                ? {
                    orderId: job.orderId,
                    leaseToken: job.leaseToken,
                    areasState: job.areasState || [],
                    overallStatus: 'enrolled_v3',
                    attemptCount: Number(job.attemptCount || 0),
                    pollCount: Number(job.pollCount || 0),
                    nextRetryAt: null,
                    lastError: `order_${code}`,
                    summary: summarizeBrlAreasState(job.areasState || [])
                  }
                : buildBrlTokenFailureOutcome(job, `order_${code}`, nowMs, orderErr?.retryAfterSeconds);
              const failSave = await saveOutcome(sql, {
                ...failOutcome,
                ga4Sent: Boolean(job.ga4Sent),
                ga4Skipped: Boolean(job.ga4Skipped),
                legacyLicenseSent: Boolean(job.legacyLicenseSent),
                legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
                sideEffectsAttempts: prevSideAttempts,
                sideEffectsNextRetryAt: (keepEnrolled && needsSideEffects)
                  ? new Date(nowMs + computeErrorBackoffSeconds(Math.max(1, prevSideAttempts + 1)) * 1000).toISOString()
                  : null
              });
              if (failSave?.saved) {
                saved += 1;
                await mirrorLegacy(sql, {
                  rawOrderId,
                  customerEmail: job.customerEmail,
                  caktoProductId: job.caktoProductId,
                  itemIds: job.itemIds,
                  outcome: failOutcome,
                  ga4Sent: Boolean(job.ga4Sent)
                }).catch((mErr) => {
                  console.error('[reconcile-brl] mirrorLegacy failed:', job.orderId, safeDbErrorTag(mErr));
                });
              } else if (failSave?.fencedOut) {
                fencedOut += 1;
              }
              results.push({ orderId: job.orderId, status: failOutcome.overallStatus, error: code, failureKind: 'cakto_error', backendHealthy: true });
              continue;
            }
            console.error('[reconcile-brl] side-effect fetchOrder failed:', job.orderId, sanitizeErrorCode(orderErr));
          }
        }

        if (order) {
          const orderStatus = String(order?.status || '').trim().toLowerCase();
          if (orderStatus !== 'paid') {
            const keepEnrolled = isAllAreasEnrolled(job);
            const notPaidOutcome = {
              areasState: job.areasState || [],
              overallStatus: keepEnrolled ? 'enrolled_v3' : 'order_not_paid',
              attemptCount: Number(job.attemptCount || 0),
              pollCount: Number(job.pollCount || 0),
              nextRetryAt: null,
              lastError: `order_status_${orderStatus || 'unknown'}`,
              summary: summarizeBrlAreasState(job.areasState || [])
            };
            const saveRes = await saveOutcome(sql, {
              orderId: job.orderId,
              leaseToken: job.leaseToken,
              ...notPaidOutcome,
              ga4Sent: Boolean(job.ga4Sent),
              ga4Skipped: Boolean(job.ga4Skipped),
              legacyLicenseSent: Boolean(job.legacyLicenseSent),
              legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
              sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
              sideEffectsNextRetryAt: null
            });
            if (saveRes?.saved) {
              saved += 1;
              await persistBrlBuyerDirectoryEntry({
                sql,
                upsertBuyer,
                hasCustomUpsert,
                order,
                eventName: deriveLifecycleEventFromOrderStatus(orderStatus)
              });
              await mirrorLegacy(sql, {
                rawOrderId,
                customerEmail: job.customerEmail,
                caktoProductId: job.caktoProductId,
                itemIds: job.itemIds,
                outcome: notPaidOutcome,
                ga4Sent: Boolean(job.ga4Sent)
              }).catch(() => {});
            } else if (saveRes?.fencedOut) {
              fencedOut += 1;
            }
            results.push({ orderId: job.orderId, status: notPaidOutcome.overallStatus, ...(saveRes?.fencedOut ? { fencedOut: true } : {}) });
            continue;
          } else {
            if (!job.orderVerifiedPaid) {
              const markRes = await markVerifiedPaid(sql, { orderId: job.orderId, leaseToken: job.leaseToken });
              if (!markRes?.saved) {
                fencedOut += 1;
                results.push({ orderId: job.orderId, fencedOut: true });
                continue;
              }
              job.orderVerifiedPaid = true;
            }

            const authEmail = String(order?.customer?.email || '').trim().toLowerCase();
            if (authEmail && authEmail !== job.customerEmail) {
              const updRes = await updateCustomerEmail(sql, {
                orderId: job.orderId,
                leaseToken: job.leaseToken,
                customerEmail: authEmail
              });
              if (!updRes?.saved) {
                fencedOut += 1;
                results.push({ orderId: job.orderId, fencedOut: true });
                continue;
              }
              job.customerEmail = authEmail;
            }
          }
        }
      }

      if (abortRestUnauthorized) {
        const deferRes = await deferJobForNextTick(saveOutcome, sql, job, nowMs, 'deferred_token_unauthorized');
        if (deferRes?.saved) deferred += 1;
        else if (deferRes?.fencedOut) fencedOut += 1;
        else errors += 1;
        results.push({ orderId: job.orderId, deferred: Boolean(deferRes?.saved), error: 'cakto_http_401' });
        continue;
      }

      // When reclaimed solely to retry missing GA4/legacy license (or all areas already enrolled), skip re-running V3 enrollments.
      const execOutcome = isAllAreasEnrolled(job)
        ? {
            fencedOut: false,
            sawUnauthorized: false,
            areasState: job.areasState || [],
            overallStatus: 'enrolled_v3',
            attemptCount: 0,
            pollCount: Number(job.pollCount || 0),
            nextRetryAt: null,
            lastError: null,
            summary: summarizeBrlAreasState(job.areasState || [])
          }
        : await executeBrlDeliveryJob({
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

      let ga4Sent = Boolean(job.ga4Sent);
      let ga4Skipped = Boolean(job.ga4Skipped);
      let legacyLicenseSent = Boolean(job.legacyLicenseSent);
      let legacyLicenseSkipped = Boolean(job.legacyLicenseSkipped);
      let effectsAmbiguous = false;
      const orderIsPaid = !order || String(order?.status || '').trim().toLowerCase() === 'paid';
      const sideEffectsEvaluated = Boolean(order && orderIsPaid);
      if (sideEffectsEvaluated) {
        const effects = await runBrlOrderSideEffects({
          sql,
          rawOrderId,
          claimKey: job.orderId,
          email: job.customerEmail,
          resolvedItems: buildResolvedBrlItems(job.itemIds, order),
          order,
          eventName: 'purchase_approved',
          leaseToken: job.leaseToken,
          ga4Sent,
          ga4Skipped,
          legacyLicenseSent,
          legacyLicenseSkipped,
          upsertBuyer,
          hasCustomUpsert,
          saveLegacyLicense,
          sendGa4,
          markSideEffects,
          getSideEffectState,
          assertStillOwner,
          deadlineAt,
          httpTimeoutMs,
          logPrefix: '[reconcile-brl]'
        });
        if (effects.fencedOut) {
          fencedOut += 1;
          results.push({ orderId: job.orderId, fencedOut: true });
          continue;
        }
        ga4Sent = effects.ga4Sent;
        ga4Skipped = effects.ga4Skipped;
        legacyLicenseSent = effects.legacyLicenseSent;
        legacyLicenseSkipped = effects.legacyLicenseSkipped;
        effectsAmbiguous = Boolean(effects.ambiguous);
      }

      let sideRetryPlan;
      if (execOutcome.overallStatus !== 'enrolled_v3' || effectsAmbiguous) {
        sideRetryPlan = { sideEffectsAttempts: Number(job.sideEffectsAttempts || 0), sideEffectsNextRetryAt: null };
      } else if (!sideEffectsEvaluated) {
        const missingAny = (!ga4Sent && !ga4Skipped) || (!legacyLicenseSent && !legacyLicenseSkipped);
        sideRetryPlan = {
          sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
          sideEffectsNextRetryAt: missingAny
            ? new Date(nowMs + computeErrorBackoffSeconds(Math.max(1, Number(job.sideEffectsAttempts || 0) + 1)) * 1000).toISOString()
            : null
        };
      } else {
        sideRetryPlan = computeSideEffectsRetryPlan({
          orderId: job.orderId,
          orderIsPaid,
          ga4Sent,
          ga4Skipped,
          legacyLicenseSent,
          legacyLicenseSkipped,
          ambiguous: effectsAmbiguous,
          prevAttempts: job.sideEffectsAttempts,
          maxAttempts: job.maxAttempts,
          nowMs,
          logPrefix: '[reconcile-brl]'
        });
      }

      const finalLastError = effectsAmbiguous ? 'side_effect_ambiguous_no_replay' : execOutcome.lastError;
      const outcomeToSave = effectsAmbiguous ? { ...execOutcome, lastError: finalLastError } : execOutcome;

      const saveRes = await saveOutcome(sql, {
        orderId: job.orderId,
        leaseToken: job.leaseToken,
        areasState: execOutcome.areasState,
        overallStatus: execOutcome.overallStatus,
        attemptCount: execOutcome.attemptCount,
        pollCount: execOutcome.pollCount,
        nextRetryAt: execOutcome.nextRetryAt,
        lastError: finalLastError,
        ga4Sent,
        ga4Skipped,
        legacyLicenseSent,
        legacyLicenseSkipped,
        sideEffectsAttempts: sideRetryPlan.sideEffectsAttempts,
        sideEffectsNextRetryAt: sideRetryPlan.sideEffectsNextRetryAt
      });
      if (!saveRes?.saved) {
        if (saveRes?.fencedOut) fencedOut += 1;
        results.push({ orderId: job.orderId, status: execOutcome.overallStatus, fencedOut: Boolean(saveRes?.fencedOut) });
        continue;
      }
      saved += 1;
      await mirrorLegacy(sql, {
        rawOrderId,
        customerEmail: job.customerEmail,
        caktoProductId: job.caktoProductId,
        itemIds: job.itemIds,
        outcome: outcomeToSave,
        ga4Sent
      }).catch((err) => {
        console.error('[reconcile-brl] mirrorLegacy failed:', job.orderId, safeDbErrorTag(err));
      });
      results.push({
        orderId: job.orderId,
        status: execOutcome.overallStatus,
        nextRetryAt: execOutcome.nextRetryAt,
        ...(effectsAmbiguous ? { sideEffectAmbiguous: true } : {})
      });
    } catch (err) {
      errors += 1;
      const tag = safeDbErrorTag(err);
      if (err?.uncertain === true) {
        sawUncertain = true;
        uncertainReason = uncertainReason || tag;
      }
      console.error('[reconcile-brl] job failed:', job.orderId, tag);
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

export async function handleReconcileBrl(deps = {}) {
  try {
    const report = await runWhenBackendActive({
      market: 'brl',
      mode: deps.routingMode,
      backend: deps.backend,
      readOwnership: deps.readOwnership,
      store: deps.ownershipStore,
      opId: deps.opId,
      now: deps.now,
      shouldAcquire: async ({ epoch, backend }) => (
        await peekDeliveryWake('brl', { store: deps.wakeStore, nowMs: deps.nowMs, backend, epoch })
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
              deps.getSql || deps.ensureSchema || deps.claimDueJobs || deps.checkpointAreas
              || deps.markVerifiedPaid || deps.updateCustomerEmail || deps.getSideEffectState
              || deps.markSideEffects || deps.saveOutcome || deps.mirrorLegacy || deps.upsertBuyer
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
          market: 'brl',
          epoch,
          backend,
          store: deps.wakeStore,
          nowMs: deps.nowMs,
          run: () => reconcileBrlDeliveries({
            ...deps,
            routingMode: mode,
            backend,
            epoch,
            assertStillOwner,
            forcePreflight,
            ...(adapter ? { adapter } : {})
          }),
          nextDue: () => (adapter ? adapter.brl.nextDue() : nextBrlDeliveryDue((deps.getSql || getSqlClient)()))
        });
      }
    });
    const status = report.ok ? 200 : (report.failureKind === 'rpc_not_configured' || report.failureKind === 'ownership_blocked' ? 503 : 500);
    return json(report, status);
  } catch (err) {
    console.error('[reconcile-brl] fatal error:', safeDbErrorTag(err));
    return json({ ok: false, error: 'Reconciliation failed' }, 500);
  }
}

export default async function handler() {
  return handleReconcileBrl();
}
