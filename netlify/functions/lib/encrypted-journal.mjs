import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const JOURNAL_OP_TYPES = Object.freeze([
  'cart_checkout_saved',
  'webhook_claimed',
  'webhook_outcome',
  'areas_checkpoint',
  'side_effect_recorded',
  'buyer_directory_upsert',
  'ownership_transition',
  'checkpoint_marker'
]);

const OP_TYPE_SET = new Set(JOURNAL_OP_TYPES);
const MARKET_SET = new Set(['brl', 'usd', 'shared']);
const GENESIS_HASH = '0'.repeat(64);
const HEX64_RE = /^[a-f0-9]{64}$/;
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const IDEM_KEY_RE = /^[a-zA-Z0-9:._-]{1,160}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function conflictError(reason) {
  const err = new Error(`journal_conflict: ${reason}`);
  err.code = 'JOURNAL_CONFLICT';
  return err;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function decodeStrictBase64(value, expectedBytes, label) {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !B64_RE.test(value)) {
    throw new Error(`Invalid base64 encoding for ${label}`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) {
    throw new Error(`Non-canonical base64 encoding for ${label}`);
  }
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    throw new Error(`Invalid byte length for ${label}`);
  }
  return buf;
}

export function parseJournalKey(keyInput) {
  if (Buffer.isBuffer(keyInput)) {
    if (keyInput.length !== 32) {
      throw new Error('Journal key must be exactly 32 bytes');
    }
    return Buffer.from(keyInput);
  }
  if (typeof keyInput === 'string') {
    return decodeStrictBase64(keyInput, 32, 'journal key');
  }
  throw new Error('Journal key must be a 32-byte Buffer or base64 string');
}

function idempotencyDigest(idempotencyKey) {
  return sha256Hex(`tb-journal-idem:v1:${idempotencyKey}`);
}

function buildAad({ v, seq, epoch, market, prevHash, keyId }) {
  return Buffer.from(`${v}|${seq}|${epoch}|${market}|${prevHash}|${keyId}`, 'utf8');
}

function computeEntryHash(entry) {
  const canonical = JSON.stringify({
    v: entry.v,
    seq: entry.seq,
    epoch: entry.epoch,
    market: entry.market,
    prevHash: entry.prevHash,
    keyId: entry.keyId,
    iv: entry.iv,
    tag: entry.tag,
    ciphertext: entry.ciphertext,
    createdAt: entry.createdAt
  });
  return sha256Hex(canonical);
}

function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX64_RE.test(a) || !HEX64_RE.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function validateAppendInput({ store, keyId, epoch, market, opType, idempotencyKey, now }) {
  if (!store || typeof store.getHead !== 'function' || typeof store.append !== 'function') {
    throw new Error('Journal store with getHead and append is required');
  }
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId) || FORBIDDEN_IDS.has(keyId)) {
    throw new Error('Invalid journal keyId');
  }
  if (!Number.isSafeInteger(epoch) || epoch <= 0) {
    throw new Error('Journal epoch must be a positive safe integer');
  }
  if (!MARKET_SET.has(market)) {
    throw new Error('Invalid journal market');
  }
  if (!OP_TYPE_SET.has(opType)) {
    throw new Error('Invalid journal opType');
  }
  if (typeof idempotencyKey !== 'string' || !IDEM_KEY_RE.test(idempotencyKey) || FORBIDDEN_IDS.has(idempotencyKey)) {
    throw new Error('Invalid journal idempotencyKey');
  }
  if (!Number.isFinite(now) || now < 0) {
    throw new Error('Invalid journal timestamp');
  }
}

const journalAppendLocks = new WeakMap();
const RETRYABLE_JOURNAL_CAS_CODES = new Set([
  'head_cas_failed',
  'head_etag_mismatch',
  'prev_hash_mismatch',
  'seq_mismatch'
]);

function withJournalStoreLock(store, fn) {
  const prev = journalAppendLocks.get(store) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  journalAppendLocks.set(store, next);
  next.finally(() => {
    if (journalAppendLocks.get(store) === next) {
      journalAppendLocks.delete(store);
    }
  }).catch(() => {});
  return next;
}

export async function appendJournalEntry({
  store,
  key,
  keyId = 'k1',
  epoch,
  market,
  opType,
  idempotencyKey,
  payload,
  now = Date.now(),
  maxCasRetries = 3
}) {
  validateAppendInput({ store, keyId, epoch, market, opType, idempotencyKey, now });
  const keyBuf = parseJournalKey(key);
  const createdAt = Math.trunc(now);
  const plaintextStr = JSON.stringify({ opType, idempotencyKey, payload, createdAt });
  if (typeof plaintextStr !== 'string') {
    throw new Error('Journal payload must be JSON-serializable');
  }
  const idemDigest = idempotencyDigest(idempotencyKey);
  const attempts = Number.isInteger(maxCasRetries) && maxCasRetries >= 1 ? maxCasRetries : 3;

  return withJournalStoreLock(store, async () => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (typeof store.findByIdempotencyDigest === 'function') {
        const existingHash = await store.findByIdempotencyDigest(idemDigest);
        if (existingHash) {
          return { appended: false, duplicate: true, entryHash: existingHash };
        }
      }

      const head = await store.getHead();
      const prevSeq = Number.isSafeInteger(head?.seq) ? head.seq : 0;
      const prevHash = head?.hash || GENESIS_HASH;
      if (!HEX64_RE.test(prevHash)) {
        throw new Error('Invalid journal head hash');
      }
      if (prevSeq > 0 && head?.epoch !== undefined && head.epoch !== null) {
        if (!Number.isSafeInteger(head.epoch) || head.epoch <= 0) {
          throw new Error('Invalid journal head epoch');
        }
        if (epoch < head.epoch) {
          throw new Error('Journal epoch regression');
        }
      }

      const v = 1;
      const seq = prevSeq + 1;
      const ivBuf = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, ivBuf);
      cipher.setAAD(buildAad({ v, seq, epoch, market, prevHash, keyId }));
      const ciphertextBuf = Buffer.concat([cipher.update(plaintextStr, 'utf8'), cipher.final()]);
      const tagBuf = cipher.getAuthTag();

      const entry = {
        v,
        seq,
        epoch,
        market,
        prevHash,
        keyId,
        iv: ivBuf.toString('base64'),
        tag: tagBuf.toString('base64'),
        ciphertext: ciphertextBuf.toString('base64'),
        createdAt
      };
      entry.entryHash = computeEntryHash(entry);

      let res;
      try {
        res = await store.append(entry, prevHash, {
          idempotencyDigest: idemDigest,
          expectedHeadEtag: head?.etag
        });
      } catch (err) {
        const msg = String(err?.message || '');
        const retryable = attempt + 1 < attempts && [...RETRYABLE_JOURNAL_CAS_CODES].some((tag) => msg.includes(tag));
        if (retryable) continue;
        throw err;
      }
      if (res && res.appended === false && res.duplicate) {
        return { appended: false, duplicate: true, entryHash: res.entryHash };
      }
      return { appended: true, duplicate: false, seq, entryHash: entry.entryHash, entry };
    }
    throw conflictError('head_cas_failed');
  });
}

function validateEnvelopeForDecrypt(entry, expectedSeq, expectedPrevHash) {
  if (!isPlainObject(entry)) throw new Error('Journal entry must be an object');
  if (entry.v !== 1) throw new Error('Unsupported journal entry version');
  if (!Number.isSafeInteger(entry.seq) || entry.seq !== expectedSeq) {
    throw new Error(`Journal sequence mismatch at seq ${expectedSeq}`);
  }
  if (!Number.isSafeInteger(entry.epoch) || entry.epoch <= 0) {
    throw new Error(`Invalid journal epoch at seq ${expectedSeq}`);
  }
  if (!MARKET_SET.has(entry.market)) {
    throw new Error(`Invalid journal market at seq ${expectedSeq}`);
  }
  if (!hashesEqual(entry.prevHash, expectedPrevHash)) {
    throw new Error(`Journal prevHash mismatch at seq ${expectedSeq}`);
  }
  if (typeof entry.keyId !== 'string' || !KEY_ID_RE.test(entry.keyId) || FORBIDDEN_IDS.has(entry.keyId)) {
    throw new Error(`Invalid journal keyId at seq ${expectedSeq}`);
  }
  if (!Number.isFinite(entry.createdAt) || entry.createdAt < 0) {
    throw new Error(`Invalid journal createdAt at seq ${expectedSeq}`);
  }
  if (!hashesEqual(computeEntryHash(entry), entry.entryHash)) {
    throw new Error(`Journal entryHash mismatch at seq ${expectedSeq}`);
  }
}

function decryptEntryPayload(entry, keysById) {
  if (!Object.hasOwn(keysById, entry.keyId)) {
    throw new Error(`Journal key missing for seq ${entry.seq}`);
  }
  const keyBuf = parseJournalKey(keysById[entry.keyId]);
  const ivBuf = decodeStrictBase64(entry.iv, 12, 'iv');
  const tagBuf = decodeStrictBase64(entry.tag, 16, 'tag');
  const ctBuf = decodeStrictBase64(entry.ciphertext, undefined, 'ciphertext');

  let plainText;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
    decipher.setAAD(buildAad(entry));
    decipher.setAuthTag(tagBuf);
    plainText = Buffer.concat([decipher.update(ctBuf), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(`Journal decrypt failed at seq ${entry.seq}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(plainText);
  } catch {
    throw new Error(`Journal payload corrupted at seq ${entry.seq}`);
  }
  if (!isPlainObject(parsed) || !OP_TYPE_SET.has(parsed.opType)) {
    throw new Error(`Journal opType invalid at seq ${entry.seq}`);
  }
  if (typeof parsed.idempotencyKey !== 'string' || !IDEM_KEY_RE.test(parsed.idempotencyKey) || FORBIDDEN_IDS.has(parsed.idempotencyKey)) {
    throw new Error(`Journal idempotencyKey invalid at seq ${entry.seq}`);
  }
  if (parsed.createdAt !== entry.createdAt) {
    throw new Error(`Journal createdAt mismatch at seq ${entry.seq}`);
  }
  return parsed;
}

export function verifyAndDecryptJournal({
  entries,
  keysById,
  expectedGenesisPrevHash = GENESIS_HASH,
  startSeq = 1
}) {
  if (!Array.isArray(entries)) throw new Error('Journal entries must be an array');
  if (!isPlainObject(keysById)) throw new Error('keysById must be a plain object');
  if (!HEX64_RE.test(expectedGenesisPrevHash)) throw new Error('Invalid expectedGenesisPrevHash');
  if (!Number.isSafeInteger(startSeq) || startSeq < 1) throw new Error('Invalid startSeq');

  const records = [];
  const seenIdem = new Set();
  let expectedSeq = startSeq;
  let expectedPrevHash = expectedGenesisPrevHash;
  let prevEpoch = 0;

  for (const entry of entries) {
    validateEnvelopeForDecrypt(entry, expectedSeq, expectedPrevHash);
    if (entry.epoch < prevEpoch) {
      throw new Error(`Journal epoch regression at seq ${entry.seq}`);
    }
    const parsed = decryptEntryPayload(entry, keysById);
    if (seenIdem.has(parsed.idempotencyKey)) {
      throw new Error(`Journal duplicate idempotencyKey at seq ${entry.seq}`);
    }
    seenIdem.add(parsed.idempotencyKey);
    records.push({
      v: entry.v,
      seq: entry.seq,
      epoch: entry.epoch,
      market: entry.market,
      keyId: entry.keyId,
      opType: parsed.opType,
      idempotencyKey: parsed.idempotencyKey,
      payload: parsed.payload,
      createdAt: entry.createdAt,
      prevHash: entry.prevHash,
      entryHash: entry.entryHash
    });
    prevEpoch = entry.epoch;
    expectedSeq += 1;
    expectedPrevHash = entry.entryHash;
  }

  return {
    ok: true,
    records,
    lastSeq: entries.length ? expectedSeq - 1 : startSeq - 1,
    lastHash: expectedPrevHash
  };
}

export function createMemoryJournalStore({ maxEntries = 10_000 } = {}) {
  const entries = [];
  const idemMap = new Map();
  return {
    async getHead() {
      const last = entries.at(-1);
      return { seq: last ? last.seq : 0, hash: last ? last.entryHash : GENESIS_HASH, epoch: last ? last.epoch : 0 };
    },
    async findByIdempotencyDigest(digest) {
      return idemMap.get(digest) || null;
    },
    async append(entry, expectedPrevHash, meta = {}) {
      const last = entries.at(-1);
      const currentHash = last ? last.entryHash : GENESIS_HASH;
      const currentSeq = last ? last.seq : 0;
      if (expectedPrevHash !== currentHash) throw conflictError('prev_hash_mismatch');
      if (entry.seq !== currentSeq + 1) throw conflictError('seq_mismatch');
      if (last && Number.isSafeInteger(last.epoch) && entry.epoch < last.epoch) {
        throw conflictError('epoch_regression');
      }
      if (meta.idempotencyDigest && idemMap.has(meta.idempotencyDigest)) {
        return { appended: false, duplicate: true, entryHash: idemMap.get(meta.idempotencyDigest) };
      }
      if (entries.length >= maxEntries) throw new Error('journal_capacity_exceeded');
      entries.push(structuredClone(entry));
      if (meta.idempotencyDigest) idemMap.set(meta.idempotencyDigest, entry.entryHash);
      return { appended: true, duplicate: false, seq: entry.seq, entryHash: entry.entryHash };
    },
    async listEntries({ fromSeq = 1, limit } = {}) {
      const filtered = entries.filter((e) => e.seq >= fromSeq);
      const sliced = limit !== undefined ? filtered.slice(0, limit) : filtered;
      return sliced.map((e) => structuredClone(e));
    }
  };
}

const NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW || 0;
const TAIL_CHUNK_BYTES = 4096;
const SCAN_CHUNK_BYTES = 8192;

function forEachJournalLineSync(filePath, onLine) {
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
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, SCAN_CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      remainder += decoder.write(buf.subarray(0, bytesRead));
      let nlIdx = remainder.indexOf('\n');
      while (nlIdx !== -1) {
        const line = remainder.slice(0, nlIdx).trim();
        if (line.length > 0) onLine(line);
        remainder = remainder.slice(nlIdx + 1);
        nlIdx = remainder.indexOf('\n');
      }
    }
    remainder += decoder.end();
    const tail = remainder.trim();
    if (tail.length > 0) onLine(tail);
  } finally {
    fs.closeSync(fd);
  }
}

function readFileHeadSync(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (err) {
    if (err?.code === 'ENOENT') return { seq: 0, hash: GENESIS_HASH, epoch: 0 };
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size === 0) return { seq: 0, hash: GENESIS_HASH, epoch: 0 };

    let pos = stat.size;
    let suffix = Buffer.alloc(0);
    let endTrimmed = false;
    let lineBuf = null;

    while (pos > 0) {
      const readLen = Math.min(TAIL_CHUNK_BYTES, pos);
      pos -= readLen;
      const chunk = Buffer.allocUnsafe(readLen);
      let filled = 0;
      while (filled < readLen) {
        const n = fs.readSync(fd, chunk, filled, readLen - filled, pos + filled);
        if (n === 0) break;
        filled += n;
      }
      const combined = Buffer.concat([chunk.subarray(0, filled), suffix]);
      let endIdx = combined.length;
      if (!endTrimmed) {
        while (endIdx > 0 && (combined[endIdx - 1] === 0x0a || combined[endIdx - 1] === 0x0d || combined[endIdx - 1] === 0x20 || combined[endIdx - 1] === 0x09)) {
          endIdx -= 1;
        }
        if (endIdx === 0) {
          suffix = Buffer.alloc(0);
          continue;
        }
        endTrimmed = true;
      }
      const slice = combined.subarray(0, endIdx);
      const nlIdx = slice.lastIndexOf(0x0a);
      if (nlIdx !== -1) {
        lineBuf = slice.subarray(nlIdx + 1);
        break;
      }
      suffix = slice;
    }

    if (lineBuf === null) lineBuf = suffix;
    const lastLine = lineBuf.toString('utf8').trim();
    if (!lastLine) return { seq: 0, hash: GENESIS_HASH, epoch: 0 };
    const last = JSON.parse(lastLine);
    if (!isPlainObject(last) || !Number.isSafeInteger(last.seq) || last.seq <= 0 || !HEX64_RE.test(last.entryHash || '')) {
      throw new Error('Corrupted journal tail entry');
    }
    if (last.epoch !== undefined && (!Number.isSafeInteger(last.epoch) || last.epoch <= 0)) {
      throw new Error('Corrupted journal tail epoch');
    }
    return { seq: last.seq, hash: last.entryHash, epoch: last.epoch ?? null };
  } finally {
    fs.closeSync(fd);
  }
}

function rebuildIndexFromJournal(filePath, maxIndexEntries) {
  const map = new Map();
  forEachJournalLineSync(filePath, (line) => {
    const record = JSON.parse(line);
    if (!isPlainObject(record) || !Number.isSafeInteger(record.seq) || record.seq <= 0 || !HEX64_RE.test(record.entryHash || '')) {
      throw new Error('Corrupted journal entry during index rebuild');
    }
    if (record.idempotencyDigest !== undefined) {
      if (!HEX64_RE.test(record.idempotencyDigest)) {
        throw new Error('Corrupted journal idempotencyDigest during index rebuild');
      }
      map.set(record.idempotencyDigest, record.entryHash);
    }
  });
  if (map.size > maxIndexEntries) {
    return new Map([...map.entries()].slice(-maxIndexEntries));
  }
  return map;
}

function readSidecarIndex(indexPath, filePath, maxIndexEntries) {
  if (!fs.existsSync(indexPath)) {
    return rebuildIndexFromJournal(filePath, maxIndexEntries);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.v !== 1 || !Array.isArray(parsed.digests)) {
      return rebuildIndexFromJournal(filePath, maxIndexEntries);
    }
    const map = new Map();
    for (const pair of parsed.digests) {
      if (!Array.isArray(pair) || pair.length !== 2 || !HEX64_RE.test(pair[0]) || !HEX64_RE.test(pair[1])) {
        return rebuildIndexFromJournal(filePath, maxIndexEntries);
      }
      map.set(pair[0], pair[1]);
    }
    return map;
  } catch {
    return rebuildIndexFromJournal(filePath, maxIndexEntries);
  }
}

function fsyncDirBestEffort(dirPath) {
  let dirFd;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Best-effort: some platforms/filesystems disallow fsync on directory descriptors.
  } finally {
    if (dirFd !== undefined) {
      try { fs.closeSync(dirFd); } catch { /* ignore */ }
    }
  }
}

function writeSidecarIndex(indexPath, map, maxIndexEntries) {
  const entries = [...map.entries()];
  const trimmed = entries.length > maxIndexEntries ? entries.slice(-maxIndexEntries) : entries;
  const tmpPath = `${indexPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG, 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ v: 1, digests: trimmed }), 'utf8');
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, indexPath);
  fsyncDirBestEffort(path.dirname(indexPath));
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
      lockFd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG, 0o600);
      fs.writeFileSync(lockFd, `${process.pid}\n`, 'utf8');
      break;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        if (attempt === 0 && isDeadPidLockFile(lockPath)) {
          try { fs.unlinkSync(lockPath); } catch { /* raced with another cleaner */ }
          continue;
        }
        const lockErr = new Error('journal_locked');
        lockErr.code = 'JOURNAL_LOCKED';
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

export function createFileJournalStore(filePath, { maxIndexEntries = 20_000 } = {}) {
  if (typeof filePath !== 'string' || !filePath) throw new Error('filePath is required');
  const dir = path.dirname(filePath);
  const indexPath = `${filePath}.idx.json`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const initFd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | NOFOLLOW_FLAG, 0o600);
  try {
    fs.fchmodSync(initFd, 0o600);
  } finally {
    fs.closeSync(initFd);
  }

  return {
    async getHead() {
      return readFileHeadSync(filePath);
    },
    async findByIdempotencyDigest(digest) {
      return readSidecarIndex(indexPath, filePath, maxIndexEntries).get(digest) || null;
    },
    async append(entry, expectedPrevHash, meta = {}) {
      return withFileLock(filePath, () => {
        const current = readFileHeadSync(filePath);
        if (expectedPrevHash !== current.hash) throw conflictError('prev_hash_mismatch');
        if (entry.seq !== current.seq + 1) throw conflictError('seq_mismatch');
        if (current.seq > 0 && Number.isSafeInteger(current.epoch) && entry.epoch < current.epoch) {
          throw conflictError('epoch_regression');
        }
        const idx = readSidecarIndex(indexPath, filePath, maxIndexEntries);
        if (meta.idempotencyDigest && idx.has(meta.idempotencyDigest)) {
          return { appended: false, duplicate: true, entryHash: idx.get(meta.idempotencyDigest) };
        }
        const diskRecord = meta.idempotencyDigest && HEX64_RE.test(meta.idempotencyDigest)
          ? { ...entry, idempotencyDigest: meta.idempotencyDigest }
          : entry;
        const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | NOFOLLOW_FLAG, 0o600);
        try {
          fs.writeFileSync(fd, `${JSON.stringify(diskRecord)}\n`, 'utf8');
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        if (meta.idempotencyDigest) {
          idx.set(meta.idempotencyDigest, entry.entryHash);
          writeSidecarIndex(indexPath, idx, maxIndexEntries);
        }
        return { appended: true, duplicate: false, seq: entry.seq, entryHash: entry.entryHash };
      });
    },
    async listEntries({ fromSeq = 1, limit } = {}) {
      const items = [];
      forEachJournalLineSync(filePath, (line) => {
        if (limit !== undefined && items.length >= limit) return;
        const parsed = JSON.parse(line);
        if (!isPlainObject(parsed) || !Number.isSafeInteger(parsed.seq)) {
          throw new Error('Corrupted journal entry');
        }
        if (parsed.seq < fromSeq) return;
        const { idempotencyDigest: _idem, ...cleanEntry } = parsed;
        items.push(cleanEntry);
      });
      return items;
    }
  };
}

function normalizeBlobPrefix(prefix) {
  const clean = String(prefix || 'tb-journal-v1/').replace(/^\/+/, '');
  return clean.endsWith('/') ? clean : `${clean}/`;
}

export function createBlobJournalStore({ blobStore, prefix = 'tb-journal-v1/', maxHeadDigests = 5_000 } = {}) {
  if (!blobStore || typeof blobStore.getWithMetadata !== 'function' || typeof blobStore.setJSON !== 'function') {
    throw new Error('Blob store with getWithMetadata and setJSON is required');
  }
  const basePrefix = normalizeBlobPrefix(prefix);
  const headKey = `${basePrefix}head.json`;
  const entryKey = (seq) => `${basePrefix}entries/${String(seq).padStart(16, '0')}.json`;

  async function readHead() {
    const res = await blobStore.getWithMetadata(headKey, { type: 'json', consistency: 'strong' });
    if (!res?.data) {
      return { seq: 0, hash: GENESIS_HASH, epoch: 0, etag: null, idemMap: {} };
    }
    const idemMap = isPlainObject(res.data.idemMap) ? res.data.idemMap : {};
    return {
      seq: res.data.seq,
      hash: res.data.hash,
      epoch: Number.isSafeInteger(res.data.epoch) ? res.data.epoch : null,
      etag: res.etag ?? null,
      idemMap
    };
  }

  return {
    async getHead() {
      const head = await readHead();
      return { seq: head.seq, hash: head.hash, epoch: head.epoch, etag: head.etag };
    },
    async findByIdempotencyDigest(digest) {
      const head = await readHead();
      return Object.hasOwn(head.idemMap, digest) ? head.idemMap[digest] : null;
    },
    async append(entry, expectedPrevHash, meta = {}) {
      const head = await readHead();
      if (meta.expectedHeadEtag !== undefined && meta.expectedHeadEtag !== head.etag) {
        throw conflictError('head_etag_mismatch');
      }
      if (expectedPrevHash !== head.hash) throw conflictError('prev_hash_mismatch');
      if (entry.seq !== head.seq + 1) throw conflictError('seq_mismatch');
      if (head.seq > 0 && Number.isSafeInteger(head.epoch) && entry.epoch < head.epoch) {
        throw conflictError('epoch_regression');
      }
      if (meta.idempotencyDigest && Object.hasOwn(head.idemMap, meta.idempotencyDigest)) {
        return { appended: false, duplicate: true, entryHash: head.idemMap[meta.idempotencyDigest] };
      }

      const key = entryKey(entry.seq);
      const entryWrite = await blobStore.setJSON(key, entry, { onlyIfNew: true });
      if (entryWrite?.modified === false) {
        // Recover cleanly if a previous partial failure left an identical orphan entry before head CAS.
        const existing = await blobStore.get(key, { type: 'json', consistency: 'strong' });
        if (!existing || !hashesEqual(existing.entryHash, entry.entryHash)) {
          throw conflictError('journal_orphan_conflict');
        }
      }

      const nextEntries = Object.entries(head.idemMap);
      if (meta.idempotencyDigest) nextEntries.push([meta.idempotencyDigest, entry.entryHash]);
      const trimmed = nextEntries.length > maxHeadDigests ? nextEntries.slice(-maxHeadDigests) : nextEntries;
      const nextHead = {
        v: 1,
        seq: entry.seq,
        hash: entry.entryHash,
        epoch: entry.epoch,
        updatedAt: entry.createdAt ?? Date.now(),
        idemMap: Object.fromEntries(trimmed)
      };
      const headOpts = head.etag === null ? { onlyIfNew: true } : { onlyIfMatch: head.etag };
      const headWrite = await blobStore.setJSON(headKey, nextHead, headOpts);
      if (headWrite?.modified === false) throw conflictError('head_cas_failed');

      return { appended: true, duplicate: false, seq: entry.seq, entryHash: entry.entryHash, etag: headWrite?.etag ?? null };
    },
    async listEntries({ fromSeq = 1, limit } = {}) {
      const keys = [];
      let cursor;
      do {
        const opts = { prefix: `${basePrefix}entries/` };
        if (cursor !== undefined) opts.cursor = cursor;
        const listed = await blobStore.list(opts);
        for (const b of (listed?.blobs || [])) {
          if (b?.key) keys.push(b.key);
        }
        const nextCursor = listed?.cursor || null;
        if (nextCursor && nextCursor === cursor) {
          throw new Error('journal_list_cursor_stalled');
        }
        cursor = nextCursor;
      } while (cursor);
      keys.sort();
      const result = [];
      for (const key of keys) {
        const item = await blobStore.get(key, { type: 'json' });
        if (!item || item.seq < fromSeq) continue;
        result.push(item);
        if (limit !== undefined && result.length >= limit) break;
      }
      return result;
    }
  };
}

function parseTimestampMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

export function evaluateJournalRpo({
  lastSnapshotAt,
  lastJournalSyncedAt,
  now = Date.now(),
  maxRpoMs = 300_000
}) {
  const fail = (reason, snapshotAgeMs = null, journalAgeMs = null) => ({
    ok: false,
    rpoBreached: true,
    snapshotAgeMs,
    journalAgeMs,
    forcePreflightOnRecovery: true,
    reason
  });
  if (!Number.isFinite(now) || now < 0 || !Number.isFinite(maxRpoMs) || maxRpoMs <= 0) {
    return fail('invalid_evaluation_window');
  }
  const snapshotMs = parseTimestampMs(lastSnapshotAt);
  const journalMs = parseTimestampMs(lastJournalSyncedAt);
  if (snapshotMs === null) return fail('invalid_snapshot_timestamp');
  if (journalMs === null) return fail('invalid_journal_timestamp');
  if (snapshotMs > now) return fail('future_snapshot_timestamp');
  if (journalMs > now) return fail('future_journal_timestamp');

  const snapshotAgeMs = now - snapshotMs;
  const journalAgeMs = now - journalMs;
  if (journalAgeMs > maxRpoMs) {
    return fail('journal_rpo_exceeded', snapshotAgeMs, journalAgeMs);
  }
  return {
    ok: true,
    rpoBreached: false,
    snapshotAgeMs,
    journalAgeMs,
    forcePreflightOnRecovery: true,
    reason: 'within_rpo'
  };
}
