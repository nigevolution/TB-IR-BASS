#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { parseJournalKey } from '../netlify/functions/lib/encrypted-journal.mjs';
import { createOciRecoveryStore } from '../netlify/functions/lib/oci-recovery-store.mjs';
import {
  DEFAULT_MAX_MONTHLY_REQUESTS,
  DEFAULT_MAX_STORAGE_BYTES
} from './oci-automatic-backup.mjs';

export const DEFAULT_OBJECT_RAW_BYTES = 1024 * 1024;
export const MAX_WAL_RAW_BYTES = 64 * 1024 * 1024;
export const DEFAULT_OCI_TIMEOUT_MS = 15_000;

const WAL_NAME_RE = /^([0-9A-Fa-f]{24}(\.[0-9A-Fa-f]{8}\.backup)?(\.partial)?|[0-9A-Fa-f]{8}\.history)$/;
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_OCI_OBJECT_BYTES = 2 * 1024 * 1024;
const MAX_SAFE_CHUNK_RAW_BYTES = 1024 * 1024;
const MAX_QUOTA_FILE_BYTES = 64 * 1024;
const NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW || 0;
const WAL_STORE_NAME = 'tb-oracle-wal-archive-v1';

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
    throw codedError(`Invalid base64 encoding for ${label}`, 'wal_invalid_encoding');
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) {
    throw codedError(`Non-canonical base64 encoding for ${label}`, 'wal_invalid_encoding');
  }
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    throw codedError(`Invalid byte length for ${label}`, 'wal_invalid_encoding');
  }
  return buf;
}

function validateWalName(walName) {
  if (typeof walName !== 'string' || !WAL_NAME_RE.test(walName)) {
    throw codedError('Invalid WAL segment name', 'wal_invalid_name');
  }
  return walName;
}

function validateKeyId(keyId) {
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId) || FORBIDDEN_IDS.has(keyId)) {
    throw codedError('Invalid WAL keyId', 'wal_invalid_key_id');
  }
  return keyId;
}

function validateStore(store) {
  if (
    !store
    || typeof store.get !== 'function'
    || typeof store.setJSON !== 'function'
    || typeof store.list !== 'function'
  ) {
    throw codedError('Valid recovery store is required', 'wal_invalid_store');
  }
}

function walChunkKey(walName, index) {
  return `wal/${walName}/chunks/${String(index).padStart(6, '0')}.json`;
}

function walManifestKey(walName) {
  return `wal/${walName}/manifest.json`;
}

function buildWalAad(walName, index, totalChunks, keyId) {
  return Buffer.from(`tb-wal|v1|${walName}|${index}|${totalChunks}|${keyId}`, 'utf8');
}

function readFileNoFollow(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) {
    throw codedError('Invalid WAL inputPath', 'wal_invalid_path');
  }
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw codedError('WAL inputPath must be a regular file', 'wal_invalid_path');
    }
    if (stat.size > MAX_WAL_RAW_BYTES) {
      throw codedError('WAL segment exceeds maximum allowed size', 'wal_segment_too_large');
    }
    const buf = fs.readFileSync(fd);
    if (buf.length > MAX_WAL_RAW_BYTES) {
      throw codedError('WAL segment exceeds maximum allowed size', 'wal_segment_too_large');
    }
    return buf;
  } finally {
    fs.closeSync(fd);
  }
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

function atomicWritePrivateFile(outputPath, data) {
  if (typeof outputPath !== 'string' || !outputPath || outputPath.includes('\0')) {
    throw codedError('Invalid WAL outputPath', 'wal_invalid_path');
  }
  const dir = path.dirname(outputPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${outputPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(
    tmpPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
    0o600
  );
  try {
    fs.writeFileSync(fd, data);
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, outputPath);
  fsyncDirBestEffort(dir);
}

async function listAllKeys(store, prefix) {
  const keys = [];
  let cursor;
  do {
    const opts = cursor !== undefined ? { prefix, cursor } : { prefix };
    const page = await store.list(opts);
    if (!page || !Array.isArray(page.blobs)) {
      throw codedError('Invalid WAL list response', 'wal_list_invalid');
    }
    for (const blob of page.blobs) {
      if (typeof blob?.key === 'string') keys.push(blob.key);
    }
    const nextCursor = page.cursor || null;
    if (nextCursor && nextCursor === cursor) {
      throw codedError('WAL list cursor stalled', 'wal_list_stalled');
    }
    cursor = nextCursor;
  } while (cursor);
  return keys;
}

function resolveWalKey(chunkKeyId, { key, keysById }) {
  if (keysById !== undefined && keysById !== null) {
    if (!isPlainObject(keysById)) {
      throw codedError('keysById must be a plain object', 'wal_invalid_keys');
    }
    if (!Object.hasOwn(keysById, chunkKeyId)) {
      throw codedError(`Missing WAL key for ${chunkKeyId}`, 'wal_key_missing');
    }
    return parseJournalKey(keysById[chunkKeyId]);
  }
  if (key === undefined || key === null) {
    throw codedError('WAL decryption key is required', 'wal_key_missing');
  }
  return parseJournalKey(key);
}

function verifyExistingChunkForReuse(existingChunk, {
  walName,
  index,
  chunkCount,
  keyId,
  keyBuf,
  plainChunk,
  plainSha256,
  keyName
}) {
  if (
    !isPlainObject(existingChunk)
    || existingChunk.v !== 1
    || existingChunk.alg !== 'aes-256-gcm'
    || existingChunk.walName !== walName
    || existingChunk.index !== index
    || existingChunk.totalChunks !== chunkCount
    || existingChunk.keyId !== keyId
    || existingChunk.compressedBytes !== plainChunk.length
  ) {
    throw codedError(`WAL chunk conflict at index ${index}`, 'wal_hash_conflict');
  }
  if (!hashesEqual(existingChunk.plainSha256, plainSha256)) {
    throw codedError(`WAL chunk hash conflict at index ${index}`, 'wal_hash_conflict');
  }
  let storedBytes;
  let plainOut;
  try {
    storedBytes = Buffer.byteLength(JSON.stringify(existingChunk), 'utf8');
    if (storedBytes > MAX_OCI_OBJECT_BYTES) {
      throw new Error('too_large');
    }
    const iv = decodeStrictBase64(existingChunk.iv, 12, 'iv');
    const tag = decodeStrictBase64(existingChunk.tag, 16, 'tag');
    const ciphertext = decodeStrictBase64(existingChunk.ciphertext, undefined, 'ciphertext');
    if (!hashesEqual(sha256Hex(ciphertext), existingChunk.cipherSha256)) {
      throw new Error('cipher_mismatch');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAAD(buildWalAad(walName, index, chunkCount, keyId));
    decipher.setAuthTag(tag);
    plainOut = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw codedError(`WAL existing chunk verification failed at index ${index}`, 'wal_hash_conflict');
  }
  if (plainOut.length !== plainChunk.length || !hashesEqual(sha256Hex(plainOut), plainSha256)) {
    throw codedError(`WAL chunk plaintext mismatch at index ${index}`, 'wal_hash_conflict');
  }
  return {
    index,
    key: keyName,
    keyId,
    compressedBytes: plainChunk.length,
    plainSha256,
    storedBytes,
    cipherSha256: existingChunk.cipherSha256
  };
}

function checkExistingManifest(existing, walName, plaintextSha256, manifestKey, requestsUsed = 1) {
  if (!isPlainObject(existing) || existing.v !== 1 || existing.walName !== walName || !HEX64_RE.test(existing.plaintextSha256 || '')) {
    throw codedError('Existing WAL manifest is invalid', 'wal_manifest_invalid');
  }
  if (hashesEqual(existing.plaintextSha256, plaintextSha256)) {
    return {
      status: 'already_archived',
      walName,
      manifestKey,
      plaintextSha256: existing.plaintextSha256,
      chunkCount: existing.chunkCount,
      requestsUsed,
      storedBytesTotal: 0
    };
  }
  throw codedError('WAL segment already archived with different hash', 'wal_hash_conflict');
}

export async function archiveWalSegment({
  store,
  key,
  keyId = 'w1',
  walName,
  inputPath,
  maxStorageBytes = DEFAULT_MAX_STORAGE_BYTES,
  maxMonthlyRequests = DEFAULT_MAX_MONTHLY_REQUESTS,
  maxObjectRawBytes = DEFAULT_OBJECT_RAW_BYTES,
  usedBytes = 0,
  monthRequests = 0,
  now = () => Date.now()
} = {}) {
  validateStore(store);
  const keyBuf = parseJournalKey(key);
  validateKeyId(keyId);
  validateWalName(walName);
  if (!Number.isSafeInteger(maxObjectRawBytes) || maxObjectRawBytes <= 0 || maxObjectRawBytes > MAX_SAFE_CHUNK_RAW_BYTES) {
    throw codedError('maxObjectRawBytes must be between 1 and 1 MiB', 'wal_invalid_chunk_size');
  }
  if (!Number.isSafeInteger(maxStorageBytes) || maxStorageBytes <= 0) {
    throw codedError('maxStorageBytes must be a positive safe integer', 'wal_invalid_quota');
  }
  if (!Number.isSafeInteger(maxMonthlyRequests) || maxMonthlyRequests <= 0) {
    throw codedError('maxMonthlyRequests must be a positive safe integer', 'wal_invalid_quota');
  }
  if (!Number.isSafeInteger(usedBytes) || usedBytes < 0) {
    throw codedError('usedBytes must be a non-negative safe integer', 'wal_invalid_quota');
  }
  if (!Number.isSafeInteger(monthRequests) || monthRequests < 0) {
    throw codedError('monthRequests must be a non-negative safe integer', 'wal_invalid_quota');
  }

  const raw = readFileNoFollow(inputPath);
  if (raw.length === 0) {
    throw codedError('WAL segment file is empty', 'wal_empty_segment');
  }
  const plaintextSha256 = sha256Hex(raw);
  const manifestKey = walManifestKey(walName);

  let requestsUsed = 1;
  const existing = await store.get(manifestKey);
  if (existing !== null && existing !== undefined) {
    return checkExistingManifest(existing, walName, plaintextSha256, manifestKey, requestsUsed);
  }

  const compressed = zlib.gzipSync(raw);
  const compressedSha256 = sha256Hex(compressed);
  const compressedChunks = [];
  for (let offset = 0; offset < compressed.length; offset += maxObjectRawBytes) {
    compressedChunks.push(compressed.subarray(offset, offset + maxObjectRawBytes));
  }
  const chunkCount = compressedChunks.length;
  const estimatedRequests = 1 + chunkCount + 1;
  if (usedBytes >= maxStorageBytes || monthRequests + estimatedRequests > maxMonthlyRequests) {
    throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
  }
  const createdAt = Math.trunc(now());

  let totalStoredBytes = 0;
  let newStoredBytes = 0;
  const chunksMeta = [];
  for (let i = 0; i < chunkCount; i += 1) {
    const plainChunk = compressedChunks[i];
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    cipher.setAAD(buildWalAad(walName, i, chunkCount, keyId));
    const ciphertext = Buffer.concat([cipher.update(plainChunk), cipher.final()]);
    const tag = cipher.getAuthTag();
    const plainSha256 = sha256Hex(plainChunk);
    const cipherSha256 = sha256Hex(ciphertext);
    const envelope = {
      v: 1,
      alg: 'aes-256-gcm',
      walName,
      index: i,
      totalChunks: chunkCount,
      keyId,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      compressedBytes: plainChunk.length,
      plainSha256,
      cipherSha256,
      ciphertext: ciphertext.toString('base64')
    };
    const storedBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
    if (storedBytes > MAX_OCI_OBJECT_BYTES) {
      throw codedError('Encrypted WAL chunk exceeds OCI 2 MiB limit', 'wal_chunk_too_large');
    }
    if (usedBytes + newStoredBytes + storedBytes > maxStorageBytes) {
      throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
    }
    const keyName = walChunkKey(walName, i);
    requestsUsed += 1;
    const writeRes = await store.setJSON(keyName, envelope, { onlyIfNew: true });
    if (!writeRes?.modified) {
      requestsUsed += 1;
      const racedManifest = await store.get(manifestKey);
      if (racedManifest) {
        return checkExistingManifest(racedManifest, walName, plaintextSha256, manifestKey, requestsUsed);
      }
      requestsUsed += 1;
      const existingChunk = await store.get(keyName);
      const reusedMeta = verifyExistingChunkForReuse(existingChunk, {
        walName,
        index: i,
        chunkCount,
        keyId,
        keyBuf,
        plainChunk,
        plainSha256,
        keyName
      });
      totalStoredBytes += reusedMeta.storedBytes;
      chunksMeta.push(reusedMeta);
      continue;
    }
    totalStoredBytes += storedBytes;
    newStoredBytes += storedBytes;
    chunksMeta.push({
      index: i,
      key: keyName,
      keyId,
      compressedBytes: plainChunk.length,
      plainSha256,
      storedBytes,
      cipherSha256
    });
  }

  const manifest = {
    v: 1,
    walName,
    keyId,
    createdAt,
    compression: 'gzip',
    rawBytes: raw.length,
    plaintextSha256,
    compressedBytes: compressed.length,
    compressedSha256,
    chunkCount,
    maxObjectRawBytes,
    totalStoredBytes,
    chunks: chunksMeta
  };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');
  if (manifestBytes > MAX_OCI_OBJECT_BYTES) {
    throw codedError('WAL manifest exceeds OCI 2 MiB limit', 'wal_manifest_too_large');
  }
  if (usedBytes + newStoredBytes + manifestBytes > maxStorageBytes) {
    throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
  }

  requestsUsed += 1;
  const manifestWrite = await store.setJSON(manifestKey, manifest, { onlyIfNew: true });
  if (!manifestWrite?.modified) {
    requestsUsed += 1;
    const racedManifest = await store.get(manifestKey);
    if (racedManifest) {
      return checkExistingManifest(racedManifest, walName, plaintextSha256, manifestKey, requestsUsed);
    }
    throw codedError('WAL manifest conflict', 'wal_manifest_conflict');
  }

  return {
    status: 'archived',
    walName,
    manifestKey,
    keyId,
    rawBytes: raw.length,
    plaintextSha256,
    compressedBytes: compressed.length,
    compressedSha256,
    chunkCount,
    totalStoredBytes,
    newStoredBytes,
    manifestBytes,
    storedBytesTotal: newStoredBytes + manifestBytes,
    requestsUsed
  };
}

function validateWalManifest(manifest, walName) {
  if (!isPlainObject(manifest) || manifest.v !== 1 || manifest.walName !== walName) {
    throw codedError('Unsupported WAL manifest', 'wal_manifest_invalid');
  }
  if (manifest.compression !== 'gzip') {
    throw codedError('Unsupported WAL compression format', 'wal_manifest_invalid');
  }
  validateKeyId(manifest.keyId);
  if (!Number.isSafeInteger(manifest.chunkCount) || manifest.chunkCount < 1) {
    throw codedError('Invalid WAL chunkCount', 'wal_manifest_invalid');
  }
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length !== manifest.chunkCount) {
    throw codedError('Invalid WAL chunks metadata', 'wal_manifest_invalid');
  }
  if (!HEX64_RE.test(manifest.plaintextSha256 || '') || !HEX64_RE.test(manifest.compressedSha256 || '')) {
    throw codedError('Invalid WAL manifest digests', 'wal_manifest_invalid');
  }
  if (
    !Number.isSafeInteger(manifest.rawBytes)
    || manifest.rawBytes <= 0
    || manifest.rawBytes > MAX_WAL_RAW_BYTES
    || !Number.isSafeInteger(manifest.compressedBytes)
    || manifest.compressedBytes <= 0
  ) {
    throw codedError('Invalid WAL manifest byte lengths', 'wal_manifest_invalid');
  }
}

export async function restoreWalSegment({
  store,
  key,
  keysById,
  walName,
  outputPath
} = {}) {
  validateStore(store);
  validateWalName(walName);
  if (typeof outputPath !== 'string' || !outputPath || outputPath.includes('\0')) {
    throw codedError('Invalid WAL outputPath', 'wal_invalid_path');
  }

  const manifest = await store.get(walManifestKey(walName));
  if (!manifest) {
    throw codedError('WAL manifest not found', 'wal_manifest_missing');
  }
  validateWalManifest(manifest, walName);

  const listedKeys = new Set(await listAllKeys(store, `wal/${walName}/chunks/`));
  const expectedKeys = new Set();
  for (let i = 0; i < manifest.chunkCount; i += 1) {
    const meta = manifest.chunks[i];
    const expectedKey = walChunkKey(walName, i);
    if (!isPlainObject(meta) || meta.index !== i || meta.key !== expectedKey) {
      throw codedError(`WAL manifest chunk entry invalid at index ${i}`, 'wal_manifest_invalid');
    }
    if (!HEX64_RE.test(meta.plainSha256 || '') || !HEX64_RE.test(meta.cipherSha256 || '')) {
      throw codedError(`WAL manifest digest invalid at index ${i}`, 'wal_manifest_invalid');
    }
    if (!Number.isSafeInteger(meta.compressedBytes) || meta.compressedBytes <= 0) {
      throw codedError(`WAL manifest compressedBytes invalid at index ${i}`, 'wal_manifest_invalid');
    }
    expectedKeys.add(expectedKey);
  }
  for (const expectedKey of expectedKeys) {
    if (!listedKeys.has(expectedKey)) {
      throw codedError(`Missing WAL chunk: ${expectedKey}`, 'wal_chunks_missing');
    }
  }
  if (listedKeys.size !== expectedKeys.size) {
    throw codedError('Unexpected extra WAL chunks detected', 'wal_chunks_unexpected');
  }

  const compressedParts = [];
  for (let i = 0; i < manifest.chunkCount; i += 1) {
    const meta = manifest.chunks[i];
    const chunkKeyId = validateKeyId(meta.keyId ?? manifest.keyId);
    const chunkObj = await store.get(meta.key);
    if (!isPlainObject(chunkObj)) {
      throw codedError(`WAL chunk missing at index ${i}`, 'wal_chunks_missing');
    }
    if (
      chunkObj.v !== 1
      || chunkObj.alg !== 'aes-256-gcm'
      || chunkObj.walName !== walName
      || chunkObj.index !== i
      || chunkObj.totalChunks !== manifest.chunkCount
      || chunkObj.keyId !== chunkKeyId
    ) {
      throw codedError(`WAL chunk envelope mismatch at index ${i}`, 'wal_chunk_tampered');
    }
    if (!hashesEqual(chunkObj.cipherSha256, meta.cipherSha256) || !hashesEqual(chunkObj.plainSha256, meta.plainSha256)) {
      throw codedError(`WAL chunk metadata digest mismatch at index ${i}`, 'wal_chunk_tampered');
    }
    const keyBuf = resolveWalKey(chunkKeyId, { key, keysById });
    const iv = decodeStrictBase64(chunkObj.iv, 12, 'iv');
    const tag = decodeStrictBase64(chunkObj.tag, 16, 'tag');
    const ciphertext = decodeStrictBase64(chunkObj.ciphertext, undefined, 'ciphertext');
    if (!hashesEqual(sha256Hex(ciphertext), meta.cipherSha256)) {
      throw codedError(`WAL chunk ciphertext digest mismatch at index ${i}`, 'wal_chunk_tampered');
    }

    let plainChunk;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
      decipher.setAAD(buildWalAad(walName, i, manifest.chunkCount, chunkKeyId));
      decipher.setAuthTag(tag);
      plainChunk = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw codedError(`WAL chunk decryption failed at index ${i}`, 'wal_decrypt_failed');
    }
    if (plainChunk.length !== meta.compressedBytes || !hashesEqual(sha256Hex(plainChunk), meta.plainSha256)) {
      throw codedError(`WAL chunk compressed payload mismatch at index ${i}`, 'wal_chunk_tampered');
    }
    compressedParts.push(plainChunk);
  }

  const compressed = Buffer.concat(compressedParts);
  if (compressed.length !== manifest.compressedBytes || !hashesEqual(sha256Hex(compressed), manifest.compressedSha256)) {
    throw codedError('WAL compressed archive integrity mismatch', 'wal_integrity_failed');
  }

  let raw;
  try {
    raw = zlib.gunzipSync(compressed, { maxOutputLength: manifest.rawBytes });
  } catch {
    throw codedError('WAL decompression failed', 'wal_decompress_failed');
  }
  if (raw.length !== manifest.rawBytes || !hashesEqual(sha256Hex(raw), manifest.plaintextSha256)) {
    throw codedError('WAL plaintext integrity mismatch', 'wal_integrity_failed');
  }

  atomicWritePrivateFile(outputPath, raw);
  return {
    status: 'restored',
    walName,
    outputPath,
    rawBytes: raw.length,
    plaintextSha256: manifest.plaintextSha256,
    chunkCount: manifest.chunkCount
  };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--mode' || flag === '--wal' || flag === '--file') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw codedError(`Missing value for ${flag}`, 'wal_invalid_args');
      }
      args[flag.slice(2)] = value;
      i += 1;
    } else {
      throw codedError('Unknown CLI argument', 'wal_invalid_args');
    }
  }
  if (!['archive', 'restore'].includes(args.mode) || !args.wal || !args.file) {
    throw codedError('Usage: --mode archive|restore --wal <name> --file <path>', 'wal_invalid_args');
  }
  return args;
}

function parseKeysById(env) {
  if (!env?.TB_WAL_KEYS_JSON) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(env.TB_WAL_KEYS_JSON);
  } catch {
    throw codedError('Invalid TB_WAL_KEYS_JSON', 'wal_invalid_keys');
  }
  if (!isPlainObject(parsed)) {
    throw codedError('TB_WAL_KEYS_JSON must be an object', 'wal_invalid_keys');
  }
  return parsed;
}

function parsePositiveIntEnv(raw, fallback, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw codedError(`Invalid integer for ${label}`, 'wal_invalid_quota');
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw codedError(`Invalid range for ${label}`, 'wal_invalid_quota');
  }
  return num;
}

function monthKeyFromMs(ts) {
  if (!Number.isFinite(ts) || ts < 0) {
    throw codedError('Invalid timestamp', 'wal_invalid_timestamp');
  }
  return new Date(Math.trunc(ts)).toISOString().slice(0, 7);
}

function readWalQuotaState(filePath, monthKey) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) {
    throw codedError('Invalid TB_WAL_QUOTA_STATE_FILE', 'wal_invalid_path');
  }
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { usedBytes: 0, monthKey, monthRequests: 0 };
    }
    throw codedError('Unable to read WAL quota state file', 'wal_quota_state_invalid');
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_QUOTA_FILE_BYTES) {
      throw codedError('Invalid WAL quota state file', 'wal_quota_state_invalid');
    }
    const parsed = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (
      !isPlainObject(parsed)
      || !Number.isSafeInteger(parsed.usedBytes)
      || parsed.usedBytes < 0
      || typeof parsed.monthKey !== 'string'
      || !MONTH_KEY_RE.test(parsed.monthKey)
      || !Number.isSafeInteger(parsed.monthRequests)
      || parsed.monthRequests < 0
    ) {
      throw codedError('Invalid WAL quota state schema', 'wal_quota_state_invalid');
    }
    return {
      usedBytes: parsed.usedBytes,
      monthKey,
      monthRequests: parsed.monthKey === monthKey ? parsed.monthRequests : 0
    };
  } catch (err) {
    if (err?.code === 'wal_quota_state_invalid') throw err;
    throw codedError('Corrupted WAL quota state file', 'wal_quota_state_invalid');
  } finally {
    fs.closeSync(fd);
  }
}

export async function runWalCli(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const {
    createOciRecoveryStoreFn = createOciRecoveryStore,
    now = () => Date.now()
  } = deps;
  const args = parseCliArgs(argv);
  const recoveryUrl = String(env?.TB_OCI_RECOVERY_URL || '').trim();
  if (!recoveryUrl) throw codedError('TB_OCI_RECOVERY_URL is required', 'wal_missing_oci_url');
  const keyB64 = String(env?.TB_WAL_KEY_B64 || env?.TB_BACKUP_KEY_B64 || '').trim();
  const walKeyId = String(env?.TB_WAL_KEY_ID || '').trim();
  const backupKeyId = String(env?.TB_BACKUP_KEY_ID || '').trim();
  const keyId = validateKeyId(
    walKeyId || (String(env?.TB_WAL_KEY_B64 || '').trim() ? 'w1' : (backupKeyId || 'b1'))
  );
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
  const store = createOciRecoveryStoreFn({
    url: recoveryUrl,
    name: WAL_STORE_NAME,
    timeoutMs: DEFAULT_OCI_TIMEOUT_MS
  });

  if (args.mode === 'archive') {
    const key = parseJournalKey(keyB64);
    const quotaFile = String(env?.TB_WAL_QUOTA_STATE_FILE || '').trim();
    const monthKey = monthKeyFromMs(now());
    const quotaState = quotaFile
      ? readWalQuotaState(quotaFile, monthKey)
      : { usedBytes: 0, monthKey, monthRequests: 0 };
    if (quotaState.usedBytes >= maxStorageBytes || quotaState.monthRequests >= maxMonthlyRequests) {
      throw codedError('OCI recovery free-tier quota exceeded', 'oci_quota_exceeded');
    }
    const res = await archiveWalSegment({
      store,
      key,
      keyId,
      walName: args.wal,
      inputPath: args.file,
      maxStorageBytes,
      maxMonthlyRequests,
      usedBytes: quotaState.usedBytes,
      monthRequests: quotaState.monthRequests,
      now
    });
    if (quotaFile) {
      atomicWritePrivateFile(
        quotaFile,
        `${JSON.stringify({
          usedBytes: quotaState.usedBytes + (res.storedBytesTotal ?? 0),
          monthKey,
          monthRequests: quotaState.monthRequests + (res.requestsUsed ?? 0)
        })}\n`
      );
    }
    return res;
  }

  const keysById = parseKeysById(env);
  const key = keyB64 ? parseJournalKey(keyB64) : undefined;
  return restoreWalSegment({
    store,
    key,
    keysById,
    walName: args.wal,
    outputPath: args.file
  });
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const res = await runWalCli(process.argv.slice(2), process.env);
  if (args.mode === 'archive') {
    process.stdout.write(`${JSON.stringify({ event: 'wal_archive_complete', status: res.status, walName: res.walName, chunkCount: res.chunkCount })}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify({ event: 'wal_restore_complete', status: res.status, walName: res.walName, rawBytes: res.rawBytes })}\n`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCli().catch((err) => {
    const code = String(err?.code || 'wal_failed').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'wal_failed';
    process.stderr.write(`${JSON.stringify({ event: 'wal_cli_failed', code })}\n`);
    process.exit(1);
  });
}
