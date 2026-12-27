#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createOciRecoveryStore } from '../netlify/functions/lib/oci-recovery-store.mjs';
import {
  abortNeonFailover,
  beginNeonFailover,
  beginOracleFailback,
  casUpdateOwnershipState,
  completeNeonFailover,
  completeOracleFailback,
  createMemoryOwnershipStore,
  evaluateFailoverEligibility,
  isPlainOperationsObject,
  readOwnershipState,
  releaseDeliveryOperation
} from '../netlify/functions/lib/ownership-controller.mjs';

const DEFAULT_OWNERSHIP_STORE_NAME = 'tb-delivery-ownership-v1';
const DEFAULT_MAX_CAS_RETRIES = 3;
const VALID_BACKENDS = new Set(['oracle-local', 'neon']);
const VALID_ACTIONS = new Set([
  'status',
  'bootstrap',
  'begin-failover',
  'abort-failover',
  'complete-failover',
  'begin-failback',
  'complete-failback',
  'reconcile-op'
]);

const isSafeEpoch = (epoch) =>
  Number.isSafeInteger(epoch) && epoch >= 1 && epoch < Number.MAX_SAFE_INTEGER;

function isValidOwnershipState(state) {
  if (
    state?.version !== 1 ||
    !isSafeEpoch(state.epoch) ||
    !VALID_BACKENDS.has(state.backend) ||
    !isPlainOperationsObject(state.operations)
  ) {
    return false;
  }
  if (state.status === 'active') return true;
  if (state.status === 'switching') {
    return (
      VALID_BACKENDS.has(state.target) &&
      state.target !== state.backend &&
      Number.isFinite(state.switchStartedAt)
    );
  }
  return false;
}

function summarizeOperations(operations) {
  const activeOps = [];
  const uncertainOps = [];
  if (!isPlainOperationsObject(operations)) {
    return { activeOps, uncertainOps };
  }
  for (const [id, op] of Object.entries(operations)) {
    if (!op || typeof op !== 'object') continue;
    const base = {
      id,
      epoch: Number.isSafeInteger(op.epoch) ? op.epoch : null,
      backend: VALID_BACKENDS.has(op.backend) ? op.backend : null,
      market: op.market === 'brl' || op.market === 'usd' ? op.market : null,
      startedAt: Number.isFinite(op.startedAt) ? op.startedAt : null
    };
    if (op.state === 'uncertain') {
      uncertainOps.push({
        ...base,
        uncertainAt: Number.isFinite(op.uncertainAt) ? op.uncertainAt : null,
        uncertainReason: typeof op.uncertainReason === 'string' ? op.uncertainReason : 'ambiguous_external_effect'
      });
    } else {
      activeOps.push(base);
    }
  }
  return { activeOps, uncertainOps };
}

function hasUncertainOps(state) {
  if (!isPlainOperationsObject(state?.operations)) return false;
  return Object.values(state.operations).some((op) => op?.state === 'uncertain');
}

function failReasonFromError(err, fallback) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('unresolved uncertain')) return 'unresolved_uncertain_operations';
  if (msg.includes('unresolved operations')) return 'unresolved_operations';
  if (msg.includes('inactive source')) return 'invalid_source_state';
  if (msg.includes('insufficient evidence')) return 'insufficient_evidence';
  if (msg.includes('recovery proof')) return 'recovery_proof_missing';
  if (msg.includes('abort proof')) return 'abort_proof_missing';
  if (msg.includes('epoch mismatch')) return 'operation_epoch_mismatch';
  return fallback;
}

async function applyCasMutation({ store, maxCasRetries = DEFAULT_MAX_CAS_RETRIES, evaluate }) {
  for (let attempt = 0; attempt < maxCasRetries; attempt += 1) {
    let cur;
    try {
      cur = await readOwnershipState(store);
    } catch {
      return { ok: false, reason: 'ownership_unavailable' };
    }
    if (!cur.state) return { ok: false, reason: 'missing_state' };
    if (!cur.etag) return { ok: false, reason: 'missing_etag' };
    const step = evaluate(cur.state);
    if (!step.ok) return { ok: false, reason: step.reason };
    let cas;
    try {
      cas = await casUpdateOwnershipState(store, {
        expectedEtag: cur.etag,
        nextState: step.nextState
      });
    } catch {
      return { ok: false, reason: 'ownership_unavailable' };
    }
    if (cas.updated) {
      return { ok: true, state: step.nextState, etag: cas.etag };
    }
  }
  return { ok: false, reason: 'cas_conflict' };
}

export async function inspectOwnership({ store }) {
  const { state, etag } = await readOwnershipState(store);
  const valid = Boolean(state && etag && isValidOwnershipState(state));
  const { activeOps, uncertainOps } = summarizeOperations(state?.operations);
  return { state, etag, valid, uncertainOps, activeOps };
}

export async function bootstrapOwnership({ store, backend = 'oracle-local', epoch = 1 } = {}) {
  if (!VALID_BACKENDS.has(backend) || !isSafeEpoch(epoch)) {
    return { ok: false, reason: 'invalid_bootstrap_params' };
  }
  const nextState = { version: 1, epoch, status: 'active', backend, operations: {} };
  try {
    const cas = await casUpdateOwnershipState(store, { expectedEtag: null, nextState });
    if (!cas.updated) return { ok: false, reason: 'already_exists' };
    return { ok: true, state: nextState, etag: cas.etag };
  } catch {
    return { ok: false, reason: 'ownership_unavailable' };
  }
}

export async function transitionFailoverToNeon({
  store,
  checks,
  pendingDeliveries,
  now = Date.now(),
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      const eligibility = evaluateFailoverEligibility({ state, checks, pendingDeliveries, now });
      if (!eligibility.eligible) return { ok: false, reason: eligibility.reason };
      if (hasUncertainOps(state)) return { ok: false, reason: 'unresolved_uncertain_operations' };
      try {
        return {
          ok: true,
          nextState: beginNeonFailover(state, { checks, pending: pendingDeliveries, now })
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'insufficient_evidence') };
      }
    }
  });
}

export async function abortFailoverToOracle({
  store,
  epoch,
  oracleRecovered,
  sourceNeverFenced,
  now = Date.now(),
  reason,
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      try {
        return {
          ok: true,
          nextState: abortNeonFailover(state, { epoch, oracleRecovered, sourceNeverFenced, now, reason })
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'abort_proof_missing') };
      }
    }
  });
}

export async function finalizeFailoverToNeon({
  store,
  epoch,
  sourceFenced,
  restored,
  reconciled,
  checkpointDigest,
  now = Date.now(),
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      try {
        return {
          ok: true,
          nextState: completeNeonFailover(state, { epoch, sourceFenced, restored, reconciled, checkpointDigest, now })
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'recovery_proof_missing') };
      }
    }
  });
}

export async function transitionFailbackToOracle({
  store,
  checks,
  oracleHealthy,
  now = Date.now(),
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      try {
        return {
          ok: true,
          nextState: beginOracleFailback(state, { checks, oracleHealthy, now })
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'insufficient_evidence') };
      }
    }
  });
}

export async function finalizeFailbackToOracle({
  store,
  epoch,
  sourceFenced,
  restored,
  reconciled,
  deltaSynced,
  checkpointDigest,
  now = Date.now(),
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      try {
        return {
          ok: true,
          nextState: completeOracleFailback(state, {
            epoch,
            sourceFenced,
            restored,
            reconciled,
            deltaSynced,
            checkpointDigest,
            now
          })
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'recovery_proof_missing') };
      }
    }
  });
}

export async function reconcileUncertainOperation({
  store,
  id,
  epoch,
  outcome,
  now = Date.now(),
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES
} = {}) {
  if (outcome !== 'reconciled') {
    return { ok: false, reason: 'reconciled_outcome_required' };
  }
  if (!Number.isFinite(now)) {
    return { ok: false, reason: 'invalid_reconcile_params' };
  }
  return applyCasMutation({
    store,
    maxCasRetries,
    evaluate: (state) => {
      if (!isPlainOperationsObject(state.operations) || !Object.hasOwn(state.operations, id)) {
        return { ok: false, reason: 'operation_not_found' };
      }
      if (state.operations[id]?.state !== 'uncertain') {
        return { ok: false, reason: 'operation_not_uncertain' };
      }
      try {
        const released = releaseDeliveryOperation(state, { id, epoch, outcome });
        return {
          ok: true,
          nextState: {
            ...released,
            lastReconciledOp: { id, epoch, at: now }
          }
        };
      } catch (err) {
        return { ok: false, reason: failReasonFromError(err, 'operation_epoch_mismatch') };
      }
    }
  });
}

function createDryRunStoreWrapper(baseStore) {
  return {
    key: baseStore.key || 'owner',
    getWithMetadata: (...args) => baseStore.getWithMetadata(...args),
    async setJSON(_key, _data, options = {}) {
      const cur = await readOwnershipState(baseStore);
      if (options.onlyIfNew && cur.state !== null) return { modified: false };
      if (options.onlyIfMatch && (!cur.etag || cur.etag !== options.onlyIfMatch)) return { modified: false };
      return { modified: true, etag: 'dry-run' };
    }
  };
}

function parseOptionalInt(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  return Number.isSafeInteger(num) ? num : NaN;
}

function parseCliPayload(raw) {
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid_payload_json');
  }
  return parsed;
}

function resolveCliStore({ env, injectedStore, dryRun }) {
  if (injectedStore) {
    return dryRun ? createDryRunStoreWrapper(injectedStore) : injectedStore;
  }
  const url = String(env?.TB_OCI_RECOVERY_URL || '').trim();
  if (!url) {
    if (dryRun) return createDryRunStoreWrapper(createMemoryOwnershipStore());
    return null;
  }
  const remote = createOciRecoveryStore({ url, name: DEFAULT_OWNERSHIP_STORE_NAME });
  return dryRun ? createDryRunStoreWrapper(remote) : remote;
}

async function dispatchCliAction(action, store, values, payload) {
  const epoch = parseOptionalInt(values.epoch) ?? payload.epoch;
  const now = parseOptionalInt(values.now) ?? payload.now;
  switch (action) {
    case 'status':
      return inspectOwnership({ store });
    case 'bootstrap':
      return bootstrapOwnership({
        store,
        backend: values.backend || payload.backend || 'oracle-local',
        epoch: epoch ?? 1
      });
    case 'begin-failover':
      return transitionFailoverToNeon({
        store,
        checks: payload.checks,
        pendingDeliveries: payload.pendingDeliveries,
        now: now ?? Date.now()
      });
    case 'abort-failover':
      return abortFailoverToOracle({
        store,
        epoch,
        oracleRecovered: payload.oracleRecovered,
        sourceNeverFenced: payload.sourceNeverFenced,
        reason: values.reason || payload.reason,
        now: now ?? Date.now()
      });
    case 'complete-failover':
      return finalizeFailoverToNeon({
        store,
        epoch,
        sourceFenced: payload.sourceFenced,
        restored: payload.restored,
        reconciled: payload.reconciled,
        checkpointDigest: payload.checkpointDigest,
        now: now ?? Date.now()
      });
    case 'begin-failback':
      return transitionFailbackToOracle({
        store,
        checks: payload.checks,
        oracleHealthy: payload.oracleHealthy,
        now: now ?? Date.now()
      });
    case 'complete-failback':
      return finalizeFailbackToOracle({
        store,
        epoch,
        sourceFenced: payload.sourceFenced,
        restored: payload.restored,
        reconciled: payload.reconciled,
        deltaSynced: payload.deltaSynced,
        checkpointDigest: payload.checkpointDigest,
        now: now ?? Date.now()
      });
    case 'reconcile-op':
      return reconcileUncertainOperation({
        store,
        id: values.id || payload.id,
        epoch,
        outcome: values.outcome !== undefined ? values.outcome : payload.outcome,
        now: now ?? Date.now()
      });
    default:
      return { ok: false, reason: 'invalid_action' };
  }
}

export async function runFailoverCtlCli(
  argv = process.argv.slice(2),
  {
    env = process.env,
    store: injectedStore = null,
    stdout = (text) => process.stdout.write(text),
    stderr = (text) => process.stderr.write(text)
  } = {}
) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        action: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        backend: { type: 'string' },
        epoch: { type: 'string' },
        id: { type: 'string' },
        outcome: { type: 'string' },
        reason: { type: 'string' },
        now: { type: 'string' },
        'payload-json': { type: 'string' }
      }
    }));
  } catch {
    stderr(`${JSON.stringify({ ok: false, reason: 'invalid_cli_args' })}\n`);
    return 1;
  }

  const action = values.action;
  const dryRun = Boolean(values['dry-run']);
  if (!VALID_ACTIONS.has(action)) {
    stderr(`${JSON.stringify({ ok: false, reason: 'invalid_action' })}\n`);
    return 1;
  }

  let payload;
  try {
    payload = parseCliPayload(values['payload-json']);
  } catch {
    stderr(`${JSON.stringify({ ok: false, reason: 'invalid_payload_json' })}\n`);
    return 1;
  }

  let store;
  try {
    store = resolveCliStore({ env, injectedStore, dryRun });
  } catch {
    stderr(`${JSON.stringify({ ok: false, reason: 'oci_recovery_store_invalid' })}\n`);
    return 1;
  }
  if (!store) {
    stderr(`${JSON.stringify({ ok: false, reason: 'oci_recovery_url_missing' })}\n`);
    return 1;
  }

  try {
    const result = await dispatchCliAction(action, store, values, payload);
    const out = action === 'status' ? { ok: Boolean(result.valid), action, dryRun, ...result } : { action, dryRun, ...result };
    stdout(`${JSON.stringify(out)}\n`);
    return out.ok === false ? 1 : 0;
  } catch {
    stderr(`${JSON.stringify({ ok: false, action, reason: 'ownership_unavailable' })}\n`);
    return 1;
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const code = await runFailoverCtlCli();
  process.exitCode = code;
}
