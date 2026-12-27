import crypto from 'node:crypto';

export const RPC_OP_ALLOWLIST = Object.freeze([
  'health.ping',
  'cart.find',
  'cart.save',
  'rateLimit.consume',
  'webhook.brl.claim',
  'webhook.brl.resolveOffer',
  'webhook.brl.resolveProduct',
  'webhook.brl.checkpoint',
  'webhook.brl.markPaid',
  'webhook.brl.updateEmail',
  'webhook.brl.getSideEffects',
  'webhook.brl.markSideEffects',
  'webhook.brl.saveOutcome',
  'webhook.brl.mirrorLegacy',
  'webhook.brl.legacyClaim',
  'webhook.brl.legacyMarkResult',
  'webhook.brl.buyerUpsert',
  'webhook.brl.claimDue',
  'webhook.brl.nextDue',
  'webhook.usd.claim',
  'webhook.usd.resolveOffer',
  'webhook.usd.checkpoint',
  'webhook.usd.saveOutcome',
  'webhook.usd.mirrorLegacy',
  'webhook.usd.claimDue',
  'webhook.usd.nextDue'
]);

export const RPC_MARKETS = Object.freeze(['brl', 'usd', 'shared']);
export const RPC_MAX_SKEW_MS = 120_000;

const OP_SET = new Set(RPC_OP_ALLOWLIST);
const MARKET_SET = new Set(RPC_MARKETS);
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const NONCE_RE = /^[a-zA-Z0-9_-]{16,128}$/;
const REQ_ID_RE = /^[a-zA-Z0-9:._-]{1,128}$/;
const TS_RE = /^\d{1,16}$/;
const SIG_RE = /^v1=([a-f0-9]{64})$/;
const FORBIDDEN_KEYS = new Set(['sql', 'query', 'rawSql', 'statement', '__proto__', 'constructor', 'prototype']);

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function computeParamsHash(params) {
  return crypto.createHash('sha256').update(canonicalJson(params ?? {}), 'utf8').digest('hex');
}

export function hasForbiddenKeys(value, depth = 0, ancestors = new WeakSet(), cleanMaxDepth = new WeakMap()) {
  if (!value || typeof value !== 'object') return false;
  if (depth > 8) return true;
  if (ancestors.has(value)) return true;
  const remaining = 8 - depth;
  const cachedRemaining = cleanMaxDepth.get(value);
  if (cachedRemaining !== undefined && cachedRemaining >= remaining) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.some((item) => hasForbiddenKeys(item, depth + 1, ancestors, cleanMaxDepth))) {
        return true;
      }
    } else {
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) return true;
        if (hasForbiddenKeys(value[key], depth + 1, ancestors, cleanMaxDepth)) return true;
      }
    }
    cleanMaxDepth.set(value, remaining);
    return false;
  } finally {
    // Allow acyclic shared object references (DAGs) while still blocking cycles.
    ancestors.delete(value);
  }
}

function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const val = headers[name.toLowerCase()];
  return Array.isArray(val) ? String(val[0] || '') : String(val || '');
}

export function signRpcRequest({ secret, timestamp, nonce, rawBody }) {
  if ((typeof secret !== 'string' || !secret) && !Buffer.isBuffer(secret)) {
    throw new Error('RPC signing secret is required');
  }
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${rawBody}`, 'utf8')
    .digest('hex');
  return `v1=${mac}`;
}

export function verifyRpcSignature({
  headers,
  rawBody,
  keysById,
  nonceStore,
  maxSkewMs = RPC_MAX_SKEW_MS,
  now = Date.now()
}) {
  if (!isPlainObject(keysById)) return { ok: false, error: 'auth_misconfigured' };
  const keyId = getHeader(headers, 'x-tb-rpc-key-id');
  const timestamp = getHeader(headers, 'x-tb-rpc-timestamp');
  const nonce = getHeader(headers, 'x-tb-rpc-nonce');
  const signature = getHeader(headers, 'x-tb-rpc-signature');

  if (!KEY_ID_RE.test(keyId) || !Object.hasOwn(keysById, keyId)) {
    return { ok: false, error: 'unknown_key' };
  }
  const secret = keysById[keyId];
  const validStringSecret = typeof secret === 'string' && secret.trim().length > 0;
  const validBufferSecret = Buffer.isBuffer(secret) && secret.length > 0;
  if (!validStringSecret && !validBufferSecret) {
    return { ok: false, error: 'auth_misconfigured' };
  }
  if (!TS_RE.test(timestamp)) return { ok: false, error: 'invalid_timestamp' };
  const tsNum = Number(timestamp);
  if (!Number.isSafeInteger(tsNum) || Math.abs(now - tsNum) > maxSkewMs) {
    return { ok: false, error: 'timestamp_expired' };
  }
  if (!NONCE_RE.test(nonce)) return { ok: false, error: 'invalid_nonce' };
  const sigMatch = SIG_RE.exec(signature);
  if (!sigMatch) return { ok: false, error: 'invalid_signature_format' };

  const expected = signRpcRequest({ secret, timestamp, nonce, rawBody });
  const expectedBuf = Buffer.from(expected.slice(3), 'hex');
  const providedBuf = Buffer.from(sigMatch[1], 'hex');
  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, error: 'invalid_signature' };
  }

  // Record nonce only after HMAC passes so unauthenticated traffic cannot poison the cache.
  if (nonceStore && !nonceStore.checkAndAdd(`${keyId}:${nonce}`)) {
    return { ok: false, error: 'nonce_replay' };
  }
  return { ok: true, keyId };
}

function purgeExpired(map, ts) {
  for (const [k, exp] of map) {
    if (exp <= ts) map.delete(k);
  }
}

export function createNonceStore({ maxEntries = 5000, ttlMs = 300_000, now = () => Date.now() } = {}) {
  const seen = new Map();
  return {
    checkAndAdd(nonce) {
      const ts = now();
      if (typeof nonce !== 'string' || !nonce || nonce.length > 256) return false;
      const existingExp = seen.get(nonce);
      if (existingExp !== undefined) {
        if (existingExp > ts) return false;
        seen.delete(nonce);
      }
      if (seen.size >= maxEntries) purgeExpired(seen, ts);
      // Fail-closed: never evict live nonces still inside the replay window.
      if (seen.size >= maxEntries) return false;
      seen.set(nonce, ts + ttlMs);
      return true;
    },
    size() {
      return seen.size;
    }
  };
}

function metaMatches(record, meta) {
  return record.keyId === meta.keyId
    && record.op === meta.op
    && record.epoch === meta.epoch
    && record.market === meta.market
    && record.paramsHash === meta.paramsHash;
}

export function createRpcIdempotencyCache({
  maxEntries = 2000,
  maxEntryBytes = 32_768,
  maxTotalBytes = 4 * 1024 * 1024,
  ttlMs = 300_000,
  now = () => Date.now()
} = {}) {
  const entries = new Map();
  let totalBytes = 0;

  function purgeExpiredEntries(ts) {
    for (const [k, v] of entries) {
      if (v.expiresAt <= ts) {
        totalBytes -= v.bytes;
        entries.delete(k);
      }
    }
  }

  function evictFinishedEntries(neededBytes, needFreeSlot) {
    for (const [k, v] of entries) {
      const overCount = needFreeSlot ? entries.size >= maxEntries : entries.size > maxEntries;
      const overBytes = totalBytes + neededBytes > maxTotalBytes;
      if (!overCount && !overBytes) break;
      if (v.inFlight) continue;
      totalBytes -= v.bytes;
      entries.delete(k);
    }
  }

  function normalizeMeta(meta = {}) {
    return {
      keyId: meta.keyId ?? '',
      op: meta.op ?? '',
      epoch: meta.epoch ?? 0,
      market: meta.market ?? 'shared',
      paramsHash: meta.paramsHash ?? ''
    };
  }

  function begin(requestId, rawMeta) {
    const ts = now();
    purgeExpiredEntries(ts);
    const meta = normalizeMeta(rawMeta);
    const existing = entries.get(requestId);
    if (existing) {
      if (!metaMatches(existing, meta)) return { status: 'conflict' };
      if (existing.inFlight) return { status: 'in_flight' };
      return {
        status: 'replay',
        entry: {
          keyId: existing.keyId,
          op: existing.op,
          epoch: existing.epoch,
          market: existing.market,
          paramsHash: existing.paramsHash,
          status: existing.status,
          bodyJson: existing.bodyJson,
          oversized: existing.oversized
        }
      };
    }
    if (entries.size >= maxEntries) evictFinishedEntries(0, true);
    if (entries.size >= maxEntries) return { status: 'in_flight' };
    entries.set(requestId, {
      ...meta,
      inFlight: true,
      status: null,
      bodyJson: null,
      oversized: false,
      bytes: 0,
      expiresAt: ts + ttlMs
    });
    return { status: 'new' };
  }

  function complete(requestId, rawMeta, { status, bodyJson, oversized: forcedOversized = false }) {
    const ts = now();
    purgeExpiredEntries(ts);
    const meta = normalizeMeta(rawMeta);
    const existing = entries.get(requestId);
    if (existing && !metaMatches(existing, meta)) return false;

    const bodyStr = bodyJson === null || bodyJson === undefined ? null : String(bodyJson);
    const entryBytes = bodyStr === null ? 0 : Buffer.byteLength(bodyStr, 'utf8');
    if (existing) {
      totalBytes -= existing.bytes;
      entries.delete(requestId);
    }

    let oversized = Boolean(forcedOversized) || bodyStr === null || entryBytes > maxEntryBytes || entryBytes > maxTotalBytes;
    evictFinishedEntries(oversized ? 0 : entryBytes, true);
    if (!oversized && totalBytes + entryBytes > maxTotalBytes) {
      oversized = true;
    }

    const storedBytes = oversized ? 0 : entryBytes;
    entries.set(requestId, {
      ...meta,
      inFlight: false,
      status,
      bodyJson: oversized ? null : bodyStr,
      oversized,
      bytes: storedBytes,
      expiresAt: ts + ttlMs
    });
    totalBytes += storedBytes;
    return true;
  }

  function abort(requestId, rawMeta) {
    const existing = entries.get(requestId);
    if (!existing || !existing.inFlight) return false;
    const meta = normalizeMeta(rawMeta);
    if (!metaMatches(existing, meta)) return false;
    totalBytes -= existing.bytes;
    entries.delete(requestId);
    return true;
  }

  return {
    begin,
    complete,
    abort,
    get(requestId) {
      const record = entries.get(requestId);
      if (!record) return null;
      if (record.expiresAt <= now()) {
        totalBytes -= record.bytes;
        entries.delete(requestId);
        return null;
      }
      if (record.inFlight) return null;
      return {
        op: record.op,
        epoch: record.epoch,
        status: record.status,
        bodyJson: record.bodyJson,
        oversized: record.oversized
      };
    },
    set(requestId, { keyId = '', op, epoch, market = 'shared', paramsHash = '', status, bodyJson }) {
      return complete(requestId, { keyId, op, epoch, market, paramsHash }, { status, bodyJson });
    },
    size() {
      return entries.size;
    },
    totalBytes() {
      return totalBytes;
    }
  };
}

export function validateRpcEnvelope(envelope, currentEpoch) {
  if (!isPlainObject(envelope)) return { ok: false, status: 400, error: 'invalid_envelope' };
  for (const key of Object.keys(envelope)) {
    if (FORBIDDEN_KEYS.has(key)) return { ok: false, status: 400, error: 'forbidden_field' };
  }
  const { op, requestId, epoch, market = 'shared', params = {} } = envelope;
  if (typeof op !== 'string' || !OP_SET.has(op)) {
    return { ok: false, status: 400, error: 'invalid_op' };
  }
  if (typeof requestId !== 'string' || !REQ_ID_RE.test(requestId) || FORBIDDEN_KEYS.has(requestId)) {
    return { ok: false, status: 400, error: 'invalid_request_id' };
  }
  if (!MARKET_SET.has(market)) {
    return { ok: false, status: 400, error: 'invalid_market' };
  }
  if (op.startsWith('webhook.brl.') && market !== 'brl') {
    return { ok: false, status: 400, error: 'market_mismatch' };
  }
  if (op.startsWith('webhook.usd.') && market !== 'usd') {
    return { ok: false, status: 400, error: 'market_mismatch' };
  }
  if (!isPlainObject(params) || hasForbiddenKeys(params)) {
    return { ok: false, status: 400, error: 'invalid_params' };
  }
  if (!Number.isSafeInteger(epoch) || epoch <= 0) {
    return { ok: false, status: 400, error: 'invalid_epoch' };
  }
  if (currentEpoch !== undefined && epoch !== currentEpoch) {
    return { ok: false, status: 409, error: 'epoch_mismatch' };
  }
  return { ok: true, value: { op, requestId, epoch, market, params } };
}
