import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseJournalKey } from './encrypted-journal.mjs';

const NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW || 0;
const SCAN_CHUNK_BYTES = 8192;
const schemaReadyBySql = new WeakMap();

function normalizeMeta(meta = {}) {
  return {
    keyId: meta.keyId ?? '',
    op: meta.op ?? '',
    epoch: meta.epoch ?? 0,
    market: meta.market ?? 'shared',
    paramsHash: meta.paramsHash ?? ''
  };
}

function metaMatches(record, meta) {
  return record.keyId === meta.keyId
    && record.op === meta.op
    && record.epoch === meta.epoch
    && record.market === meta.market
    && record.paramsHash === meta.paramsHash;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function fsyncDirBestEffort(dirPath) {
  let dirFd;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Best-effort on filesystems that disallow directory fsync.
  } finally {
    if (dirFd !== undefined) {
      try { fs.closeSync(dirFd); } catch { /* ignore */ }
    }
  }
}

function encryptIdempotencyBody(bodyStr, { key, keyId, requestId, op, epoch }) {
  if (!key || bodyStr === null || bodyStr === undefined) return bodyStr;
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`rpc-idem|${requestId}|${op}|${epoch}|${keyId}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(String(bodyStr), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    enc: 1,
    keyId,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64')
  });
}

function decryptIdempotencyBody(storedBody, { key, keyId, requestId, op, epoch }) {
  if (storedBody === null || storedBody === undefined) return null;
  if (!key) return String(storedBody);
  const env = JSON.parse(String(storedBody));
  if (!isPlainObject(env) || env.enc !== 1 || env.keyId !== keyId
      || typeof env.iv !== 'string' || typeof env.tag !== 'string' || typeof env.ct !== 'string') {
    throw new Error('Corrupted encrypted rpc idempotency body');
  }
  const iv = Buffer.from(env.iv, 'base64');
  const tag = Buffer.from(env.tag, 'base64');
  const ct = Buffer.from(env.ct, 'base64');
  const aad = Buffer.from(`rpc-idem|${requestId}|${op}|${epoch}|${env.keyId}`, 'utf8');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

function isDeadPidLockFile(lockPath) {
  try {
    const stat = fs.lstatSync(lockPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > 64) return false;
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    if (!/^\d{1,10}$/.test(raw)) return false;
    const pid = Number(raw);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return err?.code === 'ESRCH';
    }
  } catch {
    return false;
  }
}

function withFileLock(filePath, fn) {
  const lockPath = `${filePath}.lock`;
  let lockFd;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      lockFd = fs.openSync(
        lockPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
        0o600
      );
      fs.writeFileSync(lockFd, `${process.pid}\n`, 'utf8');
      break;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        if (attempt === 0 && isDeadPidLockFile(lockPath)) {
          try { fs.unlinkSync(lockPath); } catch { /* raced with another cleaner */ }
          continue;
        }
        const lockErr = new Error('rpc_idempotency_locked');
        lockErr.code = 'RPC_IDEMPOTENCY_LOCKED';
        throw lockErr;
      }
      throw err;
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(lockFd); } catch { /* ignore */ }
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

function forEachLineSync(filePath, onLine) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  const buf = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
  const decoder = new StringDecoder('utf8');
  let remainder = '';
  let pendingLine = null;
  try {
    let tailHasNewline = true;
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, SCAN_CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      const chunk = buf.subarray(0, bytesRead);
      tailHasNewline = chunk[chunk.length - 1] === 0x0a;
      remainder += decoder.write(chunk);
      let nlIdx = remainder.indexOf('\n');
      while (nlIdx !== -1) {
        const line = remainder.slice(0, nlIdx).trim();
        if (line.length > 0) {
          if (pendingLine !== null) onLine(pendingLine, false, true);
          pendingLine = line;
        }
        remainder = remainder.slice(nlIdx + 1);
        nlIdx = remainder.indexOf('\n');
      }
    }
    remainder += decoder.end();
    const tail = remainder.trim();
    if (tail.length > 0) {
      if (pendingLine !== null) onLine(pendingLine, false, true);
      onLine(tail, true, tailHasNewline);
    } else if (pendingLine !== null) {
      onLine(pendingLine, true, true);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function serializeEntry(entry) {
  return {
    keyId: entry.keyId,
    op: entry.op,
    epoch: entry.epoch,
    market: entry.market,
    paramsHash: entry.paramsHash,
    status: entry.status,
    bodyJson: entry.bodyJson,
    oversized: entry.oversized
  };
}

function ensureStateDir(dirPath) {
  if (fs.existsSync(dirPath)) return;
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(dirPath, 0o700);
}

function initNdjsonFile(filePath) {
  const fd = fs.openSync(
    filePath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | NOFOLLOW_FLAG,
    0o600
  );
  try {
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
}

export function createPersistentRpcIdempotencyStore({
  filePath,
  maxEntries = 2000,
  maxEntryBytes = 32_768,
  maxTotalBytes = 4 * 1024 * 1024,
  ttlMs = 300_000,
  encryptionKey = null,
  encryptionKeyId = 'k1',
  now = () => Date.now()
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('filePath is required');
  }
  const encKey = encryptionKey ? parseJournalKey(encryptionKey) : null;
  const encKeyId = String(encryptionKeyId || 'k1').trim();
  const safeMaxEntries = Math.max(1, Math.floor(Number(maxEntries) || 2000));
  const safeMaxEntryBytes = Math.max(1, Math.floor(Number(maxEntryBytes) || 32_768));
  const safeMaxTotalBytes = Math.max(1, Math.floor(Number(maxTotalBytes) || 4 * 1024 * 1024));
  const safeTtlMs = Math.max(1, Math.floor(Number(ttlMs) || 300_000));

  const dir = path.dirname(filePath);
  ensureStateDir(dir);

  const entries = new Map();
  let totalBytes = 0;
  let recordCount = 0;
  let closed = false;

  function assertOpen() {
    if (closed) throw new Error('rpc_idempotency_store_closed');
  }

  function purgeExpired(ts) {
    for (const [k, v] of entries) {
      if (v.expiresAt <= ts) {
        totalBytes -= v.bytes;
        entries.delete(k);
      }
    }
  }

  function evictFinished(neededBytes, needFreeSlot) {
    for (const [k, v] of entries) {
      const overCount = needFreeSlot ? entries.size >= safeMaxEntries : entries.size > safeMaxEntries;
      const overBytes = totalBytes + neededBytes > safeMaxTotalBytes;
      if (!overCount && !overBytes) break;
      if (v.inFlight || v.status === 'interrupted_uncertain') continue;
      totalBytes -= v.bytes;
      entries.delete(k);
    }
  }

  function appendLineUnlocked(record) {
    const fd = fs.openSync(
      filePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | NOFOLLOW_FLAG,
      0o600
    );
    try {
      fs.writeFileSync(fd, `${JSON.stringify(record)}\n`, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    recordCount += 1;
  }

  function compactUnlocked(ts) {
    purgeExpired(ts);
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
      0o600
    );
    let lines = 0;
    try {
      for (const [requestId, entry] of entries) {
        const record = entry.inFlight
          ? {
              t: 'begin',
              requestId,
              meta: normalizeMeta(entry),
              expiresAt: entry.expiresAt,
              ts
            }
          : {
              t: 'complete',
              requestId,
              meta: normalizeMeta(entry),
              status: entry.status,
              bodyJson: encKey && !entry.oversized && entry.bodyJson !== null
                ? encryptIdempotencyBody(entry.bodyJson, { key: encKey, keyId: encKeyId, requestId, op: entry.op, epoch: entry.epoch })
                : entry.bodyJson,
              oversized: entry.oversized,
              expiresAt: entry.expiresAt,
              ts
            };
        fs.writeFileSync(fd, `${JSON.stringify(record)}\n`, 'utf8');
        lines += 1;
      }
      fs.fchmodSync(fd, 0o600);
      fs.fsyncSync(fd);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw err;
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
    fsyncDirBestEffort(dir);
    recordCount = lines;
  }

  function persistEvent(record, ts) {
    withFileLock(filePath, () => {
      appendLineUnlocked(record);
      if (recordCount > safeMaxEntries * 2) {
        compactUnlocked(ts);
      }
    });
  }

  function applyReloadLine(line, bootTs, isLastLine = false, hasTrailingNewline = true) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch (err) {
      // Ignore only a truly truncated final line lacking newline (crash mid-write); terminated corrupt lines fail closed.
      if (isLastLine && !hasTrailingNewline) {
        console.warn('[rpc-idempotency] truncated tail line ignored');
        return;
      }
      throw err;
    }
    if (!isPlainObject(rec) || typeof rec.requestId !== 'string' || !rec.requestId || !isPlainObject(rec.meta)) {
      throw new Error('Corrupted rpc idempotency record');
    }
    const meta = normalizeMeta(rec.meta);
    recordCount += 1;

    if (rec.t === 'begin') {
      if (!Number.isFinite(rec.expiresAt)) throw new Error('Corrupted rpc idempotency expiry');
      if (rec.expiresAt <= bootTs) return;
      const existing = entries.get(rec.requestId);
      if (existing) {
        totalBytes -= existing.bytes;
        entries.delete(rec.requestId);
      }
      entries.set(rec.requestId, {
        ...meta,
        inFlight: true,
        status: null,
        bodyJson: null,
        oversized: false,
        bytes: 0,
        expiresAt: rec.expiresAt
      });
      return;
    }

    if (rec.t === 'complete') {
      if (!Number.isFinite(rec.expiresAt)) throw new Error('Corrupted rpc idempotency expiry');
      if (rec.expiresAt <= bootTs) return;
      const existing = entries.get(rec.requestId);
      if (existing) {
        totalBytes -= existing.bytes;
        entries.delete(rec.requestId);
      }
      const isInterrupted = rec.status === 'interrupted_uncertain';
      const rawStoredBody = rec.bodyJson === null || rec.bodyJson === undefined ? null : String(rec.bodyJson);
      const bodyStr = rawStoredBody !== null && encKey && !rec.oversized && !isInterrupted
        ? decryptIdempotencyBody(rawStoredBody, { key: encKey, keyId: encKeyId, requestId: rec.requestId, op: meta.op, epoch: meta.epoch })
        : rawStoredBody;
      const entryBytes = bodyStr === null ? 0 : Buffer.byteLength(bodyStr, 'utf8');
      let oversized = isInterrupted || Boolean(rec.oversized) || bodyStr === null
        || entryBytes > safeMaxEntryBytes || entryBytes > safeMaxTotalBytes;
      evictFinished(oversized ? 0 : entryBytes, true);
      if (!oversized && totalBytes + entryBytes > safeMaxTotalBytes) {
        oversized = true;
      }
      const storedBytes = oversized ? 0 : entryBytes;
      entries.set(rec.requestId, {
        ...meta,
        inFlight: false,
        status: rec.status,
        bodyJson: oversized ? null : bodyStr,
        oversized,
        bytes: storedBytes,
        expiresAt: rec.expiresAt
      });
      totalBytes += storedBytes;
      return;
    }

    if (rec.t === 'abort') {
      const existing = entries.get(rec.requestId);
      if (existing && existing.inFlight && metaMatches(existing, meta)) {
        totalBytes -= existing.bytes;
        entries.delete(rec.requestId);
      }
      return;
    }

    throw new Error('Corrupted rpc idempotency record type');
  }

  withFileLock(filePath, () => {
    initNdjsonFile(filePath);
    const bootTs = now();
    forEachLineSync(filePath, (line, isLast, hasNl) => applyReloadLine(line, bootTs, isLast, hasNl));
    purgeExpired(bootTs);

    // Any surviving in_flight entry was interrupted by a daemon crash; never auto-retry it.
    for (const [requestId, entry] of entries) {
      if (entry.inFlight) {
        entries.set(requestId, {
          ...normalizeMeta(entry),
          inFlight: false,
          status: 'interrupted_uncertain',
          bodyJson: null,
          oversized: true,
          bytes: 0,
          expiresAt: entry.expiresAt
        });
      }
    }
    if (recordCount > safeMaxEntries * 2) {
      compactUnlocked(bootTs);
    }
  });

  function begin(requestId, rawMeta) {
    assertOpen();
    const ts = now();
    purgeExpired(ts);
    const meta = normalizeMeta(rawMeta);
    const existing = entries.get(requestId);
    if (existing) {
      if (!metaMatches(existing, meta)) return { status: 'conflict' };
      if (existing.inFlight) return { status: 'in_flight' };
      return { status: 'replay', entry: serializeEntry(existing) };
    }
    if (entries.size >= safeMaxEntries) evictFinished(0, true);
    if (entries.size >= safeMaxEntries) return { status: 'in_flight' };

    const expiresAt = ts + safeTtlMs;
    persistEvent({ t: 'begin', requestId, meta, expiresAt, ts }, ts);
    entries.set(requestId, {
      ...meta,
      inFlight: true,
      status: null,
      bodyJson: null,
      oversized: false,
      bytes: 0,
      expiresAt
    });
    return { status: 'new' };
  }

  function complete(requestId, rawMeta, { status, bodyJson, oversized: forcedOversized = false }) {
    assertOpen();
    const ts = now();
    purgeExpired(ts);
    const meta = normalizeMeta(rawMeta);
    const existing = entries.get(requestId);
    if (existing && !metaMatches(existing, meta)) return false;

    const bodyStr = bodyJson === null || bodyJson === undefined ? null : String(bodyJson);
    const entryBytes = bodyStr === null ? 0 : Buffer.byteLength(bodyStr, 'utf8');
    let oversized = Boolean(forcedOversized) || bodyStr === null
      || entryBytes > safeMaxEntryBytes || entryBytes > safeMaxTotalBytes;

    const expiresAt = ts + safeTtlMs;
    if (existing) {
      totalBytes -= existing.bytes;
      entries.delete(requestId);
    }
    evictFinished(oversized ? 0 : entryBytes, true);
    if (!oversized && totalBytes + entryBytes > safeMaxTotalBytes) {
      oversized = true;
    }
    const storedBody = oversized ? null : bodyStr;
    const storedBytes = oversized ? 0 : entryBytes;
    const persistedBody = encKey && storedBody !== null
      ? encryptIdempotencyBody(storedBody, { key: encKey, keyId: encKeyId, requestId, op: meta.op, epoch: meta.epoch })
      : storedBody;

    persistEvent({
      t: 'complete',
      requestId,
      meta,
      status,
      bodyJson: persistedBody,
      oversized,
      expiresAt,
      ts
    }, ts);

    entries.set(requestId, {
      ...meta,
      inFlight: false,
      status,
      bodyJson: storedBody,
      oversized,
      bytes: storedBytes,
      expiresAt
    });
    totalBytes += storedBytes;
    return true;
  }

  function abort(requestId, rawMeta) {
    assertOpen();
    const existing = entries.get(requestId);
    if (!existing || !existing.inFlight) return false;
    const meta = normalizeMeta(rawMeta);
    if (!metaMatches(existing, meta)) return false;
    const ts = now();
    persistEvent({ t: 'abort', requestId, meta, ts }, ts);
    totalBytes -= existing.bytes;
    entries.delete(requestId);
    return true;
  }

  return {
    begin,
    complete,
    abort,
    get(requestId) {
      assertOpen();
      const record = entries.get(requestId);
      if (!record) return null;
      if (record.expiresAt <= now()) {
        totalBytes -= record.bytes;
        entries.delete(requestId);
        return null;
      }
      if (record.inFlight) return null;
      return serializeEntry(record);
    },
    size() {
      purgeExpired(now());
      return entries.size;
    },
    totalBytes() {
      purgeExpired(now());
      return totalBytes;
    },
    close() {
      closed = true;
    }
  };
}

export async function ensureRpcIdempotencySchema(sql) {
  if (typeof sql !== 'function') {
    throw new Error('SQL client function is required');
  }
  const existing = schemaReadyBySql.get(sql);
  if (existing) return existing;

  const promise = (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS oracle_rpc_idempotency (
        request_id TEXT PRIMARY KEY,
        key_id TEXT NOT NULL,
        op TEXT NOT NULL,
        epoch BIGINT NOT NULL,
        market TEXT NOT NULL,
        params_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('in_flight', 'completed', 'interrupted_uncertain')),
        http_status INTEGER,
        body_json TEXT,
        oversized BOOLEAN NOT NULL DEFAULT FALSE,
        expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_oracle_rpc_idempotency_expires
      ON oracle_rpc_idempotency (expires_at)
    `;
  })().catch((err) => {
    schemaReadyBySql.delete(sql);
    throw err;
  });

  schemaReadyBySql.set(sql, promise);
  return promise;
}

export function createPgRpcIdempotencyStore(sql, {
  maxEntryBytes = 32_768,
  ttlMs = 300_000,
  encryptionKey = null,
  encryptionKeyId = 'k1',
  now = () => Date.now()
} = {}) {
  if (typeof sql !== 'function') {
    throw new Error('SQL client function is required');
  }
  const encKey = encryptionKey ? parseJournalKey(encryptionKey) : null;
  const encKeyId = String(encryptionKeyId || 'k1').trim();
  const safeMaxEntryBytes = Math.max(1, Math.floor(Number(maxEntryBytes) || 32_768));
  const safeTtlMs = Math.max(1, Math.floor(Number(ttlMs) || 300_000));

  async function purgeExpired(ts) {
    await sql`DELETE FROM oracle_rpc_idempotency WHERE expires_at <= to_timestamp(${ts / 1000})`;
  }

  return {
    async begin(requestId, rawMeta) {
      const ts = now();
      const meta = normalizeMeta(rawMeta);
      await purgeExpired(ts);
      const expiresAtSec = (ts + safeTtlMs) / 1000;
      const inserted = await sql`
        INSERT INTO oracle_rpc_idempotency (
          request_id, key_id, op, epoch, market, params_hash, state, expires_at, updated_at
        )
        VALUES (
          ${requestId},
          ${meta.keyId},
          ${meta.op},
          ${meta.epoch},
          ${meta.market},
          ${meta.paramsHash},
          'in_flight',
          to_timestamp(${expiresAtSec}),
          NOW()
        )
        ON CONFLICT (request_id) DO NOTHING
        RETURNING request_id
      `;
      if (inserted?.length > 0) return { status: 'new' };

      const rows = await sql`
        SELECT key_id, op, epoch, market, params_hash, state, http_status, body_json, oversized
        FROM oracle_rpc_idempotency
        WHERE request_id = ${requestId}
        LIMIT 1
      `;
      const row = rows?.[0];
      if (!row) return { status: 'in_flight' };
      const existingMeta = {
        keyId: row.key_id,
        op: row.op,
        epoch: Number(row.epoch),
        market: row.market,
        paramsHash: row.params_hash
      };
      if (!metaMatches(existingMeta, meta)) return { status: 'conflict' };
      if (row.state === 'in_flight') return { status: 'in_flight' };
      if (row.state === 'interrupted_uncertain') {
        return {
          status: 'replay',
          entry: { ...existingMeta, status: 'interrupted_uncertain', bodyJson: null, oversized: true }
        };
      }
      const plainBody = row.oversized || row.body_json === null || row.body_json === undefined
        ? null
        : (encKey
          ? decryptIdempotencyBody(row.body_json, { key: encKey, keyId: encKeyId, requestId, op: existingMeta.op, epoch: existingMeta.epoch })
          : row.body_json);
      return {
        status: 'replay',
        entry: {
          ...existingMeta,
          status: row.http_status,
          bodyJson: plainBody,
          oversized: Boolean(row.oversized)
        }
      };
    },
    async complete(requestId, rawMeta, { status, bodyJson, oversized: forcedOversized = false }) {
      const ts = now();
      const meta = normalizeMeta(rawMeta);
      const bodyStr = bodyJson === null || bodyJson === undefined ? null : String(bodyJson);
      const entryBytes = bodyStr === null ? 0 : Buffer.byteLength(bodyStr, 'utf8');
      const oversized = Boolean(forcedOversized) || bodyStr === null || entryBytes > safeMaxEntryBytes;
      const persistedBody = encKey && !oversized
        ? encryptIdempotencyBody(bodyStr, { key: encKey, keyId: encKeyId, requestId, op: meta.op, epoch: meta.epoch })
        : (oversized ? null : bodyStr);
      const expiresAtSec = (ts + safeTtlMs) / 1000;
      const rows = await sql`
        UPDATE oracle_rpc_idempotency
        SET state = 'completed',
            http_status = ${status},
            body_json = ${persistedBody},
            oversized = ${oversized},
            expires_at = to_timestamp(${expiresAtSec}),
            updated_at = NOW()
        WHERE request_id = ${requestId}
          AND state = 'in_flight'
          AND key_id = ${meta.keyId}
          AND op = ${meta.op}
          AND epoch = ${meta.epoch}
          AND market = ${meta.market}
          AND params_hash = ${meta.paramsHash}
        RETURNING request_id
      `;
      return Boolean(rows?.length > 0);
    },
    async abort(requestId, rawMeta) {
      const meta = normalizeMeta(rawMeta);
      const rows = await sql`
        DELETE FROM oracle_rpc_idempotency
        WHERE request_id = ${requestId}
          AND state = 'in_flight'
          AND key_id = ${meta.keyId}
          AND op = ${meta.op}
          AND epoch = ${meta.epoch}
          AND market = ${meta.market}
          AND params_hash = ${meta.paramsHash}
        RETURNING request_id
      `;
      return Boolean(rows?.length > 0);
    },
    async size() {
      const rows = await sql`
        SELECT COUNT(*)::int AS cnt
        FROM oracle_rpc_idempotency
        WHERE expires_at > to_timestamp(${now() / 1000})
      `;
      return Number(rows?.[0]?.cnt || 0);
    },
    async totalBytes() {
      const rows = await sql`
        SELECT COALESCE(SUM(octet_length(body_json)), 0)::bigint AS total_bytes
        FROM oracle_rpc_idempotency
        WHERE expires_at > to_timestamp(${now() / 1000})
      `;
      return Number(rows?.[0]?.total_bytes || 0);
    },
    async close() {}
  };
}
