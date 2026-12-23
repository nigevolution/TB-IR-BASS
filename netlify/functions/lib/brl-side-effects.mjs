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
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label);
      err.isTimeout = true;
      reject(err);
    }, safeMs);
  });
  return Promise.race([
    Promise.resolve().then(() => promiseFactory(safeMs)),
    timeoutPromise
  ]).finally(() => clearTimeout(timer));
}

export function createDefaultBrlLegacyLicenseWriter({ clientFactory = createClient } = {}) {
  return async (record) => {
    const supabaseUrl = String(getEnv('SUPABASE_URL', '')).trim();
    const supabaseKey = String(getEnv('SUPABASE_SERVICE_ROLE_KEY', '')).trim();
    if (!supabaseUrl || !supabaseKey) {
      return { skipped: true, reason: 'supabase_not_configured' };
    }
    const supabase = clientFactory(supabaseUrl, supabaseKey);
    const { error } = await supabase.from('ir_licenses').insert(record);
    if (error) {
      throw error;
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
  prevAttempts = 0,
  maxAttempts = 8,
  nowMs = Date.now(),
  logPrefix = '[cakto-webhook]'
}) {
  if (!orderIsPaid) {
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
    sideEffectsNextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString(),
    logPrefix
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
  deadlineAt = null,
  httpTimeoutMs = DEFAULT_SIDE_EFFECT_TIMEOUT_MS,
  logPrefix = '[cakto-webhook]'
}) {
  const getRemainingBudget = () => {
    if (!Number.isFinite(deadlineAt)) return httpTimeoutMs;
    return Math.min(httpTimeoutMs, deadlineAt - Date.now() - 150);
  };

  let ga4Sent = Boolean(initialGa4Sent);
  let ga4Skipped = Boolean(initialGa4Skipped);
  let legacyLicenseSent = Boolean(initialLegacySent);
  let legacyLicenseSkipped = Boolean(initialLegacySkipped);

  // Fence BEFORE writing cakto_buyer_directory, ir_licenses, or GA4.
  if (claimKey && leaseToken && typeof getSideEffectState === 'function') {
    const state = await getSideEffectState(sql, { orderId: claimKey, leaseToken });
    if (state?.fencedOut) {
      return { ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped, fencedOut: true };
    }
    if (state?.found) {
      ga4Sent = ga4Sent || Boolean(state.ga4Sent);
      ga4Skipped = ga4Skipped || Boolean(state.ga4Skipped);
      legacyLicenseSent = legacyLicenseSent || Boolean(state.legacyLicenseSent);
      legacyLicenseSkipped = legacyLicenseSkipped || Boolean(state.legacyLicenseSkipped);
    }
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
    const budget = getRemainingBudget();
    if (budget < 150) {
      console.warn(`${logPrefix} side_effect_budget_exhausted: legacy_license`, rawOrderId);
    } else {
      const productLabel = resolvedItems.length > 0
        ? resolvedItems.map((item) => item.item_name).join(', ')
        : (order?.product?.name || order?.items?.map((i) => i.name).join(', ') || 'IR Combo');
      try {
        const res = await withTimeout(
          () => saveLegacyLicense({
            email: fallbackEmail,
            product: productLabel,
            token: crypto.randomUUID(),
            used: false,
            expires_at: new Date(Date.now() + 1000 * 60 * 30).toISOString()
          }),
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
        console.error(`${logPrefix} legacy license insert failed:`, rawOrderId, safeDbErrorTag(err));
      }
    }
  }

  if (!sendGa4) {
    ga4Skipped = true;
  } else if (!ga4Sent && !ga4Skipped) {
    const budget = getRemainingBudget();
    if (budget < 150) {
      console.warn(`${logPrefix} side_effect_budget_exhausted: ga4_purchase`, rawOrderId);
    } else {
      try {
        const ga4Payload = resolvedItems.length > 0
          ? { ...order, resolvedItems }
          : order;
        const ga4Res = await withTimeout(
          () => sendGa4(ga4Payload),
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
        console.error(`${logPrefix} GA4 purchase error:`, rawOrderId, safeDbErrorTag(err));
      }
    }
  }

  const changed = (ga4Sent && !initialGa4Sent)
    || (ga4Skipped && !initialGa4Skipped)
    || (legacyLicenseSent && !initialLegacySent)
    || (legacyLicenseSkipped && !initialLegacySkipped);

  if (claimKey && leaseToken && typeof markSideEffects === 'function' && changed) {
    await markSideEffects(sql, {
      orderId: claimKey,
      leaseToken,
      ga4Sent,
      ga4Skipped,
      legacyLicenseSent,
      legacyLicenseSkipped
    }).catch((err) => console.error(`${logPrefix} markSideEffects failed:`, claimKey, safeDbErrorTag(err)));
  }

  return { ga4Sent, ga4Skipped, legacyLicenseSent, legacyLicenseSkipped, fencedOut: false };
}
