import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { getEnv } from './db.mjs';
import { normalizePhoneVariants } from './buyer-verification.mjs';
import { safeDbErrorTag } from './brl-delivery-store.mjs';
import { computeErrorBackoffSeconds } from './brl-delivery-engine.mjs';

export const DEFAULT_SIDE_EFFECT_TIMEOUT_MS = 2500;

export function deriveLifecycleEventFromOrderStatus(orderStatus) {
  const st = String(orderStatus || '').trim().toLowerCase();
  if (st === 'refunded' || st === 'refund') return 'refund';
  if (st === 'chargedback' || st === 'chargeback') return 'chargeback';
  if (st === 'canceled' || st === 'cancelled') return 'subscription_canceled';
  return '';
}

export function withTimeout(promiseFactory, timeoutMs, label = 'side_effect_timeout') {
  const safeMs = Math.max(100, Math.floor(Number(timeoutMs) || DEFAULT_SIDE_EFFECT_TIMEOUT_MS));
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label);
      err.isTimeout = true;
      controller.abort(err);
      reject(err);
    }, safeMs);
  });
  const work = Promise.resolve().then(() => promiseFactory(safeMs, controller.signal));
  work.catch(() => {});
  return Promise.race([work, timeoutPromise]).finally(() => clearTimeout(timer));
}

function isMissingOrderIdColumnError(error) {
  const code = String(error?.code || '');
  if (code === '42703' || code === 'PGRST204') return true;
  return /order_id/i.test(String(error?.message || '')) && /(does not exist|schema cache|unknown column)/i.test(String(error?.message || ''));
}

function markUncertainIfAmbiguousError(error, signal) {
  const status = Number(error?.status ?? error?.statusCode ?? 0);
  const isAmbiguous = status >= 500
    || error?.isTimeout === true
    || error?.name === 'AbortError'
    || signal?.aborted === true
    || /fetch|network|timeout|ECONN|socket/i.test(String(error?.message || ''));
  if (isAmbiguous && error && typeof error === 'object') {
    error.uncertain = true;
  }
  return error;
}

function executeLicenseInsert(supabase, payload, signal) {
  const builder = supabase.from('ir_licenses').insert(payload);
  if (signal && builder && typeof builder.abortSignal === 'function') {
    return builder.abortSignal(signal);
  }
  return builder;
}

export function createDefaultBrlLegacyLicenseWriter({ clientFactory = createClient, hasOrderIdColumn = true } = {}) {
  return async (record, opts = {}) => {
    const supabaseUrl = String(getEnv('SUPABASE_URL', '')).trim();
    const supabaseKey = String(getEnv('SUPABASE_SERVICE_ROLE_KEY', '')).trim();
    if (!supabaseUrl || !supabaseKey) {
      return { skipped: true, reason: 'supabase_not_configured' };
    }
    const signal = opts?.signal;
    const supabase = clientFactory(supabaseUrl, supabaseKey);
    const hasOrderId = hasOrderIdColumn !== false && Boolean(record && 'order_id' in record && record.order_id);
    const payload = hasOrderId ? record : (() => {
      if (!record || !('order_id' in record)) return record;
      const { order_id: _ignored, ...rest } = record;
      return rest;
    })();
    let error;
    try {
      ({ error } = await executeLicenseInsert(supabase, payload, signal));
    } catch (thrownErr) {
      throw markUncertainIfAmbiguousError(thrownErr, signal);
    }
    if (error) {
      if (hasOrderId && String(error?.code || '') === '23505') {
        return { skipped: false, ok: true, deduplicated: true };
      }
      if (hasOrderId && isMissingOrderIdColumnError(error)) {
        const { order_id: _ignored, ...fallbackPayload } = record;
        let fallbackError;
        try {
          ({ error: fallbackError } = await executeLicenseInsert(supabase, fallbackPayload, signal));
        } catch (thrownFallbackErr) {
          throw markUncertainIfAmbiguousError(thrownFallbackErr, signal);
        }
        if (fallbackError) throw markUncertainIfAmbiguousError(fallbackError, signal);
        return { skipped: false, ok: true };
      }
      throw markUncertainIfAmbiguousError(error, signal);
    }
    return { skipped: false, ok: true };
  };
}

export function computeSideEffectsRetryPlan({
  orderId,
  orderIsPaid = true,
  ga4Sent = false,
  ga4Skipped = false,
  legacyLicenseSent = false,
  legacyLicenseSkipped = false,
  ambiguous = false,
  prevAttempts = 0,
  maxAttempts = 8,
  nowMs = Date.now()
}) {
  if (!orderIsPaid || ambiguous) {
    return { sideEffectsAttempts: Number(prevAttempts || 0), sideEffectsNextRetryAt: null };
  }
  const missingGa4 = !ga4Sent && !ga4Skipped;
  const missingLicense = !legacyLicenseSent && !legacyLicenseSkipped;
  if (!missingGa4 && !missingLicense) {
    return { sideEffectsAttempts: 0, sideEffectsNextRetryAt: null };
  }
  const nextAttempts = Number(prevAttempts || 0) + 1;
  const cap = Number(maxAttempts) || 8;
  if (nextAttempts >= cap) {
    console.error('[brl-delivery-alert]', JSON.stringify({
      code: 'side_effects_exhausted',
      orderId,
      missingGa4,
      missingLicense,
      attempts: nextAttempts
    }));
    return { sideEffectsAttempts: nextAttempts, sideEffectsNextRetryAt: null };
  }
  const delaySecs = computeErrorBackoffSeconds(nextAttempts);
  return {
    sideEffectsAttempts: nextAttempts,
    sideEffectsNextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString()
  };
}

export async function persistBrlBuyerDirectoryEntry({
  sql,
  upsertBuyer,
  hasCustomUpsert = false,
  order,
  eventName = '',
  timeoutMs = DEFAULT_SIDE_EFFECT_TIMEOUT_MS
}) {
  if (!sql || typeof upsertBuyer !== 'function' || !order?.id) return;
  if (!hasCustomUpsert && typeof sql !== 'function') return;
  try {
    const phoneDigits = String(order?.customer?.phone || '').replace(/\D/g, '');
    const phoneInfo = normalizePhoneVariants(phoneDigits);
    const derivedStatus = eventName === 'refund'
      ? 'refunded'
      : (eventName === 'chargeback'
        ? 'chargedback'
        : (eventName === 'subscription_canceled'
          ? 'canceled'
          : (order?.status || 'paid')));
    await withTimeout(
      () => upsertBuyer(sql, {
        orderId: String(order.id),
        customerEmail: order?.customer?.email || '',
        customerPhone: phoneDigits || null,
        phoneLast8: phoneInfo.last8 || null,
        customerName: order?.customer?.name || null,
        productName: order?.product?.name || order?.offer?.name || null,
        orderStatus: derivedStatus
      }),
      timeoutMs,
      'buyer_directory_timeout'
    );
  } catch (err) {
    console.error('[cakto-webhook] buyer directory upsert failed:', safeDbErrorTag(err));
  }
}

export async function runBrlOrderSideEffects({
  sql,
  rawOrderId,
  claimKey,
  email,
  resolvedItems = [],
  order,
  eventName = '',
  leaseToken = null,
  ga4Sent: initialGa4Sent = false,
  ga4Skipped: initialGa4Skipped = false,
  legacyLicenseSent: initialLegacySent = false,
  legacyLicenseSkipped: initialLegacySkipped = false,
  upsertBuyer,
  hasCustomUpsert = false,
  saveLegacyLicense = null,
  sendGa4 = null,
  markSideEffects = null,
  getSideEffectState = null,
  assertStillOwner = null,
  deadlineAt = null,
  httpTimeoutMs = DEFAULT_SIDE_EFFECT_TIMEOUT_MS,
  logPrefix = '[cakto-webhook]'
}) {
  const getRemainingBudget = () => {
    if (!Number.isFinite(deadlineAt)) return httpTimeoutMs;
    return Math.min(httpTimeoutMs, deadlineAt - Date.now() - 150);
  };
  const checkOwner = async () => {
    if (typeof assertStillOwner !== 'function') return true;
    try {
      return Boolean(await assertStillOwner());
    } catch (_err) {
      return false;
    }
  };

  let ga4Sent = Boolean(initialGa4Sent);
  let ga4Skipped = Boolean(initialGa4Skipped);
  let legacyLicenseSent = Boolean(initialLegacySent);
  let legacyLicenseSkipped = Boolean(initialLegacySkipped);
  let legacyLicenseAmbiguous = false;
  let ga4Ambiguous = false;
  let markFailed = false;

  // Fence BEFORE writing cakto_buyer_directory, ir_licenses, or GA4.
  if (claimKey && leaseToken && typeof getSideEffectState === 'function') {
    const state = await getSideEffectState(sql, { orderId: claimKey, leaseToken });
    if (state?.fencedOut) {
      return {
        ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
        legacyLicenseAmbiguous, ga4Ambiguous, markFailed, ambiguous: false,
        fencedOut: true
      };
    }
    if (state?.found) {
      ga4Sent = ga4Sent || Boolean(state.ga4Sent);
      ga4Skipped = ga4Skipped || Boolean(state.ga4Skipped);
      legacyLicenseSent = legacyLicenseSent || Boolean(state.legacyLicenseSent);
      legacyLicenseSkipped = legacyLicenseSkipped || Boolean(state.legacyLicenseSkipped);
    }
  }

  if (!(await checkOwner())) {
    return {
      ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
      legacyLicenseAmbiguous, ga4Ambiguous, markFailed, ambiguous: false,
      fencedOut: true, ownerLost: true
    };
  }

  await persistBrlBuyerDirectoryEntry({
    sql,
    upsertBuyer,
    hasCustomUpsert,
    order,
    eventName,
    timeoutMs: Math.max(150, getRemainingBudget())
  });

  const fallbackEmail = email || String(order?.customer?.email || '').trim().toLowerCase() || 'cliente@tbbassir.com.br';

  if (!saveLegacyLicense) {
    legacyLicenseSkipped = true;
  } else if (!legacyLicenseSent && !legacyLicenseSkipped) {
    if (!(await checkOwner())) {
      return {
        ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
        legacyLicenseAmbiguous, ga4Ambiguous, markFailed, ambiguous: false,
        fencedOut: true, ownerLost: true
      };
    }
    const budget = getRemainingBudget();
    if (budget < 150) {
      console.warn(`${logPrefix} side_effect_budget_exhausted: legacy_license`, rawOrderId);
    } else {
      const productLabel = resolvedItems.length > 0
        ? resolvedItems.map((item) => item.item_name).join(', ')
        : (order?.product?.name || order?.items?.map((i) => i.name).join(', ') || 'IR Combo');
      const record = {
        ...(rawOrderId ? { order_id: String(rawOrderId) } : {}),
        email: fallbackEmail,
        product: productLabel,
        token: crypto.randomUUID(),
        used: false,
        expires_at: new Date(Date.now() + 1000 * 60 * 30).toISOString()
      };
      try {
        const res = await withTimeout(
          (_ms, signal) => saveLegacyLicense(record, { signal }),
          budget,
          'legacy_license_timeout'
        );
        if (res && res.skipped === true) {
          legacyLicenseSent = false;
          legacyLicenseSkipped = true;
        } else if (res && res.ok === false) {
          legacyLicenseSent = false;
          console.error(`${logPrefix} legacy license returned ok=false:`, rawOrderId);
        } else {
          legacyLicenseSent = true;
        }
      } catch (err) {
        if (err?.isTimeout === true || err?.uncertain === true) {
          legacyLicenseAmbiguous = true;
          console.error('[brl-delivery-alert]', JSON.stringify({
            code: 'side_effect_ambiguous_no_replay',
            sideEffect: 'legacy_license',
            orderId: rawOrderId
          }));
        } else {
          console.error(`${logPrefix} legacy license insert failed:`, rawOrderId, safeDbErrorTag(err));
        }
      }
    }
  }

  if (!sendGa4) {
    ga4Skipped = true;
  } else if (!ga4Sent && !ga4Skipped) {
    if (!(await checkOwner())) {
      return {
        ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped,
        legacyLicenseAmbiguous, ga4Ambiguous, markFailed,
        ambiguous: legacyLicenseAmbiguous || ga4Ambiguous || markFailed,
        fencedOut: true, ownerLost: true
      };
    }
    const budget = getRemainingBudget();
    if (budget < 150) {
      console.warn(`${logPrefix} side_effect_budget_exhausted: ga4_purchase`, rawOrderId);
    } else {
      try {
        const ga4Payload = resolvedItems.length > 0
          ? { ...order, resolvedItems }
          : order;
        const ga4Res = await withTimeout(
          (ms, signal) => sendGa4(ga4Payload, { signal, timeoutMs: ms }),
          budget,
          'ga4_purchase_timeout'
        );
        if (ga4Res && ga4Res.skipped === true) {
          ga4Sent = false;
          ga4Skipped = true;
        } else if (ga4Res && !ga4Res.skipped && ga4Res.ok === false) {
          ga4Sent = false;
          console.error(`${logPrefix} GA4 purchase failed:`, rawOrderId, ga4Res.status);
        } else {
          ga4Sent = Boolean(ga4Res && (ga4Res.ok || (!ga4Res.skipped && ga4Res.status == null)));
        }
      } catch (err) {
        if (err?.isTimeout === true || err?.uncertain === true) {
          ga4Ambiguous = true;
          console.error('[brl-delivery-alert]', JSON.stringify({
            code: 'side_effect_ambiguous_no_replay',
            sideEffect: 'ga4_purchase',
            orderId: rawOrderId
          }));
        } else {
          console.error(`${logPrefix} GA4 purchase error:`, rawOrderId, safeDbErrorTag(err));
        }
      }
    }
  }

  const changed = (ga4Sent && !initialGa4Sent)
    || (ga4Skipped && !initialGa4Skipped)
    || (legacyLicenseSent && !initialLegacySent)
    || (legacyLicenseSkipped && !initialLegacySkipped);

  if (claimKey && leaseToken && typeof markSideEffects === 'function' && changed) {
    try {
      const markRes = await markSideEffects(sql, {
        orderId: claimKey,
        leaseToken,
        ga4Sent,
        ga4Skipped,
        legacyLicenseSent,
        legacyLicenseSkipped
      });
      if (markRes && markRes.saved === false) {
        markFailed = true;
        console.error('[brl-delivery-alert]', JSON.stringify({
          code: 'side_effect_mark_failed_no_replay',
          orderId: rawOrderId,
          fencedOut: Boolean(markRes.fencedOut)
        }));
      }
    } catch (err) {
      markFailed = true;
      console.error('[brl-delivery-alert]', JSON.stringify({
        code: 'side_effect_mark_failed_no_replay',
        orderId: rawOrderId,
        errorCode: safeDbErrorTag(err)
      }));
      console.error(`${logPrefix} markSideEffects failed:`, claimKey, safeDbErrorTag(err));
    }
  }

  const ambiguous = legacyLicenseAmbiguous || ga4Ambiguous || markFailed;
  return {
    ga4Sent,
    ga4Skipped,
    legacyLicenseSent,
    legacyLicenseSkipped,
    legacyLicenseAmbiguous,
    ga4Ambiguous,
    markFailed,
    ambiguous,
    fencedOut: false
  };
}
