#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createBlobJournalStore, parseJournalKey } from '../netlify/functions/lib/encrypted-journal.mjs';
import { createOciRecoveryStore } from '../netlify/functions/lib/oci-recovery-store.mjs';
import { parseLocalPgConfig } from '../netlify/functions/lib/oracle-local-sql.mjs';

export const DEFAULT_CHUNK_SIZE_BYTES = 512 * 1024;
export const DEFAULT_MAX_STORAGE_BYTES = 15 * 1024 * 1024 * 1024;
export const DEFAULT_MAX_MONTHLY_REQUESTS = 40_000;
export const DEFAULT_OCI_TIMEOUT_MS = 15_000;

const MAX_OCI_OBJECT_BYTES = 2 * 1024 * 1024;
const MAX_SAFE_CHUNK_RAW_BYTES = 1024 * 1024;
const NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW || 0;
const HEX64_RE = /^[a-f0-9]{64}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const BACKUP_STORE_NAME = 'tb-oracle-pg-backups-v1';
const JOURNAL_STORE_NAME = 'tb-oracle-encrypted-journal-v1';
const DEFAULT_LOCK_DIR = '/var/lib/tb-oracle-backup';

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

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX64_RE.test(a) || !HEX64_RE.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function decodeStrictBase64(value, expectedBytes, label) {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !B64_RE.test(value)) {
    throw codedError(`Invalid base64 encoding for ${label}`, 'backup_invalid_encoding');
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) {
    throw codedError(`Non-canonical base64 encoding for ${label}`, 'backup_invalid_encoding');
  }
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    throw codedError(`Invalid byte length for ${label}`, 'backup_invalid_encoding');
  }
  return buf;
}

function validateSafeId(value, label, re = SAFE_ID_RE) {
  if (typeof value !== 'string' || !re.test(value) || FORBIDDEN_IDS.has(value) || value === '.' || value === '..' || value.includes('..')) {
    throw codedError(`Invalid ${label}`, 'backup_invalid_id');
  }
  return value;
}

function validateJournalHead(head) {
  if (!isPlainObject(head)) {
    throw codedError('journalHead must be an object', 'invalid_journal_head');
  }
  if (!Number.isSafeInteger(head.seq) || head.seq < 0) {
    throw codedError('journalHead.seq must be a non-negative safe integer', 'invalid_journal_head');
  }
  if (typeof head.hash !== 'string' || !HEX64_RE.test(head.hash)) {
    throw codedError('journalHead.hash must be a 64-char lowercase hex SHA-256', 'invalid_journal_head');
  }
  return { seq: head.seq, hash: head.hash };
}

function validateStore(store) {
  if (
    !store
    || typeof store.getWithMetadata !== 'function'
    || typeof store.get !== 'function'
    || typeof store.setJSON !== 'function'
    || typeof store.list !== 'function'
  ) {
    throw codedError('Valid recovery store is required', 'backup_invalid_store');
  }
}

function buildChunkAad(manifestId, index, keyId) {
  return Buffer.from(`tb-backup|v1|${manifestId}|${index}|${keyId}`, 'utf8');
}

function chunkKeyFor(manifestId, index) {
  return `backups/${manifestId}/chunks/${String(index).padStart(6, '0')}.json`;
}

function manifestKeyFor(manifestId) {
  return `backups/${manifestId}/manifest.json`;
}

function monthKeyFromMs(ts) {
  if (!Number.isFinite(ts) || ts < 0) {
    throw codedError('Invalid timestamp', 'backup_invalid_timestamp');
  }
  return new Date(Math.trunc(ts)).toISOString().slice(0, 7);
}

function readPreviousQuota(latestData, monthKey) {
  if (!latestData) {
    return { usedBytes: 0, monthRequests: 0, quotaState: 'initialized' };
  }
  const q = latestData.quota;
  if (
    !isPlainObject(q)
    || !Number.isSafeInteger(q.usedBytes)
    || q.usedBytes < 0
    || typeof q.monthKey !== 'string'
    || !MONTH_KEY_RE.test(q.monthKey)
    || !Number.isSafeInteger(q.monthRequests)
    || q.monthRequests < 0
  ) {
    return { usedBytes: 0, monthRequests: 0, quotaState: 'missing_previous_quota' };
  }
  if (q.monthKey !== monthKey) {
    return { usedBytes: q.usedBytes, monthRequests: 0, quotaState: 'month_reset' };
  }
  return { usedBytes: q.usedBytes, monthRequests: q.monthRequests, quotaState: 'tracked' };
}

async function streamAndUploadDump(dumpReader, maxChunkBytes, allowEmpty, onChunk) {
  if (typeof dumpReader !== 'function') {
    throw codedError('dumpReader function is required', 'backup_invalid_dump_reader');
  }
  const source = await dumpReader();
  const hasher = crypto.createHash('sha256');
  let pending = Buffer.alloc(0);
  let totalPlainBytes = 0;

  const pushPart = async (part) => {
    const buf = Buffer.isBuffer(part) ? part : (part instanceof Uint8Array ? Buffer.from(part) : null);
    if (!buf) {
      throw codedError('dumpReader yielded non-binary data', 'backup_invalid_dump');
    }
    if (buf.length === 0) return;
    hasher.update(buf);
    totalPlainBytes += buf.length;
    let combined = pending.length > 0 ? Buffer.concat([pending, buf]) : buf;
    while (combined.length >= maxChunkBytes) {
      const chunk = Buffer.from(combined.subarray(0, maxChunkBytes));
      combined = combined.subarray(maxChunkBytes);
      await onChunk(chunk);
    }
    pending = combined.length > 0 ? Buffer.from(combined) : Buffer.alloc(0);
  };

  if (Buffer.isBuffer(source) || source instanceof Uint8Array) {
    await pushPart(source);
  } else if (source && typeof source[Symbol.asyncIterator] === 'function') {
    for await (const part of source) {
      await pushPart(part);
    }
  } else if (source && typeof source[Symbol.iterator] === 'function') {
    for (const part of source) {
      await pushPart(part);
    }
  } else {
    throw codedError('dumpReader must return a Buffer or iterable stream', 'backup_invalid_dump');
  }

  if (pending.length > 0) {
    const lastChunk = pending;
    pending = Buffer.alloc(0);
    await onChunk(lastChunk);
  }
  if (!allowEmpty && totalPlainBytes === 0) {
    throw codedError('Backup dump is empty', 'backup_empty_dump');
  }
  return {
    totalPlainBytes,
    plaintextSha256: hasher.digest('hex')
  };
}

function encryptChunk({ manifestId, index, keyBuf, keyId, plainBuf }) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(buildChunkAad(manifestId, index, keyId));
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  const plainSha256 = sha256Hex(plainBuf);
  const cipherSha256 = sha256Hex(ciphertext);
  const envelope = {
    v: 1,
    alg: 'aes-256-gcm',
    manifestId,
    index,
    keyId,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    plainBytes: plainBuf.length,
    plainSha256,
    cipherSha256,
    ciphertext: ciphertext.toString('base64')
  };
  const storedBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (storedBytes > MAX_OCI_OBJECT_BYTES) {
    throw codedError('Encrypted backup chunk exceeds OCI 2 MiB limit', 'backup_chunk_too_large');
  }
  return {
    envelope,
    meta: {
      index,
      key: chunkKeyFor(manifestId, index),
      keyId,
      plainBytes: plainBuf.length,
      plainSha256,
      storedBytes,
      cipherSha256
    }
  };
}

async function listAllKeys(store, prefix) {
  const keys = [];
  let cursor;
  do {
    const opts = cursor !== undefined ? { prefix, cursor } : { prefix };
    const page = await store.list(opts);
    if (!page || !Array.isArray(page.blobs)) {
      throw codedError('Invalid backup list response', 'backup_list_invalid');
    }
    for (const blob of page.blobs) {
      if (typeof blob?.key === 'string') keys.push(blob.key);
    }
    const nextCursor = page.cursor || null;
    if (nextCursor && nextCursor === cursor) {
      throw codedError('Backup list cursor stalled', 'backup_list_stalled');
    }
    cursor = nextCursor;
  } while (cursor);
  return keys;
}

function resolveDecryptionKey(chunkKeyId, { key, keysById }) {
  if (keysById !== undefined && keysById !== null) {
    if (!isPlainObject(keysById)) {
      throw codedError('keysById must be a plain object', 'backup_invalid_keys');
    }
    if (!Object.hasOwn(keysById, chunkKeyId)) {
      throw codedError(`Missing decryption key for ${chunkKeyId}`, 'backup_key_missing');
    }
    return parseJournalKey(keysById[chunkKeyId]);
  }
  if (key === undefined || key === null) {
    throw codedError('Backup decryption key is required', 'backup_key_missing');
  }
  return parseJournalKey(key);
}

function assertQuota(usedBytes, monthRequests, maxStorageBytes, maxMonthlyRequests) {
  if (usedBytes > maxStorageBytes || monthRequests > maxMonthlyRequests) {
    throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
  }
}

export async function runIncrementalBackup({
  store,
  key,
  keyId = 'b1',
  getJournalHead,
  dumpReader,
  maxChunkBytes = DEFAULT_CHUNK_SIZE_BYTES,
  maxStorageBytes = DEFAULT_MAX_STORAGE_BYTES,
  maxMonthlyRequests = DEFAULT_MAX_MONTHLY_REQUESTS,
  now = () => Date.now(),
  backupId = null,
  allowEmpty = false,
  onWarning = null
} = {}) {
  validateStore(store);
  const keyBuf = parseJournalKey(key);
  validateSafeId(keyId, 'keyId', KEY_ID_RE);
  if (typeof getJournalHead !== 'function') {
    throw codedError('getJournalHead function is required', 'invalid_journal_head');
  }
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0 || maxChunkBytes > MAX_SAFE_CHUNK_RAW_BYTES) {
    throw codedError('maxChunkBytes must be between 1 and 1 MiB', 'backup_invalid_chunk_size');
  }
  if (!Number.isSafeInteger(maxStorageBytes) || maxStorageBytes <= 0) {
    throw codedError('maxStorageBytes must be a positive safe integer', 'backup_invalid_quota');
  }
  if (!Number.isSafeInteger(maxMonthlyRequests) || maxMonthlyRequests <= 0) {
    throw codedError('maxMonthlyRequests must be a positive safe integer', 'backup_invalid_quota');
  }

  const createdAt = Math.trunc(now());
  const monthKey = monthKeyFromMs(createdAt);
  const latest = await store.getWithMetadata('latest.json');
  if (latest !== null && !isPlainObject(latest?.data)) {
    throw codedError('Corrupted latest.json pointer', 'backup_latest_invalid');
  }
  if (latest !== null && (typeof latest.etag !== 'string' || !latest.etag)) {
    throw codedError('latest.json missing ETag', 'backup_latest_missing_etag');
  }

  const journalHead = validateJournalHead(await getJournalHead());
  if (latest?.data?.journalHead) {
    const prevHead = validateJournalHead(latest.data.journalHead);
    if (prevHead.seq === journalHead.seq && hashesEqual(prevHead.hash, journalHead.hash)) {
      return { status: 'unchanged', manifestId: latest.data.manifestId, journalHead };
    }
    if (prevHead.seq > journalHead.seq) {
      throw codedError('Journal head regressed relative to latest backup', 'journal_head_regressed');
    }
    if (prevHead.seq === journalHead.seq && !hashesEqual(prevHead.hash, journalHead.hash)) {
      throw codedError('Journal head hash diverged at same sequence', 'journal_head_conflict');
    }
  }

  const { usedBytes: prevUsedBytes, monthRequests: prevMonthRequests, quotaState } = readPreviousQuota(latest?.data, monthKey);
  if (quotaState === 'missing_previous_quota' && typeof onWarning === 'function') {
    onWarning({ event: 'oci_backup_warning', code: 'backup_quota_missing' });
  }
  const minEstimatedRequests = 2 + (allowEmpty ? 0 : 1) + 1 + 1;
  if (
    prevUsedBytes >= maxStorageBytes
    || prevMonthRequests >= maxMonthlyRequests
    || prevMonthRequests + minEstimatedRequests > maxMonthlyRequests
  ) {
    throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
  }

  const manifestId = backupId !== null && backupId !== undefined
    ? validateSafeId(backupId, 'backupId')
    : `b-${String(journalHead.seq).padStart(12, '0')}-${journalHead.hash.slice(0, 12)}-${createdAt}-${crypto.randomBytes(4).toString('hex')}`;

  const chunksMeta = [];
  let totalStoredBytes = 0;
  const { totalPlainBytes, plaintextSha256 } = await streamAndUploadDump(
    dumpReader,
    maxChunkBytes,
    allowEmpty,
    async (plainBuf) => {
      const index = chunksMeta.length;
      const nextEstimatedRequests = 2 + (index + 1) + 1 + 1;
      const { envelope, meta } = encryptChunk({
        manifestId,
        index,
        keyBuf,
        keyId,
        plainBuf
      });
      assertQuota(
        prevUsedBytes + totalStoredBytes + meta.storedBytes,
        prevMonthRequests + nextEstimatedRequests,
        maxStorageBytes,
        maxMonthlyRequests
      );
      const writeRes = await store.setJSON(meta.key, envelope, { onlyIfNew: true });
      if (!writeRes?.modified) {
        throw codedError(`Backup chunk already exists: ${meta.index}`, 'backup_chunk_conflict');
      }
      totalStoredBytes += meta.storedBytes;
      chunksMeta.push(meta);
    }
  );

  const chunkCount = chunksMeta.length;
  // GET latest + GET head.json + PUT chunks + PUT manifest + PUT latest
  const estimatedRequests = 2 + chunkCount + 1 + 1;
  const manifestKey = manifestKeyFor(manifestId);
  const manifest = {
    v: 1,
    manifestId,
    keyId,
    createdAt,
    journalHead,
    chunkCount,
    chunkSizeBytes: maxChunkBytes,
    totalPlainBytes,
    totalStoredBytes,
    plaintextSha256,
    chunks: chunksMeta
  };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');
  if (manifestBytes > MAX_OCI_OBJECT_BYTES) {
    throw codedError('Backup manifest exceeds OCI 2 MiB limit', 'backup_manifest_too_large');
  }

  const newUsedBytes = prevUsedBytes + totalStoredBytes + manifestBytes;
  const newMonthRequests = prevMonthRequests + estimatedRequests;
  assertQuota(newUsedBytes, newMonthRequests, maxStorageBytes, maxMonthlyRequests);

  const manifestWrite = await store.setJSON(manifestKey, manifest, { onlyIfNew: true });
  if (!manifestWrite?.modified) {
    throw codedError('Backup manifest already exists', 'backup_manifest_conflict');
  }

  const quota = {
    usedBytes: newUsedBytes,
    monthKey,
    monthRequests: newMonthRequests
  };
  const latestPayload = {
    v: 1,
    manifestId,
    manifestKey,
    keyId,
    journalHead,
    totalPlainBytes,
    plaintextSha256,
    chunkCount,
    updatedAt: createdAt,
    quota
  };
  const latestOpts = latest ? { onlyIfMatch: latest.etag } : { onlyIfNew: true };
  const latestWrite = await store.setJSON('latest.json', latestPayload, latestOpts);
  if (!latestWrite?.modified) {
    throw codedError('Concurrent update detected on latest.json', 'backup_latest_cas_conflict');
  }

  return {
    status: 'stored',
    manifestId,
    manifestKey,
    journalHead,
    chunkCount,
    totalPlainBytes,
    totalStoredBytes,
    plaintextSha256,
    quota,
    quotaState
  };
}

function validateManifestSchema(manifest, manifestId, allowEmpty) {
  if (!isPlainObject(manifest) || manifest.v !== 1) {
    throw codedError('Unsupported backup manifest version', 'backup_manifest_invalid');
  }
  if (manifest.manifestId !== manifestId) {
    throw codedError('Backup manifestId mismatch', 'backup_manifest_invalid');
  }
  validateSafeId(manifest.keyId, 'manifest.keyId', KEY_ID_RE);
  if (!Number.isSafeInteger(manifest.totalPlainBytes) || manifest.totalPlainBytes < 0) {
    throw codedError('Backup manifest totalPlainBytes invalid', 'backup_manifest_invalid');
  }
  if (manifest.totalPlainBytes === 0) {
    if (!allowEmpty) {
      throw codedError('Backup dump is empty', 'backup_empty_dump');
    }
    if (manifest.chunkCount !== 0) {
      throw codedError('Backup manifest chunkCount invalid for empty dump', 'backup_manifest_invalid');
    }
  } else if (!Number.isSafeInteger(manifest.chunkCount) || manifest.chunkCount < 1) {
    throw codedError('Backup manifest chunkCount invalid', 'backup_manifest_invalid');
  }
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length !== manifest.chunkCount) {
    throw codedError('Backup manifest chunks list invalid', 'backup_manifest_invalid');
  }
  if (!HEX64_RE.test(manifest.plaintextSha256 || '')) {
    throw codedError('Backup manifest plaintextSha256 invalid', 'backup_manifest_invalid');
  }
}

export async function restoreBackup({
  store,
  key,
  keysById,
  manifestId = null,
  allowEmpty = false
} = {}) {
  validateStore(store);
  let targetManifestId = manifestId;
  let targetManifestKey;
  if (!targetManifestId) {
    const latest = await store.getWithMetadata('latest.json');
    if (!latest?.data?.manifestKey || !latest?.data?.manifestId) {
      throw codedError('latest.json backup pointer missing', 'backup_latest_missing');
    }
    targetManifestId = validateSafeId(latest.data.manifestId, 'manifestId');
    targetManifestKey = manifestKeyFor(targetManifestId);
    if (latest.data.manifestKey !== targetManifestKey) {
      throw codedError('latest.json manifestKey mismatch', 'backup_manifest_invalid');
    }
  } else {
    targetManifestId = validateSafeId(targetManifestId, 'manifestId');
    targetManifestKey = manifestKeyFor(targetManifestId);
  }

  const manifest = await store.get(targetManifestKey);
  if (!manifest) {
    throw codedError('Backup manifest not found', 'backup_manifest_missing');
  }
  validateManifestSchema(manifest, targetManifestId, allowEmpty);

  const prefix = `backups/${targetManifestId}/chunks/`;
  const listedKeys = new Set(await listAllKeys(store, prefix));
  const expectedKeys = new Set();
  for (let i = 0; i < manifest.chunkCount; i += 1) {
    const meta = manifest.chunks[i];
    const expectedKey = chunkKeyFor(targetManifestId, i);
    if (!isPlainObject(meta) || meta.index !== i || meta.key !== expectedKey) {
      throw codedError(`Backup manifest chunk entry invalid at index ${i}`, 'backup_manifest_invalid');
    }
    if (!HEX64_RE.test(meta.plainSha256 || '') || !HEX64_RE.test(meta.cipherSha256 || '')) {
      throw codedError(`Backup manifest digest invalid at index ${i}`, 'backup_manifest_invalid');
    }
    if (!Number.isSafeInteger(meta.plainBytes) || meta.plainBytes < 0) {
      throw codedError(`Backup manifest plainBytes invalid at index ${i}`, 'backup_manifest_invalid');
    }
    expectedKeys.add(expectedKey);
  }
  for (const expectedKey of expectedKeys) {
    if (!listedKeys.has(expectedKey)) {
      throw codedError(`Missing backup chunk: ${expectedKey}`, 'backup_chunks_missing');
    }
  }
  if (listedKeys.size !== expectedKeys.size) {
    throw codedError('Unexpected extra backup chunks detected', 'backup_chunks_unexpected');
  }

  const plainParts = [];
  for (let i = 0; i < manifest.chunkCount; i += 1) {
    const meta = manifest.chunks[i];
    const chunkKeyId = meta.keyId ?? manifest.keyId;
    validateSafeId(chunkKeyId, 'chunk.keyId', KEY_ID_RE);
    const chunkObj = await store.get(meta.key);
    if (!isPlainObject(chunkObj)) {
      throw codedError(`Backup chunk missing at index ${i}`, 'backup_chunks_missing');
    }
    if (
      chunkObj.v !== 1
      || chunkObj.alg !== 'aes-256-gcm'
      || chunkObj.manifestId !== targetManifestId
      || chunkObj.index !== i
      || chunkObj.keyId !== chunkKeyId
    ) {
      throw codedError(`Backup chunk envelope mismatch at index ${i}`, 'backup_chunk_tampered');
    }
    if (!hashesEqual(chunkObj.cipherSha256, meta.cipherSha256) || !hashesEqual(chunkObj.plainSha256, meta.plainSha256)) {
      throw codedError(`Backup chunk digest metadata mismatch at index ${i}`, 'backup_chunk_tampered');
    }
    const keyBuf = resolveDecryptionKey(chunkKeyId, { key, keysById });
    const iv = decodeStrictBase64(chunkObj.iv, 12, 'iv');
    const tag = decodeStrictBase64(chunkObj.tag, 16, 'tag');
    const ciphertext = decodeStrictBase64(chunkObj.ciphertext, undefined, 'ciphertext');
    if (!hashesEqual(sha256Hex(ciphertext), meta.cipherSha256)) {
      throw codedError(`Backup chunk ciphertext digest mismatch at index ${i}`, 'backup_chunk_tampered');
    }

    let plain;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
      decipher.setAAD(buildChunkAad(targetManifestId, i, chunkKeyId));
      decipher.setAuthTag(tag);
      plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw codedError(`Backup chunk decryption failed at index ${i}`, 'backup_decrypt_failed');
    }
    if (plain.length !== meta.plainBytes || !hashesEqual(sha256Hex(plain), meta.plainSha256)) {
      throw codedError(`Backup chunk plaintext verification failed at index ${i}`, 'backup_chunk_tampered');
    }
    plainParts.push(plain);
  }

  const full = Buffer.concat(plainParts);
  if (!allowEmpty && full.length === 0) {
    throw codedError('Restored backup dump is empty', 'backup_empty_dump');
  }
  if (full.length !== manifest.totalPlainBytes || !hashesEqual(sha256Hex(full), manifest.plaintextSha256)) {
    throw codedError('Restored backup digest or size mismatch', 'backup_integrity_failed');
  }
  return full;
}

function parsePositiveIntEnv(raw, fallback, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw codedError(`Invalid integer for ${label}`, 'backup_invalid_quota');
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw codedError(`Invalid range for ${label}`, 'backup_invalid_quota');
  }
  return num;
}

function resolveBackupLockPath(env) {
  const explicit = String(env?.TB_BACKUP_LOCK_PATH || '').trim();
  if (explicit) {
    if (explicit.includes('\0')) throw codedError('Invalid TB_BACKUP_LOCK_PATH', 'backup_invalid_lock_path');
    return explicit;
  }
  const stateDir = String(env?.TB_BACKUP_STATE_DIR || '').trim();
  if (stateDir) {
    if (stateDir.includes('\0')) throw codedError('Invalid TB_BACKUP_STATE_DIR', 'backup_invalid_lock_path');
    return path.join(stateDir, 'backup.lock');
  }
  if (fs.existsSync(DEFAULT_LOCK_DIR)) {
    return path.join(DEFAULT_LOCK_DIR, 'backup.lock');
  }
  return null;
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLockInfo(lockPath) {
  let fd;
  try {
    fd = fs.openSync(lockPath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096) return null;
    const raw = fs.readFileSync(fd, 'utf8').trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) return { pid: Number(raw), token: null };
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed) || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) return null;
    return { pid: parsed.pid, token: typeof parsed.token === 'string' ? parsed.token : null };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function acquireBackupLock(lockPath) {
  if (!lockPath) return () => {};
  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const token = crypto.randomUUID();
  const payload = `${JSON.stringify({ pid: process.pid, token, startedAt: Date.now() })}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(
        lockPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
        0o600
      );
      fs.writeFileSync(fd, payload);
      fs.fchmodSync(fd, 0o600);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      return () => {
        const current = readLockInfo(lockPath);
        if (current && current.token === token) {
          try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
        }
      };
    } catch (err) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
        try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
      }
      if (err?.code !== 'EEXIST') {
        throw codedError('Unable to acquire backup lockfile', 'backup_lock_failed');
      }
      const existing = readLockInfo(lockPath);
      if (!existing || isProcessAlive(existing.pid)) {
        throw codedError('Backup already running', 'backup_locked');
      }
      if (attempt === 0) {
        try { fs.unlinkSync(lockPath); } catch { /* ignore concurrent removal */ }
        continue;
      }
      throw codedError('Backup already running', 'backup_locked');
    }
  }
  throw codedError('Backup already running', 'backup_locked');
}

function buildPgDumpEnv(pgUrl, baseEnv) {
  let cfg;
  try {
    cfg = parseLocalPgConfig(pgUrl, { env: baseEnv });
  } catch {
    throw codedError('Invalid local PostgreSQL URL for pg_dump', 'backup_invalid_pg_url');
  }
  const childEnv = {
    PATH: baseEnv?.PATH || process.env.PATH || '',
    PGHOST: cfg.host,
    PGPORT: String(cfg.port),
    PGDATABASE: cfg.database,
    PGSSLMODE: 'disable'
  };
  if (cfg.user) childEnv.PGUSER = cfg.user;
  if (cfg.password) childEnv.PGPASSWORD = cfg.password;
  return childEnv;
}

function resolveCliBackupKey(env) {
  const backupKeyId = String(env?.TB_BACKUP_KEY_ID || '').trim();
  const journalKeyId = String(env?.TB_JOURNAL_KEY_ID || 'k1').trim();
  if (env?.TB_BACKUP_KEY_B64) {
    return {
      key: parseJournalKey(env.TB_BACKUP_KEY_B64),
      keyId: validateSafeId(backupKeyId || 'b1', 'TB_BACKUP_KEY_ID', KEY_ID_RE)
    };
  }
  if (env?.TB_JOURNAL_KEY_B64 && (!backupKeyId || backupKeyId === journalKeyId)) {
    return {
      key: parseJournalKey(env.TB_JOURNAL_KEY_B64),
      keyId: validateSafeId(backupKeyId || journalKeyId, 'TB_BACKUP_KEY_ID', KEY_ID_RE)
    };
  }
  throw codedError('TB_BACKUP_KEY_B64 is required for distinct TB_BACKUP_KEY_ID', 'backup_key_missing');
}

function createPgDumpReader(pgUrl, env, spawnFn) {
  return async function* dumpReader() {
    const childEnv = buildPgDumpEnv(pgUrl, env);
    const child = spawnFn('pg_dump', ['-Fc', '--no-owner', '--no-privileges'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    // Drain stderr without echoing connection strings or credentials.
    child.stderr?.resume();
    let exitError = null;
    const exitPromise = new Promise((resolve) => {
      child.once('error', (err) => {
        exitError = codedError(`pg_dump spawn failed (${err?.code || 'error'})`, 'backup_pg_dump_failed');
        resolve();
      });
      child.once('close', (code) => {
        if (code !== 0) {
          exitError = codedError(`pg_dump exited with code ${code}`, 'backup_pg_dump_failed');
        }
        resolve();
      });
    });
    for await (const chunk of child.stdout) {
      yield chunk;
    }
    await exitPromise;
    if (exitError) throw exitError;
  };
}

export async function runBackupCli(env = process.env, deps = {}) {
  const {
    createOciRecoveryStoreFn = createOciRecoveryStore,
    createBlobJournalStoreFn = createBlobJournalStore,
    spawnFn = spawn,
    now = () => Date.now(),
    warnFn = (entry) => {
      const code = String(entry?.code || 'backup_warning').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'backup_warning';
      process.stderr.write(`${JSON.stringify({ event: 'oci_backup_warning', code })}\n`);
    }
  } = deps;
  const recoveryUrl = String(env?.TB_OCI_RECOVERY_URL || '').trim();
  const pgUrl = String(env?.TB_ORACLE_PG_URL || '').trim();
  if (!recoveryUrl) throw codedError('TB_OCI_RECOVERY_URL is required', 'backup_missing_oci_url');
  if (!pgUrl) throw codedError('TB_ORACLE_PG_URL is required', 'backup_missing_pg_url');
  buildPgDumpEnv(pgUrl, env);
  const { key, keyId } = resolveCliBackupKey(env);
  const maxStorageBytes = parsePositiveIntEnv(
    env?.TB_BACKUP_MAX_STORAGE_BYTES,
    DEFAULT_MAX_STORAGE_BYTES,
    'TB_BACKUP_MAX_STORAGE_BYTES'
  );
  const maxMonthlyRequests = parsePositiveIntEnv(
    env?.TB_BACKUP_MAX_MONTHLY_REQUESTS,
    DEFAULT_MAX_MONTHLY_REQUESTS,
    'TB_BACKUP_MAX_MONTHLY_REQUESTS'
  );
  const releaseLock = acquireBackupLock(resolveBackupLockPath(env));

  try {
    const backupStore = createOciRecoveryStoreFn({
      url: recoveryUrl,
      name: BACKUP_STORE_NAME,
      timeoutMs: DEFAULT_OCI_TIMEOUT_MS
    });
    const journalBlobStore = createOciRecoveryStoreFn({
      url: recoveryUrl,
      name: JOURNAL_STORE_NAME,
      timeoutMs: DEFAULT_OCI_TIMEOUT_MS
    });
    const journalReader = createBlobJournalStoreFn({ blobStore: journalBlobStore });
    const getJournalHead = async () => {
      const head = await journalReader.getHead();
      return validateJournalHead({ seq: head?.seq, hash: head?.hash });
    };

    return await runIncrementalBackup({
      store: backupStore,
      key,
      keyId,
      getJournalHead,
      dumpReader: createPgDumpReader(pgUrl, env, spawnFn),
      maxStorageBytes,
      maxMonthlyRequests,
      now,
      onWarning: warnFn
    });
  } finally {
    releaseLock();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runBackupCli(process.env)
    .then((result) => {
      const safe = {
        event: 'oci_backup_complete',
        status: result.status,
        manifestId: result.manifestId ?? null,
        journalSeq: result.journalHead?.seq ?? null,
        chunkCount: result.chunkCount ?? null,
        totalPlainBytes: result.totalPlainBytes ?? null
      };
      process.stdout.write(`${JSON.stringify(safe)}\n`);
    })
    .catch((err) => {
      const code = String(err?.code || 'backup_failed').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'backup_failed';
      process.stderr.write(`${JSON.stringify({ event: 'oci_backup_failed', code })}\n`);
      process.exit(1);
    });
}
