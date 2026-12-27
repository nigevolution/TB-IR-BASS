import * as db from './db.mjs';
import * as brl from './brl-delivery-store.mjs';
import * as usd from './usd-delivery-store.mjs';
import * as rateLimit from './rate-limit.mjs';
import * as nextDue from './delivery-next-due.mjs';
import { appendJournalEntry, parseJournalKey } from './encrypted-journal.mjs';
import { isPlainObject } from './oracle-rpc-protocol.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRL_ALLOWED_STATUSES = new Set([...brl.BRL_ACTIVE_STATUSES, ...brl.BRL_TERMINAL_STATUSES]);
const USD_ALLOWED_STATUSES = new Set([...usd.USD_ACTIVE_STATUSES, ...usd.USD_TERMINAL_STATUSES]);

function invalidParamsError(message) {
  const err = new Error(message);
  err.code = 'invalid_params';
  err.statusCode = 400;
  return err;
}

function reqParams(params) {
  if (!isPlainObject(params)) throw invalidParamsError('params must be an object');
  return params;
}

function reqString(value, name, maxLen = 512) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLen) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value.trim();
}

function optString(value, name, maxLen = 512) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > maxLen) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value;
}

function optEmail(value, name = 'customerEmail') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 320) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value.trim().toLowerCase();
}

function reqUuid(value, name = 'leaseToken') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value;
}

function reqSafeInt(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value;
}

function optSafeInt(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null) return undefined;
  return reqSafeInt(value, name, { min, max });
}

function optBool(value, name, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw invalidParamsError(`Invalid ${name}`);
  return value;
}

function reqStringArray(value, name, maxItems = 100) {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value.map((item) => {
    if (typeof item !== 'string' || item.length === 0 || item.length > 256) {
      throw invalidParamsError(`Invalid ${name} item`);
    }
    return item;
  });
}

function optStringArray(value, name, maxItems = 100) {
  if (value === undefined || value === null) return [];
  return reqStringArray(value, name, maxItems);
}

function reqObjectArray(value, name, maxItems = 100) {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  for (const item of value) {
    if (!isPlainObject(item)) throw invalidParamsError(`Invalid ${name} item`);
  }
  return value;
}

function optAreasArray(value, name = 'areas') {
  if (value === undefined || value === null) return [];
  const items = reqObjectArray(value, name);
  return items.map((item) => ({
    irId: reqString(item.irId, `${name}.irId`, 128),
    memberAreaId: reqString(item.memberAreaId, `${name}.memberAreaId`, 128)
  }));
}

function reqPlainObj(value, name) {
  if (!isPlainObject(value)) throw invalidParamsError(`Invalid ${name}`);
  return value;
}

function optStatusSet(value, set, name) {
  if (typeof value !== 'string' || !set.has(value)) {
    throw invalidParamsError(`Invalid ${name}`);
  }
  return value;
}

function optEnrollmentStatus(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value) || isPlainObject(value)) return value;
  throw invalidParamsError('Invalid enrollmentStatus');
}

function makeJournalWriter({ journalStore, journalKey, journalKeyId, logger, now }) {
  const enabled = Boolean(journalStore && journalKey);
  return async ({ op, requestId, epoch, market, opType, payload }) => {
    if (!enabled) return;
    try {
      await appendJournalEntry({
        store: journalStore,
        key: journalKey,
        keyId: journalKeyId,
        epoch,
        market,
        opType,
        idempotencyKey: `${op}:${requestId}`,
        payload,
        now: now()
      });
    } catch {
      if (typeof logger === 'function') {
        logger({
          event: 'journal_append_failed',
          op,
          requestId,
          epoch
        });
      }
      const err = new Error('journal_append_failed');
      err.code = 'journal_append_failed';
      err.statusCode = 500;
      throw err;
    }
  };
}

function shouldJournalClaim(result) {
  const action = result?.action;
  return Boolean(action && action !== 'duplicate' && action !== 'in_progress' && action !== 'terminal');
}

export function createOracleRpcHandlers({
  sql,
  journalStore = null,
  journalKey = null,
  journalKeyId = 'k1',
  requireJournal = false,
  dbModule = db,
  brlStore = brl,
  usdStore = usd,
  rateLimitModule = rateLimit,
  nextDueModule = nextDue,
  logger = null,
  now = () => Date.now()
} = {}) {
  if (typeof sql !== 'function') {
    throw new TypeError('sql client function is required');
  }
  if (requireJournal && (!journalStore || !journalKey)) {
    throw new Error('journalStore and journalKey are required when requireJournal is true');
  }
  if (Boolean(journalStore) !== Boolean(journalKey)) {
    throw new Error('journalStore and journalKey must be configured together');
  }
  const normalizedJournalKey = journalKey ? parseJournalKey(journalKey) : null;
  const writeJournal = makeJournalWriter({
    journalStore,
    journalKey: normalizedJournalKey,
    journalKeyId,
    logger,
    now
  });

  return Object.freeze({
    'health.ping': async () => ({ ok: true, backend: 'oracle-local' }),

    'cart.find': async ({ params }) => {
      const p = reqParams(params);
      const cartKey = reqString(p.cartKey, 'cartKey', 256);
      const priceCents = reqSafeInt(p.priceCents, 'priceCents', { min: 0, max: 100_000_000 });
      return (await dbModule.findCachedCheckout(sql, cartKey, priceCents)) || null;
    },

    'cart.save': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const record = {
        cartKey: reqString(p.cartKey, 'cartKey', 256),
        priceCents: reqSafeInt(p.priceCents, 'priceCents', { min: 0, max: 100_000_000 }),
        caktoProductId: reqString(p.caktoProductId, 'caktoProductId', 128),
        caktoOfferId: optString(p.caktoOfferId, 'caktoOfferId', 128),
        checkoutUrl: reqString(p.checkoutUrl, 'checkoutUrl', 1024),
        itemIds: reqStringArray(p.itemIds, 'itemIds')
      };
      const row = await dbModule.saveCachedCheckout(sql, record);
      await writeJournal({ op, requestId, epoch, market, opType: 'cart_checkout_saved', payload: record });
      return row;
    },

    // Intentionally excluded from the encrypted journal to avoid disk bloat on the 1GB VPS.
    'rateLimit.consume': async ({ params }) => {
      const p = reqParams(params);
      const bucket = reqString(p.bucket, 'bucket', 64);
      const ip = reqString(p.ip, 'ip', 128);
      const windowSeconds = reqSafeInt(p.windowSeconds, 'windowSeconds', { min: 1, max: 86_400 });
      const maxRequests = reqSafeInt(p.maxRequests, 'maxRequests', { min: 1, max: 10_000 });
      return rateLimitModule.consumeRateLimit(sql, { bucket, ip, windowSeconds, maxRequests });
    },

    'webhook.brl.resolveOffer': async ({ params }) => {
      const p = reqParams(params);
      const caktoOfferId = reqString(p.caktoOfferId, 'caktoOfferId', 128);
      return dbModule.findOrderItemsByOfferId(sql, caktoOfferId);
    },

    'webhook.brl.resolveProduct': async ({ params }) => {
      const p = reqParams(params);
      const caktoProductId = reqString(p.caktoProductId, 'caktoProductId', 128);
      return dbModule.findOrderItemsByProductId(sql, caktoProductId);
    },

    'webhook.brl.claim': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        rawOrderId: optString(p.rawOrderId, 'rawOrderId', 256) || undefined,
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase(),
        caktoProductId: optString(p.caktoProductId, 'caktoProductId', 128),
        itemIds: optStringArray(p.itemIds, 'itemIds'),
        areas: optAreasArray(p.areas),
        orderVerifiedPaid: optBool(p.orderVerifiedPaid, 'orderVerifiedPaid', false),
        leaseSeconds: optSafeInt(p.leaseSeconds, 'leaseSeconds', { min: 15, max: 600 }),
        maxAttempts: optSafeInt(p.maxAttempts, 'maxAttempts', { min: 1, max: 50 }),
        maxPolls: optSafeInt(p.maxPolls, 'maxPolls', { min: 1, max: 100 }),
        nowIso: optString(p.nowIso, 'nowIso', 64) || undefined,
        checkLegacy: p.checkLegacy === undefined ? undefined : optBool(p.checkLegacy, 'checkLegacy', true)
      };
      const result = await brlStore.claimBrlJobForWebhook(sql, args);
      if (shouldJournalClaim(result)) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_claimed',
          payload: {
            orderId: args.orderId,
            rawOrderId: args.rawOrderId || null,
            customerEmail: args.customerEmail,
            caktoProductId: args.caktoProductId,
            itemIds: args.itemIds,
            action: result.action
          }
        });
      }
      return result;
    },

    'webhook.brl.checkpoint': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        areasState: reqObjectArray(p.areasState, 'areasState')
      };
      const result = await brlStore.checkpointBrlAreasState(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'areas_checkpoint',
          payload: { orderId: args.orderId, areasState: args.areasState }
        });
      }
      return result;
    },

    'webhook.brl.markPaid': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken)
      };
      const result = await brlStore.markBrlOrderVerifiedPaid(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_outcome',
          payload: { phase: 'mark_paid', orderId: args.orderId, orderVerifiedPaid: true }
        });
      }
      return result;
    },

    'webhook.brl.updateEmail': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase()
      };
      const result = await brlStore.updateBrlJobCustomerEmail(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_outcome',
          payload: { phase: 'update_email', orderId: args.orderId, customerEmail: args.customerEmail }
        });
      }
      return result;
    },

    'webhook.brl.getSideEffects': async ({ params }) => {
      const p = reqParams(params);
      return brlStore.getBrlJobSideEffectState(sql, {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken)
      });
    },

    'webhook.brl.markSideEffects': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        ga4Sent: optBool(p.ga4Sent, 'ga4Sent', false),
        ga4Skipped: optBool(p.ga4Skipped, 'ga4Skipped', false),
        legacyLicenseSent: optBool(p.legacyLicenseSent, 'legacyLicenseSent', false),
        legacyLicenseSkipped: optBool(p.legacyLicenseSkipped, 'legacyLicenseSkipped', false)
      };
      const result = await brlStore.markBrlSideEffects(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'side_effect_recorded',
          payload: {
            orderId: args.orderId,
            ga4Sent: args.ga4Sent,
            ga4Skipped: args.ga4Skipped,
            legacyLicenseSent: args.legacyLicenseSent,
            legacyLicenseSkipped: args.legacyLicenseSkipped
          }
        });
      }
      return result;
    },

    'webhook.brl.saveOutcome': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        areasState: reqObjectArray(p.areasState, 'areasState'),
        overallStatus: optStatusSet(p.overallStatus, BRL_ALLOWED_STATUSES, 'overallStatus'),
        attemptCount: reqSafeInt(p.attemptCount, 'attemptCount', { min: 0, max: 1000 }),
        pollCount: reqSafeInt(p.pollCount, 'pollCount', { min: 0, max: 1000 }),
        nextRetryAt: optString(p.nextRetryAt, 'nextRetryAt', 64),
        lastError: optString(p.lastError, 'lastError', 512),
        ga4Sent: optBool(p.ga4Sent, 'ga4Sent', false),
        ga4Skipped: optBool(p.ga4Skipped, 'ga4Skipped', false),
        legacyLicenseSent: optBool(p.legacyLicenseSent, 'legacyLicenseSent', false),
        legacyLicenseSkipped: optBool(p.legacyLicenseSkipped, 'legacyLicenseSkipped', false),
        sideEffectsAttempts: optSafeInt(p.sideEffectsAttempts, 'sideEffectsAttempts', { min: 0, max: 1000 }) ?? 0,
        sideEffectsNextRetryAt: optString(p.sideEffectsNextRetryAt, 'sideEffectsNextRetryAt', 64)
      };
      const result = await brlStore.saveBrlJobOutcome(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_outcome',
          payload: {
            orderId: args.orderId,
            overallStatus: args.overallStatus,
            attemptCount: args.attemptCount,
            pollCount: args.pollCount,
            nextRetryAt: args.nextRetryAt,
            ga4Sent: args.ga4Sent,
            ga4Skipped: args.ga4Skipped,
            legacyLicenseSent: args.legacyLicenseSent,
            legacyLicenseSkipped: args.legacyLicenseSkipped
          }
        });
      }
      return result;
    },

    'webhook.brl.mirrorLegacy': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        rawOrderId: reqString(p.rawOrderId, 'rawOrderId', 256),
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase(),
        caktoProductId: optString(p.caktoProductId, 'caktoProductId', 128),
        itemIds: optStringArray(p.itemIds, 'itemIds'),
        outcome: reqPlainObj(p.outcome, 'outcome'),
        ga4Sent: optBool(p.ga4Sent, 'ga4Sent', false)
      };
      await brlStore.mirrorLegacyBrlOrderSummary(sql, args);
      await writeJournal({
        op,
        requestId,
        epoch,
        market,
        opType: 'webhook_outcome',
        payload: {
          phase: 'mirror_legacy',
          rawOrderId: args.rawOrderId,
          overallStatus: args.outcome.overallStatus || null,
          ga4Sent: args.ga4Sent
        }
      });
      return { ok: true };
    },

    'webhook.brl.legacyClaim': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase(),
        caktoProductId: optString(p.caktoProductId, 'caktoProductId', 128),
        itemIds: optStringArray(p.itemIds, 'itemIds')
      };
      const claimed = Boolean(await dbModule.claimWebhookOrder(sql, args));
      if (claimed) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_claimed',
          payload: {
            phase: 'legacy_claim',
            orderId: args.orderId,
            customerEmail: args.customerEmail,
            caktoProductId: args.caktoProductId,
            itemIds: args.itemIds
          }
        });
      }
      return { claimed };
    },

    'webhook.brl.legacyMarkResult': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const orderId = reqString(p.orderId, 'orderId', 256);
      const enrollmentStatus = optEnrollmentStatus(p.enrollmentStatus);
      const ga4Sent = optBool(p.ga4Sent, 'ga4Sent', false);
      await dbModule.markWebhookOrderResult(sql, orderId, { enrollmentStatus, ga4Sent });
      await writeJournal({
        op,
        requestId,
        epoch,
        market,
        opType: 'webhook_outcome',
        payload: { phase: 'legacy_mark', orderId, enrollmentStatus, ga4Sent }
      });
      return { ok: true };
    },

    'webhook.brl.buyerUpsert': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const record = {
        orderId: reqString(p.orderId, 'orderId', 256),
        customerEmail: optEmail(p.customerEmail),
        customerPhone: optString(p.customerPhone, 'customerPhone', 64),
        phoneLast8: optString(p.phoneLast8, 'phoneLast8', 16),
        customerName: optString(p.customerName, 'customerName', 256),
        productName: optString(p.productName, 'productName', 256),
        orderStatus: optString(p.orderStatus, 'orderStatus', 64) || 'unknown'
      };
      await dbModule.upsertBuyerDirectoryRecord(sql, record);
      await writeJournal({
        op,
        requestId,
        epoch,
        market,
        opType: 'buyer_directory_upsert',
        payload: record
      });
      return { ok: true };
    },

    'webhook.brl.claimDue': async ({ params }) => {
      const p = reqParams(params);
      const limit = optSafeInt(p.limit, 'limit', { min: 1, max: 50 }) ?? 10;
      const leaseSeconds = optSafeInt(p.leaseSeconds, 'leaseSeconds', { min: 15, max: 600 }) ?? brl.DEFAULT_BRL_RECONCILE_LEASE_SECONDS;
      return brlStore.claimDueBrlJobsForReconcile(sql, { limit, leaseSeconds });
    },

    'webhook.brl.nextDue': async () => ({
      nextDueMs: await nextDueModule.nextBrlDeliveryDue(sql)
    }),

    'webhook.usd.resolveOffer': async ({ params }) => {
      const p = reqParams(params);
      const caktoOfferId = reqString(p.caktoOfferId, 'caktoOfferId', 128);
      return dbModule.findOrderItemsByOfferId(sql, caktoOfferId);
    },

    'webhook.usd.claim': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase(),
        caktoProductId: optString(p.caktoProductId, 'caktoProductId', 128),
        itemIds: optStringArray(p.itemIds, 'itemIds'),
        areas: optAreasArray(p.areas),
        leaseSeconds: optSafeInt(p.leaseSeconds, 'leaseSeconds', { min: 15, max: 600 }),
        maxAttempts: optSafeInt(p.maxAttempts, 'maxAttempts', { min: 1, max: 50 }),
        maxPolls: optSafeInt(p.maxPolls, 'maxPolls', { min: 1, max: 100 }),
        nowIso: optString(p.nowIso, 'nowIso', 64) || undefined,
        checkLegacy: p.checkLegacy === undefined ? undefined : optBool(p.checkLegacy, 'checkLegacy', true)
      };
      const result = await usdStore.claimJobForWebhook(sql, args);
      if (shouldJournalClaim(result)) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_claimed',
          payload: {
            orderId: args.orderId,
            customerEmail: args.customerEmail,
            caktoProductId: args.caktoProductId,
            itemIds: args.itemIds,
            action: result.action
          }
        });
      }
      return result;
    },

    'webhook.usd.checkpoint': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        areasState: reqObjectArray(p.areasState, 'areasState')
      };
      const result = await usdStore.checkpointAreasState(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'areas_checkpoint',
          payload: { orderId: args.orderId, areasState: args.areasState }
        });
      }
      return result;
    },

    'webhook.usd.saveOutcome': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        leaseToken: reqUuid(p.leaseToken),
        areasState: reqObjectArray(p.areasState, 'areasState'),
        overallStatus: optStatusSet(p.overallStatus, USD_ALLOWED_STATUSES, 'overallStatus'),
        attemptCount: reqSafeInt(p.attemptCount, 'attemptCount', { min: 0, max: 1000 }),
        pollCount: reqSafeInt(p.pollCount, 'pollCount', { min: 0, max: 1000 }),
        nextRetryAt: optString(p.nextRetryAt, 'nextRetryAt', 64),
        lastError: optString(p.lastError, 'lastError', 512)
      };
      const result = await usdStore.saveJobOutcome(sql, args);
      if (result?.saved) {
        await writeJournal({
          op,
          requestId,
          epoch,
          market,
          opType: 'webhook_outcome',
          payload: {
            orderId: args.orderId,
            overallStatus: args.overallStatus,
            attemptCount: args.attemptCount,
            pollCount: args.pollCount,
            nextRetryAt: args.nextRetryAt
          }
        });
      }
      return result;
    },

    'webhook.usd.mirrorLegacy': async ({ op, requestId, epoch, market, params }) => {
      const p = reqParams(params);
      const args = {
        orderId: reqString(p.orderId, 'orderId', 256),
        customerEmail: reqString(p.customerEmail, 'customerEmail', 320).toLowerCase(),
        caktoProductId: optString(p.caktoProductId, 'caktoProductId', 128),
        itemIds: optStringArray(p.itemIds, 'itemIds'),
        outcome: reqPlainObj(p.outcome, 'outcome')
      };
      await usdStore.mirrorLegacyOrderSummary(sql, args);
      await writeJournal({
        op,
        requestId,
        epoch,
        market,
        opType: 'webhook_outcome',
        payload: {
          phase: 'mirror_legacy',
          orderId: args.orderId,
          overallStatus: args.outcome.overallStatus || null
        }
      });
      return { ok: true };
    },

    'webhook.usd.claimDue': async ({ params }) => {
      const p = reqParams(params);
      const limit = optSafeInt(p.limit, 'limit', { min: 1, max: 50 }) ?? 10;
      const leaseSeconds = optSafeInt(p.leaseSeconds, 'leaseSeconds', { min: 15, max: 600 }) ?? usd.DEFAULT_RECONCILE_LEASE_SECONDS;
      return usdStore.claimDueJobsForReconcile(sql, { limit, leaseSeconds });
    },

    'webhook.usd.nextDue': async () => ({
      nextDueMs: await nextDueModule.nextUsdDeliveryDue(sql)
    })
  });
}
