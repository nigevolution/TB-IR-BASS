import { runGatedReconciliation } from './lib/delivery-wake-gate.mjs';
import { nextBrlDeliveryDue } from './lib/delivery-next-due.mjs';
import { getSqlClient, ensureCartSchema, upsertBuyerDirectoryRecord } from './lib/db.mjs';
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

async function deferJobForNextTick(saveOutcome, sql, job, nowMs, reason = 'deferred_reconcile_deadline') {
  const resumableStatus = ['pending_retry', 'invited_pending', 'partial_error', 'failed', 'enrolled_v3'].includes(job.prevStatus)
    ? job.prevStatus
    : 'pending_retry';
  const nowIso = new Date(nowMs).toISOString();
  return saveOutcome(sql, {
    orderId: job.orderId,
    leaseToken: job.leaseToken,
    areasState: job.areasState || [],
    overallStatus: resumableStatus,
    attemptCount: Number(job.attemptCount || 0),
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: resumableStatus === 'enrolled_v3' ? null : nowIso,
    lastError: reason,
    ga4Sent: Boolean(job.ga4Sent),
    ga4Skipped: Boolean(job.ga4Skipped),
    legacyLicenseSent: Boolean(job.legacyLicenseSent),
    legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
    sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
    sideEffectsNextRetryAt: resumableStatus === 'enrolled_v3' ? nowIso : null
  });
}

export async function reconcileBrlDeliveries(deps = {}) {
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const deadlineAt = Date.now() + (Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : DEFAULT_RECONCILE_DEADLINE_MS);
  const httpTimeoutMs = Number.isFinite(deps.httpTimeoutMs) ? deps.httpTimeoutMs : DEFAULT_RECONCILE_HTTP_TIMEOUT_MS;
  const batchLimit = Number.isFinite(deps.batchLimit) ? deps.batchLimit : DEFAULT_BATCH_LIMIT;
  const leaseSeconds = Number.isFinite(deps.leaseSeconds) ? deps.leaseSeconds : DEFAULT_BRL_RECONCILE_LEASE_SECONDS;

  const getSql = deps.getSql || getSqlClient;
  const ensureSchema = deps.ensureSchema || (async (s) => {
    await ensureCartSchema(s);
    await ensureBrlDeliverySchema(s);
  });
  const claimDueJobs = deps.claimDueJobs || claimDueBrlJobsForReconcile;
  const checkpointAreas = deps.checkpointAreas || checkpointBrlAreasState;
  const markVerifiedPaid = deps.markVerifiedPaid || markBrlOrderVerifiedPaid;
  const updateCustomerEmail = deps.updateCustomerEmail || (deps.claimDueJobs ? (async () => ({ saved: true })) : updateBrlJobCustomerEmail);
  const getSideEffectState = deps.getSideEffectState || (deps.claimDueJobs ? null : getBrlJobSideEffectState);
  const markSideEffects = deps.markSideEffects || markBrlSideEffects;
  const saveOutcome = deps.saveOutcome || saveBrlJobOutcome;
  const mirrorLegacy = deps.mirrorLegacy || mirrorLegacyBrlOrderSummary;
  const upsertBuyer = deps.upsertBuyer || upsertBuyerDirectoryRecord;
  const hasCustomUpsert = typeof deps.upsertBuyer === 'function';
  const saveLegacyLicense = deps.saveLegacyLicense !== undefined
    ? deps.saveLegacyLicense
    : createDefaultBrlLegacyLicenseWriter();
  const sendGa4 = deps.sendGa4 !== undefined
    ? deps.sendGa4
    : (async (order) => {
        const { sendGa4Purchase } = await import('./lib/ga4-purchase.mjs');
        return sendGa4Purchase(order);
      });
  const fetchOrder = deps.fetchOrder || ((tok, orderId, t) => fetchBrlCaktoOrder(tok, orderId, fetch, { timeoutMs: t }));
  const importEmail = deps.importEmail || ((tok, areaId, email, t) => importBrlMemberEmail(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkEnrollment = deps.checkEnrollment || ((tok, areaId, email, t) => checkBrlMemberEnrollment(tok, areaId, email, fetch, { timeoutMs: t }));
  const checkInvitation = deps.checkInvitation || ((tok, areaId, email, t, now) => checkBrlMemberInvitation(tok, areaId, email, fetch, { timeoutMs: t, nowMs: now }));
  const clearToken = deps.clearTokenCache || (() => clearBrlCaktoTokenCache());
  const getToken = deps.getAccessToken || ((t) => getBrlCaktoAccessToken(fetch, { timeoutMs: t }));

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
      const isEnrolledRetry = job.prevStatus === 'enrolled_v3';
      const sideRetryPlan = isEnrolledRetry
        ? computeSideEffectsRetryPlan({
            orderId: job.orderId,
            orderIsPaid: true,
            ga4Sent: Boolean(job.ga4Sent),
            ga4Skipped: Boolean(job.ga4Skipped),
            legacyLicenseSent: Boolean(job.legacyLicenseSent),
            legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
            prevAttempts: job.sideEffectsAttempts,
            maxAttempts: job.maxAttempts,
            nowMs
          })
        : { sideEffectsAttempts: Number(job.sideEffectsAttempts || 0), sideEffectsNextRetryAt: null };
      const outcome = isEnrolledRetry
        ? {
            orderId: job.orderId,
            leaseToken: job.leaseToken,
            areasState: job.areasState || [],
            overallStatus: 'enrolled_v3',
            attemptCount: 0,
            pollCount: Number(job.pollCount || 0),
            nextRetryAt: null,
            lastError: code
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
        console.error('[reconcile-brl] save token fail error:', job.orderId, safeDbErrorTag(saveErr));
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
        if (d.status === 'fulfilled' && d.value?.saved) {
          deferred += 1;
        } else if (d.status === 'fulfilled' && d.value?.fencedOut) {
          fencedOut += 1;
        } else {
          errors += 1;
          const tag = d.status === 'rejected' ? safeDbErrorTag(d.reason) : 'save_not_applied';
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
              const failOutcome = buildBrlTokenFailureOutcome(job, `order_${code}`, nowMs, orderErr?.retryAfterSeconds);
              const failSave = await saveOutcome(sql, {
                ...failOutcome,
                ga4Sent: Boolean(job.ga4Sent),
                ga4Skipped: Boolean(job.ga4Skipped),
                legacyLicenseSent: Boolean(job.legacyLicenseSent),
                legacyLicenseSkipped: Boolean(job.legacyLicenseSkipped),
                sideEffectsAttempts: Number(job.sideEffectsAttempts || 0),
                sideEffectsNextRetryAt: null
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
              results.push({ orderId: job.orderId, status: failOutcome.overallStatus, error: code });
              continue;
            }
            console.error('[reconcile-brl] side-effect fetchOrder failed:', job.orderId, sanitizeErrorCode(orderErr));
          }
        }

        if (order) {
          const orderStatus = String(order?.status || '').trim().toLowerCase();
          if (orderStatus !== 'paid') {
            const keepEnrolled = job.prevStatus === 'enrolled_v3';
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

      // When reclaimed solely to retry missing GA4/legacy license, skip re-running V3 enrollments.
      const execOutcome = job.prevStatus === 'enrolled_v3'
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
      const orderIsPaid = !order || String(order?.status || '').trim().toLowerCase() === 'paid';
      if (order && orderIsPaid) {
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
      }

      const sideRetryPlan = execOutcome.overallStatus === 'enrolled_v3'
        ? computeSideEffectsRetryPlan({
            orderId: job.orderId,
            orderIsPaid,
            ga4Sent,
            ga4Skipped,
            legacyLicenseSent,
            legacyLicenseSkipped,
            prevAttempts: job.sideEffectsAttempts,
            maxAttempts: job.maxAttempts,
            nowMs,
            logPrefix: '[reconcile-brl]'
          })
        : { sideEffectsAttempts: Number(job.sideEffectsAttempts || 0), sideEffectsNextRetryAt: null };

      const saveRes = await saveOutcome(sql, {
        orderId: job.orderId,
        leaseToken: job.leaseToken,
        areasState: execOutcome.areasState,
        overallStatus: execOutcome.overallStatus,
        attemptCount: execOutcome.attemptCount,
        pollCount: execOutcome.pollCount,
        nextRetryAt: execOutcome.nextRetryAt,
        lastError: execOutcome.lastError,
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
        outcome: execOutcome,
        ga4Sent
      }).catch((err) => {
        console.error('[reconcile-brl] mirrorLegacy failed:', job.orderId, safeDbErrorTag(err));
      });
      results.push({ orderId: job.orderId, status: execOutcome.overallStatus, nextRetryAt: execOutcome.nextRetryAt });
    } catch (err) {
      errors += 1;
      console.error('[reconcile-brl] job failed:', job.orderId, safeDbErrorTag(err));
      results.push({ orderId: job.orderId, error: 'reconcile_job_failed' });
    }
  }

  return { ok: errors === 0, claimed: jobs.length, saved, fencedOut, deferred, errors, results };
}

export default async function handler() {
  try {
    const report = await runGatedReconciliation({market:'brl',run:()=>reconcileBrlDeliveries(),nextDue:()=>nextBrlDeliveryDue(getSqlClient())});
    return json(report, report.ok ? 200 : 500);
  } catch (err) {
    console.error('[reconcile-brl] fatal error:', safeDbErrorTag(err));
    return json({ ok: false, error: 'Reconciliation failed' }, 500);
  }
}
