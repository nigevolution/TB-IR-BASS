import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { getEnv } from './db.mjs';
import { normalizePhoneVariants } from './buyer-verification.mjs';
import { safeDbErrorTag } from './brl-delivery-store.mjs';

export const DEFAULT_SIDE_EFFECT_TIMEOUT_MS = 2500;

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

export function createDefaultBrlLegacyLicenseWriter() {
  return async (record) => {
    const supabaseUrl = String(getEnv('SUPABASE_URL', '')).trim();
    const supabaseKey = String(getEnv('SUPABASE_SERVICE_ROLE_KEY', '')).trim();
    if (!supabaseUrl || !supabaseKey) {
      return { skipped: true, reason: 'supabase_not_configured' };
    }
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { error } = await supabase.from('ir_licenses').insert(record);
    if (error) {
      throw error;
    }
    return { skipped: false, ok: true };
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
  legacyLicenseSent: initialLegacySent = false,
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
  let legacyLicenseSent = Boolean(initialLegacySent);

  await persistBrlBuyerDirectoryEntry({
    sql,
    upsertBuyer,
    hasCustomUpsert,
    order,
    eventName,
    timeoutMs: Math.max(150, getRemainingBudget())
  });

  if (claimKey && leaseToken && typeof getSideEffectState === 'function') {
    const state = await getSideEffectState(sql, { orderId: claimKey, leaseToken });
    if (state?.fencedOut) {
      return { ga4Sent, legacyLicenseSent, fencedOut: true };
    }
    if (state?.found) {
      ga4Sent = ga4Sent || Boolean(state.ga4Sent);
      legacyLicenseSent = legacyLicenseSent || Boolean(state.legacyLicenseSent);
    }
  }

  const fallbackEmail = email || String(order?.customer?.email || '').trim().toLowerCase() || 'cliente@tbbassir.com.br';

  if (saveLegacyLicense && !legacyLicenseSent) {
    const budget = getRemainingBudget();
    if (budget >= 150) {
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

  if (!ga4Sent && sendGa4) {
    const budget = getRemainingBudget();
    if (budget >= 150) {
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

  if (
    claimKey
    && leaseToken
    && typeof markSideEffects === 'function'
    && ((ga4Sent && !initialGa4Sent) || (legacyLicenseSent && !initialLegacySent))
  ) {
    await markSideEffects(sql, {
      orderId: claimKey,
      leaseToken,
      ga4Sent,
      legacyLicenseSent
    }).catch((err) => console.error(`${logPrefix} markSideEffects failed:`, claimKey, safeDbErrorTag(err)));
  }

  return { ga4Sent, legacyLicenseSent, fencedOut: false };
}
