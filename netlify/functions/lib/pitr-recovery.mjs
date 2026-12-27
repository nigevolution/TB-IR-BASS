import crypto from 'node:crypto';
import { verifyAndDecryptJournal } from './encrypted-journal.mjs';

const GENESIS_HASH = '0'.repeat(64);
const HEX64_RE = /^[a-f0-9]{64}$/;
const TERMINAL_OUTCOMES = Object.freeze(new Set([
  'enrolled_v3',
  'exhausted',
  'invite_timeout_manual',
  'invite_manual_required',
  'order_not_paid'
]));

function codedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX64_RE.test(a) || !HEX64_RE.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function validateBaseHead(manifest) {
  if (!isPlainObject(manifest) || !isPlainObject(manifest.journalHead)) {
    throw codedError('Manifest journalHead is required', 'pitr_invalid_manifest');
  }
  const { seq, hash } = manifest.journalHead;
  if (!Number.isSafeInteger(seq) || seq < 0 || typeof hash !== 'string' || !HEX64_RE.test(hash)) {
    throw codedError('Manifest journalHead is invalid', 'pitr_invalid_manifest');
  }
  return { seq, hash };
}

function verifyJournalFromCutoff(journalEntries, keysById, baseHead) {
  if (!Array.isArray(journalEntries)) {
    throw codedError('journalEntries must be an array', 'pitr_invalid_journal');
  }
  if (journalEntries.length === 0) {
    if (baseHead.seq > 0) {
      throw codedError('Journal is empty but manifest requires checkpoint', 'pitr_journal_gap');
    }
    return { records: [], lastSeq: 0, lastHash: GENESIS_HASH };
  }

  const first = journalEntries[0];
  if (!isPlainObject(first) || !Number.isSafeInteger(first.seq) || first.seq < 1) {
    throw codedError('Invalid first journal entry', 'pitr_journal_gap');
  }

  if (baseHead.seq === 0) {
    if (first.seq !== 1) {
      throw codedError('Journal gap before sequence 1', 'pitr_journal_gap');
    }
    return verifyAndDecryptJournal({
      entries: journalEntries,
      keysById,
      expectedGenesisPrevHash: GENESIS_HASH,
      startSeq: 1
    });
  }

  if (first.seq === baseHead.seq + 1) {
    if (!hashesEqual(first.prevHash, baseHead.hash)) {
      throw codedError('Journal prevHash does not match manifest checkpoint', 'pitr_journal_gap');
    }
    return verifyAndDecryptJournal({
      entries: journalEntries,
      keysById,
      expectedGenesisPrevHash: baseHead.hash,
      startSeq: first.seq
    });
  }

  if (first.seq > baseHead.seq + 1) {
    throw codedError('Journal gap detected after manifest checkpoint', 'pitr_journal_gap');
  }

  const expectedGenesisPrevHash = first.seq === 1 ? GENESIS_HASH : first.prevHash;
  const verified = verifyAndDecryptJournal({
    entries: journalEntries,
    keysById,
    expectedGenesisPrevHash,
    startSeq: first.seq
  });
  const anchor = verified.records.find((r) => r.seq === baseHead.seq);
  if (!anchor || !hashesEqual(anchor.entryHash, baseHead.hash)) {
    throw codedError('Manifest checkpoint entry hash mismatch in journal', 'pitr_journal_gap');
  }
  return verified;
}

function orderKeyFromRecord(record) {
  const payload = isPlainObject(record?.payload) ? record.payload : null;
  const market = typeof record?.market === 'string' && record.market ? record.market : null;
  const orderId = payload?.orderId;
  if (typeof orderId === 'string' && orderId) {
    if (market && orderId.startsWith(`${market}:`)) return orderId;
    return market ? `${market}:${orderId}` : orderId;
  }
  const rawOrderId = payload?.rawOrderId;
  if (typeof rawOrderId === 'string' && rawOrderId) {
    if (market && rawOrderId.startsWith(`${market}:`)) return rawOrderId;
    return market ? `${market}:${rawOrderId}` : rawOrderId;
  }
  return null;
}

function extractWebhookOutcome(payload) {
  if (!isPlainObject(payload)) return null;
  if (typeof payload.overallStatus === 'string') return payload.overallStatus;
  if (payload.phase === 'legacy_mark') {
    if (typeof payload.enrollmentStatus === 'string') return payload.enrollmentStatus;
    if (isPlainObject(payload.enrollmentStatus) && typeof payload.enrollmentStatus.status === 'string') {
      return payload.enrollmentStatus.status;
    }
    return null;
  }
  if (typeof payload.enrollmentStatus === 'string') return payload.enrollmentStatus;
  if (isPlainObject(payload.enrollmentStatus) && typeof payload.enrollmentStatus.status === 'string') {
    return payload.enrollmentStatus.status;
  }
  return null;
}

function isUncertainDeltaSideEffect(payload) {
  if (!isPlainObject(payload)) return true;
  return (
    payload.ambiguous === true
    || payload.state === 'ambiguous'
    || payload.state === 'pending_unknown'
    || payload.state === 'uncertain'
    || payload.status === 'uncertain'
    || payload.confirmed === false
    || payload.sideEffectConfirmed === null
  );
}

function isUncertainOperation(op) {
  if (!isPlainObject(op)) return false;
  if (op.state === 'uncertain' || op.status === 'uncertain') return true;
  if (op.opType === 'side_effect_recorded') {
    if (
      op.ambiguous === true
      || op.state === 'ambiguous'
      || op.state === 'pending_unknown'
      || op.sideEffectConfirmed === null
      || op.confirmed === false
      || (op.confirmed === undefined && op.sideEffectConfirmed === undefined)
    ) {
      return true;
    }
  }
  return false;
}

function collectUncertainOperations(activeOperations) {
  if (activeOperations === undefined || activeOperations === null) {
    return [];
  }
  if (!isPlainObject(activeOperations)) {
    throw codedError('activeOperations must be a plain object', 'pitr_invalid_operations');
  }
  const uncertainIds = [];
  for (const [opId, op] of Object.entries(activeOperations)) {
    if (isUncertainOperation(op)) {
      uncertainIds.push(opId);
    }
  }
  uncertainIds.sort();
  return uncertainIds;
}

export function buildPitrRecoveryPlan({
  manifest,
  journalEntries,
  keysById,
  walSegments = [],
  rpoEvaluation = null,
  activeOperations = {}
} = {}) {
  const baseHead = validateBaseHead(manifest);
  if (!Array.isArray(walSegments)) {
    throw codedError('walSegments must be an array', 'pitr_invalid_wal_list');
  }
  const verified = verifyJournalFromCutoff(journalEntries, keysById, baseHead);
  const deltaRecords = verified.records.filter((r) => r.seq > baseHead.seq);

  const completedOrderKeys = new Set();
  const pendingOrderKeys = new Set();
  const sideEffectsRecordedByOrder = new Map();
  const uncertainOperationIdSet = new Set();
  const cartCheckoutsToReplay = [];
  const buyerDirectoryToReplay = [];

  for (const record of deltaRecords) {
    const orderKey = orderKeyFromRecord(record);
    if (record.opType === 'webhook_outcome') {
      const phase = record.payload?.phase;
      if (phase === 'mark_paid' || phase === 'update_email') {
        if (orderKey && !completedOrderKeys.has(orderKey)) {
          pendingOrderKeys.add(orderKey);
        }
        continue;
      }
      const outcome = extractWebhookOutcome(record.payload);
      if (orderKey && typeof outcome === 'string' && TERMINAL_OUTCOMES.has(outcome)) {
        completedOrderKeys.add(orderKey);
        pendingOrderKeys.delete(orderKey);
      } else if (orderKey && !completedOrderKeys.has(orderKey)) {
        pendingOrderKeys.add(orderKey);
      }
    } else if (record.opType === 'side_effect_recorded') {
      const trackKey = orderKey || record.idempotencyKey || `seq:${record.seq}`;
      const list = sideEffectsRecordedByOrder.get(trackKey) || [];
      const uncertain = isUncertainDeltaSideEffect(record.payload);
      list.push({
        seq: record.seq,
        idempotencyKey: record.idempotencyKey ?? null,
        uncertain
      });
      sideEffectsRecordedByOrder.set(trackKey, list);
      if (uncertain) {
        uncertainOperationIdSet.add(record.idempotencyKey || orderKey || `side_effect:${record.seq}`);
      }
      if (orderKey && !completedOrderKeys.has(orderKey)) {
        pendingOrderKeys.add(orderKey);
      }
    } else if (
      record.opType === 'webhook_claimed'
      || record.opType === 'areas_checkpoint'
    ) {
      if (orderKey && !completedOrderKeys.has(orderKey)) {
        pendingOrderKeys.add(orderKey);
      }
    } else if (record.opType === 'cart_checkout_saved') {
      cartCheckoutsToReplay.push({
        seq: record.seq,
        market: record.market,
        idempotencyKey: record.idempotencyKey,
        payload: record.payload
      });
    } else if (record.opType === 'buyer_directory_upsert') {
      buyerDirectoryToReplay.push({
        seq: record.seq,
        market: record.market,
        idempotencyKey: record.idempotencyKey,
        payload: record.payload
      });
    }
  }

  for (const doneKey of completedOrderKeys) {
    pendingOrderKeys.delete(doneKey);
  }

  for (const opId of collectUncertainOperations(activeOperations)) {
    uncertainOperationIdSet.add(opId);
  }
  const uncertainOperationIds = [...uncertainOperationIdSet].sort();

  return {
    ok: true,
    manifestId: manifest.manifestId ?? null,
    baseJournalHead: baseHead,
    latestJournalHead: { seq: verified.lastSeq, hash: verified.lastHash },
    deltaCount: deltaRecords.length,
    deltaRecords,
    completedOrderKeys: [...completedOrderKeys].sort(),
    pendingOrderKeys: [...pendingOrderKeys].sort(),
    uncertainOperationIds,
    sideEffectsRecordedByOrder: Object.fromEntries(sideEffectsRecordedByOrder),
    cartCheckoutsToReplay,
    buyerDirectoryToReplay,
    replayBlocked: uncertainOperationIds.length > 0,
    forcePreflight: true,
    walAvailableCount: walSegments.length,
    rpoBreached: rpoEvaluation ? Boolean(rpoEvaluation.rpoBreached) : null,
    rpoReason: rpoEvaluation?.reason ?? null
  };
}
