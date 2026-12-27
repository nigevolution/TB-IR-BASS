import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CHUNK_SIZE_BYTES,
  DEFAULT_MAX_MONTHLY_REQUESTS,
  DEFAULT_MAX_STORAGE_BYTES,
  restoreBackup,
  runBackupCli,
  runIncrementalBackup
} from '../tools/oci-automatic-backup.mjs';

const MAX_OCI_OBJECT_BYTES = 2 * 1024 * 1024;

function createMockStore({ pageSize = null } = {}) {
  const m = new Map();
  let seq = 0;
  return {
    m,
    async getWithMetadata(k) {
      return m.has(k) ? structuredClone(m.get(k)) : null;
    },
    async get(k) {
      return (await this.getWithMetadata(k))?.data ?? null;
    },
    async setJSON(k, data, opts = {}) {
      const prev = m.get(k);
      if (opts.onlyIfNew && prev) return { modified: false };
      if (opts.onlyIfMatch && opts.onlyIfMatch !== prev?.etag) return { modified: false };
      const etag = `e${++seq}`;
      m.set(k, { data: structuredClone(data), etag });
      return { modified: true, etag };
    },
    async list({ prefix = '', cursor } = {}) {
      const keys = [...m.keys()].filter((k) => k.startsWith(prefix)).sort();
      if (!pageSize) {
        return { blobs: keys.map((key) => ({ key })), cursor: null };
      }
      const start = cursor ? keys.indexOf(cursor) : 0;
      const slice = keys.slice(start, start + pageSize);
      const next = start + pageSize < keys.length ? keys[start + pageSize] : null;
      return { blobs: slice.map((key) => ({ key })), cursor: next };
    }
  };
}

function bytesReader(buf, partSize = 100_000) {
  return async function* () {
    for (let i = 0; i < buf.length; i += partSize) {
      yield buf.subarray(i, i + partSize);
    }
  };
}

test('default limits stay safely below OCI Free Tier and 2 MiB per object', () => {
  assert.equal(DEFAULT_CHUNK_SIZE_BYTES, 512 * 1024);
  assert.ok(DEFAULT_MAX_STORAGE_BYTES < 20 * 1024 * 1024 * 1024);
  assert.ok(DEFAULT_MAX_MONTHLY_REQUESTS < 50_000);
});

test('multi-chunk encrypted backup respects 2 MiB limit, hides plaintext, paginates restore, supports latest & keysById', async () => {
  const s = createMockStore({ pageSize: 2 });
  const key1 = crypto.randomBytes(32);
  const key2 = crypto.randomBytes(32);
  const secretMarker = Buffer.from('ULTRA_SECRET_BUYER_EMAIL_DO_NOT_LEAK@example.com');
  const dump = Buffer.concat([secretMarker, crypto.randomBytes(1_350_000)]);

  const res = await runIncrementalBackup({
    store: s,
    key: key1,
    keyId: 'b1',
    getJournalHead: async () => ({ seq: 10, hash: 'a'.repeat(64) }),
    dumpReader: bytesReader(dump, 200_000),
    now: () => Date.UTC(2026, 11, 27, 12, 0, 0)
  });
  assert.equal(res.status, 'stored');
  assert.equal(res.chunkCount, 3);
  for (const [k, v] of s.m.entries()) {
    const rawJson = JSON.stringify(v.data);
    assert.ok(Buffer.byteLength(rawJson, 'utf8') < MAX_OCI_OBJECT_BYTES, `${k} exceeds 2 MiB`);
    assert.equal(rawJson.includes('ULTRA_SECRET_BUYER_EMAIL_DO_NOT_LEAK'), false);
  }

  const restoredLatest = await restoreBackup({ store: s, keysById: { b1: key1 } });
  assert.deepEqual(restoredLatest, dump);

  // Rotate key on subsequent backup; old backup remains restorable with keysById
  const dump2 = Buffer.concat([Buffer.from('SECOND-DUMP'), crypto.randomBytes(600_000)]);
  const res2 = await runIncrementalBackup({
    store: s,
    key: key2,
    keyId: 'b2',
    getJournalHead: async () => ({ seq: 11, hash: 'b'.repeat(64) }),
    dumpReader: bytesReader(dump2, 250_000),
    now: () => Date.UTC(2026, 11, 27, 13, 0, 0)
  });
  assert.equal(res2.status, 'stored');
  assert.deepEqual(await restoreBackup({ store: s, keysById: { b1: key1 }, manifestId: res.manifestId }), dump);
  assert.deepEqual(await restoreBackup({ store: s, keysById: { b2: key2 } }), dump2);
  await assert.rejects(() => restoreBackup({ store: s, keysById: { b1: key1 } }), { code: 'backup_key_missing' });
});

test('restore rejects missing chunk, extra chunk, tampered ciphertext/AAD/metadata, empty dump, and stalled cursor', async () => {
  const s = createMockStore();
  const key = crypto.randomBytes(32);
  const dump = Buffer.concat([Buffer.from('HEADER'), crypto.randomBytes(120_000)]);
  const res = await runIncrementalBackup({
    store: s,
    key,
    keyId: 'b1',
    maxChunkBytes: 50_000,
    getJournalHead: async () => ({ seq: 1, hash: 'c'.repeat(64) }),
    dumpReader: bytesReader(dump),
    now: () => 5000
  });
  assert.equal(res.chunkCount, 3);

  // Missing chunk
  const missingStore = createMockStore();
  missingStore.m.clear();
  for (const [k, v] of s.m.entries()) missingStore.m.set(k, structuredClone(v));
  missingStore.m.delete(`backups/${res.manifestId}/chunks/000001.json`);
  await assert.rejects(() => restoreBackup({ store: missingStore, key, manifestId: res.manifestId }), { code: 'backup_chunks_missing' });

  // Extra/partial chunk
  const extraStore = createMockStore();
  for (const [k, v] of s.m.entries()) extraStore.m.set(k, structuredClone(v));
  extraStore.m.set(`backups/${res.manifestId}/chunks/000003.json`, { data: { junk: true }, etag: 'ex' });
  await assert.rejects(() => restoreBackup({ store: extraStore, key, manifestId: res.manifestId }), { code: 'backup_chunks_unexpected' });

  // Tampered chunk ciphertext
  const tamperStore = createMockStore();
  for (const [k, v] of s.m.entries()) tamperStore.m.set(k, structuredClone(v));
  const c0 = tamperStore.m.get(`backups/${res.manifestId}/chunks/000000.json`);
  const ct = Buffer.from(c0.data.ciphertext, 'base64');
  ct[0] ^= 0xff;
  c0.data.ciphertext = ct.toString('base64');
  await assert.rejects(() => restoreBackup({ store: tamperStore, key, manifestId: res.manifestId }), { code: 'backup_chunk_tampered' });

  // Swapped chunk 0 and chunk 1 (AAD + index check)
  const swapStore = createMockStore();
  for (const [k, v] of s.m.entries()) swapStore.m.set(k, structuredClone(v));
  const orig0 = swapStore.m.get(`backups/${res.manifestId}/chunks/000000.json`);
  const orig1 = swapStore.m.get(`backups/${res.manifestId}/chunks/000001.json`);
  swapStore.m.set(`backups/${res.manifestId}/chunks/000000.json`, structuredClone(orig1));
  swapStore.m.set(`backups/${res.manifestId}/chunks/000001.json`, structuredClone(orig0));
  await assert.rejects(() => restoreBackup({ store: swapStore, key, manifestId: res.manifestId }), { code: 'backup_chunk_tampered' });

  // Wrong key fails GCM decrypt
  await assert.rejects(() => restoreBackup({ store: s, key: crypto.randomBytes(32), manifestId: res.manifestId }), { code: 'backup_decrypt_failed' });

  // Empty dump rejected
  await assert.rejects(() => runIncrementalBackup({
    store: createMockStore(),
    key,
    getJournalHead: async () => ({ seq: 1, hash: 'd'.repeat(64) }),
    dumpReader: async function* () { yield Buffer.alloc(0); }
  }), { code: 'backup_empty_dump' });

  // Stalled list cursor rejected
  const stalledStore = createMockStore();
  for (const [k, v] of s.m.entries()) stalledStore.m.set(k, structuredClone(v));
  stalledStore.list = async () => ({ blobs: [], cursor: 'same-cursor' });
  await assert.rejects(() => restoreBackup({ store: stalledStore, key, manifestId: res.manifestId }), { code: 'backup_list_stalled' });

  // Path traversal in manifestId / backupId rejected
  await assert.rejects(() => restoreBackup({ store: s, key, manifestId: '../evil' }), { code: 'backup_invalid_id' });
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    backupId: 'a/../b',
    getJournalHead: async () => ({ seq: 2, hash: 'e'.repeat(64) }),
    dumpReader: bytesReader(Buffer.from('ok'))
  }), { code: 'backup_invalid_id' });
});

test('enforces journal monotonicity, quotas, monthly request reset, chunk conflict, and latest CAS conflict', async () => {
  const s = createMockStore();
  const key = crypto.randomBytes(32);
  let dumpCalls = 0;

  const first = await runIncrementalBackup({
    store: s,
    key,
    backupId: 'fixed-id-1',
    getJournalHead: async () => ({ seq: 5, hash: '1'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('payload-1'); },
    now: () => Date.UTC(2026, 11, 31, 23, 0, 0)
  });
  assert.equal(first.status, 'stored');
  assert.equal(first.quota.monthKey, '2026-12');
  assert.equal(first.quota.monthRequests, 5); // GET latest + GET head.json + PUT chunk + PUT manifest + PUT latest

  // Regression rejected without running dump
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    getJournalHead: async () => ({ seq: 4, hash: '0'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('bad'); },
    now: () => Date.UTC(2026, 11, 31, 23, 5, 0)
  }), { code: 'journal_head_regressed' });
  assert.equal(dumpCalls, 1);

  // Same seq, different hash rejected
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    getJournalHead: async () => ({ seq: 5, hash: '9'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('bad'); },
    now: () => Date.UTC(2026, 11, 31, 23, 5, 0)
  }), { code: 'journal_head_conflict' });
  assert.equal(dumpCalls, 1);

  // Monthly request quota exceeded in same month
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    maxMonthlyRequests: 5,
    getJournalHead: async () => ({ seq: 6, hash: '2'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('payload-2'); },
    now: () => Date.UTC(2026, 11, 31, 23, 10, 0)
  }), { code: 'oci_quota_exceeded' });
  assert.equal(dumpCalls, 1);

  // Next month resets monthRequests while retaining usedBytes
  const nextMonth = await runIncrementalBackup({
    store: s,
    key,
    maxMonthlyRequests: 5,
    getJournalHead: async () => ({ seq: 6, hash: '2'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('payload-2'); },
    now: () => Date.UTC(2027, 0, 1, 0, 5, 0)
  });
  assert.equal(nextMonth.status, 'stored');
  assert.equal(nextMonth.quota.monthKey, '2027-01');
  assert.equal(nextMonth.quota.monthRequests, 5);
  assert.ok(nextMonth.quota.usedBytes > first.quota.usedBytes);

  // Storage quota exceeded before dump
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    maxStorageBytes: nextMonth.quota.usedBytes,
    getJournalHead: async () => ({ seq: 7, hash: '3'.repeat(64) }),
    dumpReader: async function* () { dumpCalls++; yield Buffer.from('payload-3'); },
    now: () => Date.UTC(2027, 0, 1, 0, 10, 0)
  }), { code: 'oci_quota_exceeded' });
  assert.equal(dumpCalls, 2);

  // Existing chunk conflict fails closed
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    backupId: 'fixed-id-1',
    getJournalHead: async () => ({ seq: 7, hash: '3'.repeat(64) }),
    dumpReader: async function* () { yield Buffer.from('conflict'); },
    now: () => Date.UTC(2027, 0, 1, 0, 15, 0)
  }), { code: 'backup_chunk_conflict' });

  // Concurrent latest.json CAS conflict fails closed
  const origSetJson = s.setJSON.bind(s);
  s.setJSON = async (k, v, o) => {
    if (k === 'latest.json') return { modified: false };
    return origSetJson(k, v, o);
  };
  await assert.rejects(() => runIncrementalBackup({
    store: s,
    key,
    getJournalHead: async () => ({ seq: 8, hash: '4'.repeat(64) }),
    dumpReader: async function* () { yield Buffer.from('cas-race'); },
    now: () => Date.UTC(2027, 0, 1, 0, 20, 0)
  }), { code: 'backup_latest_cas_conflict' });
  assert.equal((await s.get('latest.json')).journalHead.seq, 6);
});

test('runBackupCli skips pg_dump when unchanged, keeps password out of argv/errors, and enforces distinct key', async () => {
  const backupStore = createMockStore();
  const journalStore = createMockStore();
  const key = crypto.randomBytes(32);
  const secretPw = 'SUPER_SECRET_PG_PASS_999';
  const env = {
    TB_OCI_RECOVERY_URL: 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/FAKE/n/ns/b/tb-bass-ir-recovery-private/o/',
    TB_BACKUP_KEY_B64: key.toString('base64'),
    TB_BACKUP_KEY_ID: 'b1',
    TB_ORACLE_PG_URL: `postgresql://tbuser:${secretPw}@127.0.0.1:5432/tbbass`
  };

  await journalStore.setJSON('tb-journal-v1/head.json', { seq: 1, hash: 'a'.repeat(64) }, { onlyIfNew: true });

  const spawnCalls = [];
  const spawnOk = (cmd, args, opts) => {
    spawnCalls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = Readable.from([Buffer.from('PGDMP-SYNTHETIC-CONTENT')]);
    child.stderr = Readable.from([]);
    queueMicrotask(() => child.emit('close', 0));
    return child;
  };
  const storeOpts = [];
  const createOciRecoveryStoreFn = (opts) => {
    storeOpts.push(opts);
    return opts.name.includes('journal') ? journalStore : backupStore;
  };

  const first = await runBackupCli(env, { createOciRecoveryStoreFn, spawnFn: spawnOk, now: () => 10_000 });
  assert.equal(first.status, 'stored');
  assert.deepEqual(first.journalHead, { seq: 1, hash: 'a'.repeat(64) });
  assert.ok(storeOpts.every((o) => o.timeoutMs === 15_000));
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].cmd, 'pg_dump');
  assert.equal(spawnCalls[0].args.includes(secretPw), false);
  assert.equal(JSON.stringify(spawnCalls[0].args).includes('postgresql://'), false);
  assert.equal(spawnCalls[0].opts.env.PGPASSWORD, secretPw);

  // Unchanged journal -> zero pg_dump call
  const second = await runBackupCli(env, { createOciRecoveryStoreFn, spawnFn: spawnOk, now: () => 20_000 });
  assert.equal(second.status, 'unchanged');
  assert.equal(spawnCalls.length, 1);

  // Distinct TB_BACKUP_KEY_ID without TB_BACKUP_KEY_B64 fails closed
  await assert.rejects(() => runBackupCli({
    ...env,
    TB_BACKUP_KEY_B64: '',
    TB_JOURNAL_KEY_B64: key.toString('base64'),
    TB_JOURNAL_KEY_ID: 'k1',
    TB_BACKUP_KEY_ID: 'b2'
  }, { createOciRecoveryStoreFn, spawnFn: spawnOk }), { code: 'backup_key_missing' });

  // Failing pg_dump does not leak password and does not advance latest.json
  await journalStore.setJSON('tb-journal-v1/head.json', { seq: 2, hash: 'b'.repeat(64) }, { onlyIfMatch: (await journalStore.getWithMetadata('tb-journal-v1/head.json')).etag });
  const spawnFail = () => {
    const child = new EventEmitter();
    child.stdout = Readable.from([]);
    child.stderr = Readable.from([Buffer.from(`fatal error for ${secretPw}`)]);
    queueMicrotask(() => child.emit('close', 2));
    return child;
  };
  await assert.rejects(
    () => runBackupCli(env, { createOciRecoveryStoreFn, spawnFn: spawnFail, now: () => 30_000 }),
    (err) => {
      assert.equal(err.code, 'backup_pg_dump_failed');
      assert.equal(err.message.includes(secretPw), false);
      return true;
    }
  );
  assert.equal((await backupStore.get('latest.json')).journalHead.seq, 1);
});

test('backup CLI entrypoint fails closed with sanitized JSON when env is missing', () => {
  const cliPath = path.resolve('tools/oci-automatic-backup.mjs');
  let caught;
  try {
    execFileSync(process.execPath, [cliPath], { env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.status, 1);
  const parsed = JSON.parse(caught.stderr.trim());
  assert.equal(parsed.event, 'oci_backup_failed');
  assert.equal(parsed.code, 'backup_missing_oci_url');
});

test('runIncrementalBackup streams chunks immediately before dump finishes and omits totalChunks from chunk AAD', async () => {
  const s = createMockStore();
  const key = crypto.randomBytes(32);
  let sawChunkBeforePart2 = false;
  const part1 = crypto.randomBytes(10_000);
  const part2 = crypto.randomBytes(5_000);

  const res = await runIncrementalBackup({
    store: s,
    key,
    maxChunkBytes: 8_000,
    getJournalHead: async () => ({ seq: 1, hash: '1'.repeat(64) }),
    dumpReader: async function* () {
      yield part1;
      sawChunkBeforePart2 = [...s.m.keys()].some((k) => k.endsWith('/chunks/000000.json'));
      yield part2;
    },
    now: () => 1_000
  });

  assert.equal(sawChunkBeforePart2, true);
  assert.equal(res.chunkCount, 2);
  const chunk0 = await s.get(`backups/${res.manifestId}/chunks/000000.json`);
  assert.equal(Object.hasOwn(chunk0, 'totalChunks'), false);
  const restored = await restoreBackup({ store: s, key, manifestId: res.manifestId });
  assert.deepEqual(restored, Buffer.concat([part1, part2]));
});

test('runIncrementalBackup and restoreBackup support allowEmpty consistently', async () => {
  const s = createMockStore();
  const key = crypto.randomBytes(32);
  const res = await runIncrementalBackup({
    store: s,
    key,
    allowEmpty: true,
    getJournalHead: async () => ({ seq: 1, hash: '2'.repeat(64) }),
    dumpReader: async function* () { yield Buffer.alloc(0); },
    now: () => 2_000
  });
  assert.equal(res.chunkCount, 0);
  assert.equal(res.totalPlainBytes, 0);
  assert.equal(res.quota.monthRequests, 4); // GET latest + GET head.json + PUT manifest + PUT latest

  const restored = await restoreBackup({ store: s, key, manifestId: res.manifestId, allowEmpty: true });
  assert.deepEqual(restored, Buffer.alloc(0));
  await assert.rejects(
    () => restoreBackup({ store: s, key, manifestId: res.manifestId, allowEmpty: false }),
    { code: 'backup_empty_dump' }
  );

  // Unexpected chunk on empty backup still rejected
  s.m.set(`backups/${res.manifestId}/chunks/000000.json`, { data: { junk: true }, etag: 'j' });
  await assert.rejects(
    () => restoreBackup({ store: s, key, manifestId: res.manifestId, allowEmpty: true }),
    { code: 'backup_chunks_unexpected' }
  );
});

test('runBackupCli enforces quota env overrides, missing previous quota warning, loopback-only PG URL, and lockfile with stale PID cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-backup-lock-'));
  try {
    const lockPath = path.join(dir, 'backup.lock');
    const backupStore = createMockStore();
    const journalStore = createMockStore();
    const key = crypto.randomBytes(32);
    const warnings = [];
    const baseEnv = {
      TB_OCI_RECOVERY_URL: 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/FAKE/n/ns/b/tb-bass-ir-recovery-private/o/',
      TB_BACKUP_KEY_B64: key.toString('base64'),
      TB_BACKUP_KEY_ID: 'b1',
      TB_ORACLE_PG_URL: 'postgresql://tbuser:pw@127.0.0.1:5432/tbbass',
      TB_BACKUP_LOCK_PATH: lockPath
    };
    await journalStore.setJSON('tb-journal-v1/head.json', { seq: 1, hash: 'a'.repeat(64) }, { onlyIfNew: true });
    // Existing latest.json without quota triggers sanitized warning and missing_previous_quota state
    await backupStore.setJSON('latest.json', {
      v: 1,
      manifestId: 'old-m',
      manifestKey: 'backups/old-m/manifest.json',
      keyId: 'b1',
      journalHead: { seq: 0, hash: '0'.repeat(64) }
    }, { onlyIfNew: true });

    const createOciRecoveryStoreFn = ({ name }) => (name.includes('journal') ? journalStore : backupStore);
    const spawnOk = () => {
      const child = new EventEmitter();
      child.stdout = Readable.from([Buffer.from('PGDMP-LOCK-OK')]);
      child.stderr = Readable.from([]);
      queueMicrotask(() => child.emit('close', 0));
      return child;
    };

    // Live PID lock blocks execution
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    await assert.rejects(
      () => runBackupCli(baseEnv, { createOciRecoveryStoreFn, spawnFn: spawnOk }),
      { code: 'backup_locked' }
    );

    // Dead PID lock is safely recovered and removed after completion
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: 1 }));
    const res = await runBackupCli(baseEnv, {
      createOciRecoveryStoreFn,
      spawnFn: spawnOk,
      warnFn: (w) => warnings.push(w),
      now: () => 50_000
    });
    assert.equal(res.status, 'stored');
    assert.equal(res.quotaState, 'missing_previous_quota');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].code, 'backup_quota_missing');
    assert.equal(fs.existsSync(lockPath), false);

    // TB_BACKUP_MAX_MONTHLY_REQUESTS override enforced
    await journalStore.setJSON('tb-journal-v1/head.json', { seq: 2, hash: 'b'.repeat(64) }, {
      onlyIfMatch: (await journalStore.getWithMetadata('tb-journal-v1/head.json')).etag
    });
    await assert.rejects(
      () => runBackupCli({ ...baseEnv, TB_BACKUP_MAX_MONTHLY_REQUESTS: '5' }, { createOciRecoveryStoreFn, spawnFn: spawnOk, now: () => 51_000 }),
      { code: 'oci_quota_exceeded' }
    );
    assert.equal(fs.existsSync(lockPath), false);

    // Non-loopback and query-param PostgreSQL URLs rejected (parseLocalPgConfig)
    for (const badUrl of [
      'postgresql://tbuser:pw@db.example.com:5432/tbbass',
      'postgresql://tbuser:pw@127.0.0.1:5432/tbbass?sslmode=disable'
    ]) {
      await assert.rejects(
        () => runBackupCli({ ...baseEnv, TB_ORACLE_PG_URL: badUrl }, { createOciRecoveryStoreFn, spawnFn: spawnOk }),
        { code: 'backup_invalid_pg_url' }
      );
    }

    // IPv6 loopback URL succeeds and strips brackets in PGHOST
    let seenEnv = null;
    const spawnCapture = (_cmd, _args, opts) => {
      seenEnv = opts.env;
      return spawnOk();
    };
    const ipv6Res = await runBackupCli(
      { ...baseEnv, TB_ORACLE_PG_URL: 'postgresql://tbuser:pw@[::1]:5433/tbbass' },
      { createOciRecoveryStoreFn, spawnFn: spawnCapture, now: () => 52_000 }
    );
    assert.equal(ipv6Res.status, 'stored');
    assert.equal(seenEnv.PGHOST, '::1');
    assert.equal(seenEnv.PGPORT, '5433');
    assert.equal(seenEnv.PGDATABASE, 'tbbass');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
