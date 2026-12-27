import { createOciRecoveryStore } from './oci-recovery-store.mjs';
// Ownership CAS controller: pure transition helpers, strong compare-and-set
// persistence, and fenced delivery execution. Uncertain effects are retained in
// operations until explicitly reconciled; never auto-release or auto-retry.
import crypto from 'node:crypto';
import {
  acquireDeliveryOperation,
  releaseDeliveryOperation,
  beginNeonFailover,
  completeNeonFailover,
} from './failover-transition.mjs';
import { getEnv } from './env.mjs';
import { resolveDatabaseBackend } from './oracle-local-sql.mjs';

export {
  acquireDeliveryOperation,
  releaseDeliveryOperation,
  beginNeonFailover,
  completeNeonFailover,
};

const DEFAULT_STORE_NAME = 'tb-delivery-ownership-v1';
const DEFAULT_OWNER_KEY = 'owner';
const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_MAX_CAS_RETRIES = 3;
const VALID_BACKENDS = new Set(['oracle-local', 'neon']);
const VALID_MARKETS = new Set(['brl', 'usd']);
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const CAKTO_ERROR_RE = /^(?:cakto_|http_|rate_limit)/i;

export const isPlainOperationsObject = (ops) =>
  Boolean(ops) &&
  typeof ops === 'object' &&
  !Array.isArray(ops) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(ops));

const safeEpoch = (epoch) =>
  Number.isSafeInteger(epoch) && epoch > 0 && epoch < Number.MAX_SAFE_INTEGER;

const validControllerState = (s) =>
  s?.version === 1 &&
  safeEpoch(s.epoch) &&
  VALID_BACKENDS.has(s.backend) &&
  isPlainOperationsObject(s.operations);

const idOK = (id) =>
  typeof id === 'string' && ID_RE.test(id) && !FORBIDDEN_IDS.has(id);

const sanitizeReason = (reason, fallback) => {
  if (typeof reason !== 'string') return fallback;
  const cleaned = reason
    .replace(/[^a-zA-Z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
};

const blocked = (skipped) => ({
  admitted: false,
  skipped,
  statusCode: 503,
  failureKind: 'ownership_blocked',
});

async function withTimeout(fn, timeoutMs, message) {
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  let timer;
  const work = Promise.resolve().then(fn);
  work.catch(() => {});
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), limit);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function abortNeonFailover(s, p = {}) {
  if (
    !validControllerState(s) ||
    s.status !== 'switching' ||
    s.backend !== 'oracle-local' ||
    s.target !== 'neon' ||
    !p ||
    !safeEpoch(p.epoch) ||
    p.epoch !== s.epoch ||
    p.oracleRecovered !== true ||
    p.sourceNeverFenced !== true ||
    !Number.isFinite(p.now) ||
    !Number.isFinite(s.switchStartedAt) ||
    p.now < s.switchStartedAt
  ) {
    throw new Error('abort proof missing');
  }
  const { target, switchStartedAt, ...rest } = s;
  return {
    ...rest,
    status: 'active',
    backend: 'oracle-local',
    operations: { ...s.operations },
    lastSwitchAbort: {
      at: p.now,
      reason: sanitizeReason(p.reason, 'oracle_recovered'),
    },
  };
}

export function beginOracleFailback(s, p = {}) {
  if (!validControllerState(s) || s.status !== 'active' || s.backend !== 'neon') {
    throw new Error('inactive source');
  }
  if (Object.values(s.operations).some((op) => op?.state === 'uncertain')) {
    throw new Error('unresolved uncertain operations');
  }
  const { checks, oracleHealthy, now } = p || {};
  if (
    oracleHealthy !== true ||
    !Number.isFinite(now) ||
    !Array.isArray(checks) ||
    checks.length < 3 ||
    checks.some(
      (x, i) =>
        !idOK(x?.id) ||
        !Number.isFinite(x.at) ||
        x.at > now ||
        (i > 0 && x.at <= checks[i - 1].at)
    )
  ) {
    throw new Error('insufficient evidence');
  }
  const last = checks.slice(-3);
  if (
    last.some((x) => x.status !== 'reachable' || now - x.at > 120000) ||
    new Set(last.map((x) => x.id)).size !== 3 ||
    last[1].at - last[0].at < 15000 ||
    last[2].at - last[1].at < 15000 ||
    last[2].at - last[0].at < 60000
  ) {
    throw new Error('insufficient evidence');
  }
  return {
    ...s,
    status: 'switching',
    target: 'oracle-local',
    switchStartedAt: now,
  };
}

export function completeOracleFailback(s, p = {}) {
  if (
    !validControllerState(s) ||
    s.status !== 'switching' ||
    s.backend !== 'neon' ||
    s.target !== 'oracle-local' ||
    !p ||
    !safeEpoch(p.epoch) ||
    p.epoch !== s.epoch ||
    p.sourceFenced !== true ||
    p.restored !== true ||
    p.reconciled !== true ||
    p.deltaSynced !== true ||
    typeof p.checkpointDigest !== 'string' ||
    !DIGEST_RE.test(p.checkpointDigest) ||
    !Number.isFinite(p.now) ||
    !Number.isFinite(s.switchStartedAt) ||
    p.now < s.switchStartedAt
  ) {
    throw new Error('recovery proof missing');
  }
  if (Object.keys(s.operations).length > 0) {
    throw new Error('unresolved operations');
  }
  const { target, switchStartedAt, ...rest } = s;
  return {
    ...rest,
    epoch: s.epoch + 1,
    status: 'active',
    backend: 'oracle-local',
    checkpointDigest: p.checkpointDigest,
    switchedAt: p.now,
  };
}

export function markOperationUncertain(s, p = {}) {
  const { id, epoch, reason = 'ambiguous_external_effect', now } = p || {};
  const op =
    validControllerState(s) && idOK(id) && Object.hasOwn(s.operations, id)
      ? s.operations[id]
      : null;
  if (
    !op ||
    typeof op !== 'object' ||
    !safeEpoch(epoch) ||
    epoch !== s.epoch ||
    op.epoch !== epoch ||
    !Number.isFinite(now)
  ) {
    throw new Error('invalid uncertain operation');
  }
  return {
    ...s,
    operations: {
      ...s.operations,
      [id]: {
        ...op,
        state: 'uncertain',
        uncertainReason: sanitizeReason(reason, 'ambiguous_external_effect'),
        uncertainAt: now,
      },
    },
  };
}

export function evaluateFailoverEligibility({
  state,
  checks,
  pendingDeliveries,
  now,
} = {}) {
  if (
    state?.version === 1 &&
    VALID_BACKENDS.has(state.backend) &&
    isPlainOperationsObject(state.operations) &&
    typeof state.epoch === 'number' &&
    state.epoch >= Number.MAX_SAFE_INTEGER
  ) {
    return { eligible: false, reason: 'epoch_overflow_risk' };
  }
  if (!validControllerState(state)) {
    return { eligible: false, reason: 'invalid_state' };
  }
  if (state.status !== 'active') {
    return {
      eligible: false,
      reason: state.status === 'switching' ? 'already_switching' : 'state_not_active',
    };
  }
  if (state.backend !== 'oracle-local') {
    return { eligible: false, reason: 'not_oracle_owner' };
  }
  if (pendingDeliveries !== true) {
    return { eligible: false, reason: 'no_pending_deliveries' };
  }
  if (
    Array.isArray(checks) &&
    checks.some((x) => typeof x?.status === 'string' && CAKTO_ERROR_RE.test(x.status))
  ) {
    return { eligible: false, reason: 'cakto_error_ignored' };
  }
  try {
    beginNeonFailover(state, { checks, pending: pendingDeliveries, now });
    return { eligible: true, reason: 'confirmed_oracle_outage' };
  } catch {
    return { eligible: false, reason: 'insufficient_evidence' };
  }
}

export function createMemoryOwnershipStore(initialState = null, { onBeforeSet } = {}) {
  const entries = new Map();
  let seq = 0;
  if (initialState !== null && initialState !== undefined) {
    seq = 1;
    entries.set(DEFAULT_OWNER_KEY, {
      data: structuredClone(initialState),
      etag: '1',
    });
  }
  const store = {
    key: DEFAULT_OWNER_KEY,
    async getWithMetadata(key = DEFAULT_OWNER_KEY) {
      const entry = entries.get(key);
      if (!entry) return null;
      return { data: structuredClone(entry.data), etag: entry.etag, metadata: {} };
    },
    async setJSON(key = DEFAULT_OWNER_KEY, data, options = {}) {
      const hasOnlyIfNew = options?.onlyIfNew === true;
      const hasOnlyIfMatch =
        options !== null && typeof options === 'object' && 'onlyIfMatch' in options && options.onlyIfMatch !== undefined;
      if (hasOnlyIfNew && hasOnlyIfMatch) {
        throw new TypeError('onlyIfNew and onlyIfMatch are mutually exclusive');
      }
      const snapshot = structuredClone(data);
      if (typeof onBeforeSet === 'function') {
        await onBeforeSet({
          key,
          value: structuredClone(snapshot),
          options: { ...options },
          store,
        });
      }
      const current = entries.get(key) || null;
      if (hasOnlyIfNew && current !== null) {
        return { modified: false };
      }
      if (
        hasOnlyIfMatch &&
        (current === null ||
          typeof options.onlyIfMatch !== 'string' ||
          !options.onlyIfMatch ||
          current.etag !== options.onlyIfMatch)
      ) {
        return { modified: false };
      }
      seq += 1;
      const etag = String(seq);
      entries.set(key, { data: snapshot, etag });
      return { modified: true, etag };
    },
  };
  return store;
}

export function createBlobOwnershipStore({
  getStoreFn,
  storeName = DEFAULT_STORE_NAME,
  key = DEFAULT_OWNER_KEY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const resolveStore = async () => {
    let fn = getStoreFn;
    if (typeof fn !== 'function' && getEnv('TB_OCI_RECOVERY_URL')) {
      return createOciRecoveryStore({url:getEnv('TB_OCI_RECOVERY_URL'),name:storeName});
    }
    if (typeof fn !== 'function') {
      const mod = await import('@netlify/blobs');
      fn = mod.getStore;
    }
    return fn({ name: storeName, consistency: 'strong' });
  };
  return {
    key,
    async getWithMetadata(targetKey = key, options = {}) {
      return withTimeout(
        async () => {
          const blobStore = await resolveStore();
          return blobStore.getWithMetadata(targetKey, {
            ...options,
            type: 'json',
            consistency: 'strong',
          });
        },
        timeoutMs,
        'owner read timeout'
      );
    },
    async setJSON(targetKey = key, data, options = {}) {
      return withTimeout(
        async () => {
          const blobStore = await resolveStore();
          return blobStore.setJSON(targetKey, data, options);
        },
        timeoutMs,
        'owner cas timeout'
      );
    },
  };
}

export async function readOwnershipState(
  store,
  { key, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  if (!store || typeof store.getWithMetadata !== 'function') {
    throw new TypeError('ownership store required');
  }
  const targetKey = key || store.key || DEFAULT_OWNER_KEY;
  const res = await withTimeout(
    () => store.getWithMetadata(targetKey, { type: 'json', consistency: 'strong' }),
    timeoutMs,
    'owner read timeout'
  );
  if (!res) return { state: null, etag: null };
  return {
    state: res.data ?? null,
    etag: typeof res.etag === 'string' && res.etag.length > 0 ? res.etag : null,
  };
}

export async function casUpdateOwnershipState(
  store,
  { expectedEtag, nextState, key, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  if (!store || typeof store.setJSON !== 'function') {
    throw new TypeError('ownership store required');
  }
  if (expectedEtag != null && (typeof expectedEtag !== 'string' || !expectedEtag)) {
    return { updated: false, conflict: true, etag: null };
  }
  const targetKey = key || store.key || DEFAULT_OWNER_KEY;
  const options =
    expectedEtag != null ? { onlyIfMatch: expectedEtag } : { onlyIfNew: true };
  const res = await withTimeout(
    () => store.setJSON(targetKey, nextState, options),
    timeoutMs,
    'owner cas timeout'
  );
  const updated =
    res?.modified === true ||
    (res?.modified === undefined && typeof res?.etag === 'string' && res.etag.length > 0);
  if (!updated) return { updated: false, conflict: true, etag: null };
  return {
    updated: true,
    conflict: false,
    etag: typeof res?.etag === 'string' && res.etag.length > 0 ? res.etag : null,
  };
}

async function mutateExistingViaCas({ store, maxCasRetries, transform }) {
  for (let attempt = 0; attempt < maxCasRetries; attempt += 1) {
    let cur;
    try {
      cur = await readOwnershipState(store);
    } catch {
      return { ok: false, reason: 'ownership_unavailable' };
    }
    if (!cur.state || !cur.etag) {
      return { ok: false, reason: !cur.state ? 'missing_state' : 'missing_etag' };
    }
    let nextState;
    try {
      nextState = transform(cur.state);
    } catch {
      return { ok: false, reason: 'state_mismatch' };
    }
    let cas;
    try {
      cas = await casUpdateOwnershipState(store, {
        expectedEtag: cur.etag,
        nextState,
      });
    } catch {
      return { ok: false, reason: 'ownership_unavailable' };
    }
    if (cas.updated) return { ok: true, state: nextState, etag: cas.etag };
  }
  return { ok: false, reason: 'cas_conflict' };
}

async function acquireViaCas({ store, backend, market, opId, now, maxCasRetries }) {
  for (let attempt = 0; attempt < maxCasRetries; attempt += 1) {
    let cur;
    try {
      cur = await readOwnershipState(store);
    } catch {
      return blocked('ownership_unavailable');
    }
    if (!cur.state || !cur.etag || !validControllerState(cur.state)) {
      return blocked('ownership_invalid');
    }
    if (cur.state.status === 'switching') return blocked('switching');
    if (cur.state.status !== 'active') return blocked('ownership_invalid');
    if (cur.state.backend !== backend) return blocked('standby');

    let nextState;
    try {
      nextState = acquireDeliveryOperation(cur.state, {
        id: opId,
        backend,
        market,
        now,
      });
    } catch {
      return blocked('ownership_invalid');
    }

    let cas;
    try {
      cas = await casUpdateOwnershipState(store, {
        expectedEtag: cur.etag,
        nextState,
      });
    } catch {
      return blocked('ownership_unavailable');
    }
    if (cas.updated) return { admitted: true, epoch: cur.state.epoch };
  }
  return blocked('cas_conflict');
}

async function safeNotifyUncertain(onUncertain, payload) {
  if (typeof onUncertain !== 'function') return;
  try {
    await onUncertain(payload);
  } catch {
    // Best effort: notification failure must not release or mask uncertainty.
  }
}

function resolveConfiguredBackend(backend) {
  if (backend !== undefined) return backend;
  try {
    return resolveDatabaseBackend(getEnv('TB_SQL_BACKEND'));
  } catch {
    return '';
  }
}

export async function withOwnedDeliveryOperation({
  store,
  mode,
  backend,
  market,
  opId,
  now,
  maxCasRetries = DEFAULT_MAX_CAS_RETRIES,
  fn,
  onUncertain,
  shouldAcquire,
  selectActiveBackend = getEnv('TB_OWNER_SELECT') === 'cas',
} = {}) {
  if (typeof fn !== 'function') throw new TypeError('fn required');
  const hasFixedNow = now !== undefined;
  const startNow = hasFixedNow ? now : Date.now();
  const resolvedMode = mode ?? (getEnv('TB_ROUTING_MODE') || 'legacy');
  let resolvedBackend = resolveConfiguredBackend(backend);

  if (resolvedMode === 'legacy' && resolvedBackend === 'neon') {
    const legacyOpId = opId || null;
    const value = await fn({
      epoch: null,
      backend: 'neon',
      mode: 'legacy',
      opId: legacyOpId,
      assertStillOwner: async () => true,
    });
    return { admitted: true, epoch: null, opId: legacyOpId, value };
  }
  if (resolvedBackend === 'oracle-local' && resolvedMode !== 'managed') {
    return blocked('managed_mode_required');
  }
  if (resolvedMode !== 'managed' || !VALID_BACKENDS.has(resolvedBackend)) {
    return blocked('ownership_invalid');
  }
  if (
    !VALID_MARKETS.has(market) ||
    !Number.isFinite(startNow) ||
    !Number.isInteger(maxCasRetries) ||
    maxCasRetries < 1
  ) {
    return blocked('ownership_invalid');
  }

  const effectiveOpId =
    opId === undefined || opId === null
      ? `op_${crypto.randomUUID().replace(/-/g, '')}`
      : opId;
  if (!idOK(effectiveOpId)) return blocked('ownership_invalid');

  const effectiveStore = store || createBlobOwnershipStore();
  if (selectActiveBackend === true) {
    // Only select from the durable CAS owner's active epoch; never infer failover
    // from a transport error or retry on a second backend.
    let owner;
    try { owner = await readOwnershipState(effectiveStore); }
    catch { return blocked('ownership_unavailable'); }
    if (!owner.etag || !validControllerState(owner.state)) return blocked('ownership_invalid');
    if (owner.state.status === 'switching') return blocked('switching');
    if (owner.state.status !== 'active') return blocked('ownership_invalid');
    resolvedBackend = owner.state.backend;
    if (typeof shouldAcquire === 'function') {
      let wake = true;
      try {
        wake = await shouldAcquire({ epoch: owner.state.epoch, backend: resolvedBackend });
      } catch {
        wake = true;
      }
      if (wake === false) {
        return {
          admitted: true,
          idle: true,
          skipped: 'idle',
          epoch: owner.state.epoch,
          opId: null,
          value: { ok: true, claimed: 0, skipped: 'idle' },
        };
      }
    }
  }
  const acquired = await acquireViaCas({
    store: effectiveStore,
    backend: resolvedBackend,
    market,
    opId: effectiveOpId,
    now: startNow,
    maxCasRetries,
  });
  if (!acquired.admitted) return acquired;

  const acquiredEpoch = acquired.epoch;
  const assertStillOwner = async () => {
    try {
      const cur = await readOwnershipState(effectiveStore);
      return Boolean(
        cur?.state &&
          cur.state.version === 1 &&
          cur.state.status === 'active' &&
          cur.state.backend === resolvedBackend &&
          cur.state.epoch === acquiredEpoch &&
          isPlainOperationsObject(cur.state.operations) &&
          Object.hasOwn(cur.state.operations, effectiveOpId)
      );
    } catch {
      return false;
    }
  };

  let value;
  try {
    value = await fn({
      epoch: acquiredEpoch,
      backend: resolvedBackend,
      mode: 'managed',
      opId: effectiveOpId,
      assertStillOwner,
    });
  } catch (err) {
    if (err?.noSideEffect === true) {
      await mutateExistingViaCas({
        store: effectiveStore,
        maxCasRetries,
        transform: (s) =>
          releaseDeliveryOperation(s, {
            id: effectiveOpId,
            epoch: acquiredEpoch,
            outcome: 'reconciled',
          }),
      });
      throw err;
    }
    const marked = await mutateExistingViaCas({
      store: effectiveStore,
      maxCasRetries,
      transform: (s) =>
        markOperationUncertain(s, {
          id: effectiveOpId,
          epoch: acquiredEpoch,
          reason: err?.code || err?.name || 'ambiguous_external_effect',
          now: hasFixedNow ? startNow : Date.now(),
        }),
    });
    await safeNotifyUncertain(onUncertain, {
      opId: effectiveOpId,
      epoch: acquiredEpoch,
      backend: resolvedBackend,
      market,
      error: err,
    });
    return {
      admitted: true,
      uncertain: true,
      epoch: acquiredEpoch,
      opId: effectiveOpId,
      error: err,
      markPersisted: marked.ok,
    };
  }

  if (value?.uncertain === true) {
    const marked = await mutateExistingViaCas({
      store: effectiveStore,
      maxCasRetries,
      transform: (s) =>
        markOperationUncertain(s, {
          id: effectiveOpId,
          epoch: acquiredEpoch,
          reason:
            value.uncertainReason ||
            value.error?.code ||
            value.error?.name ||
            'ambiguous_external_effect',
          now: hasFixedNow ? startNow : Date.now(),
        }),
    });
    await safeNotifyUncertain(onUncertain, {
      opId: effectiveOpId,
      epoch: acquiredEpoch,
      backend: resolvedBackend,
      market,
      error: value.error,
    });
    return {
      admitted: true,
      uncertain: true,
      epoch: acquiredEpoch,
      opId: effectiveOpId,
      value,
      markPersisted: marked.ok,
    };
  }

  const released = await mutateExistingViaCas({
    store: effectiveStore,
    maxCasRetries,
    transform: (s) =>
      releaseDeliveryOperation(s, {
        id: effectiveOpId,
        epoch: acquiredEpoch,
        outcome: value?.reconciled ? 'reconciled' : 'complete',
      }),
  });
  if (!released.ok) {
    return {
      admitted: true,
      epoch: acquiredEpoch,
      opId: effectiveOpId,
      value,
      releasePending: true,
      releaseError: released.reason,
    };
  }
  return { admitted: true, epoch: acquiredEpoch, opId: effectiveOpId, value };
}
