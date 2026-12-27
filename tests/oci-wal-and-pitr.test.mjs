import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  DEFAULT_OBJECT_RAW_BYTES,
  MAX_WAL_RAW_BYTES,
  archiveWalSegment,
  restoreWalSegment,
  runWalCli
} from '../tools/oci-wal-archive.mjs';
import { appendJournalEntry, createMemoryJournalStore } from '../netlify/functions/lib/encrypted-journal.mjs';
import { buildPitrRecoveryPlan } from '../netlify/functions/lib/pitr-recovery.mjs';

const MAX_OCI_OBJECT_BYTES = 2 * 1024 * 1024;
const WAL_NAME = '000000010000000000000001';
const WAL_BACKUP_NAME = '000000010000000000000001.00000028.backup';
const WAL_PARTIAL_NAME = '000000010000000000000001.partial';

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

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tb-wal-pitr-'));
}

test('WAL archive supports 16 MiB segment across encrypted chunks << 2 MiB and restores atomically with mode 0600', async () => {
  const dir = makeTempDir();
  try {
    const store = createMockStore({ pageSize: 5 });
    const key = crypto.randomBytes(32);
    const inputPath = path.join(dir, WAL_NAME);
    const outputPath = path.join(dir, `${WAL_NAME}.restored`);
    const walBytes = crypto.randomBytes(16 * 1024 * 1024);
    fs.writeFileSync(inputPath, walBytes);

    const archived = await archiveWalSegment({
      store,
      key,
      keyId: 'w1',
      walName: WAL_NAME,
      inputPath,
      now: () => 1000
    });
    assert.equal(archived.status, 'archived');
    assert.equal(archived.rawBytes, 16 * 1024 * 1024);
    assert.ok(archived.chunkCount > 1);
    for (const [k, v] of store.m.entries()) {
      assert.ok(Buffer.byteLength(JSON.stringify(v.data), 'utf8') < MAX_OCI_OBJECT_BYTES, `${k} exceeds 2 MiB`);
    }

    const restored = await restoreWalSegment({
      store,
      key,
      walName: WAL_NAME,
      outputPath
    });
    assert.equal(restored.status, 'restored');
    assert.equal(fs.statSync(outputPath).mode & 0o777, 0o600);
    assert.deepEqual(fs.readFileSync(outputPath), walBytes);
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.equal(leftovers.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL archive is idempotent for identical content, rejects hash conflict, validates names, and blocks symlinks', async () => {
  const dir = makeTempDir();
  try {
    const store = createMockStore();
    const key = crypto.randomBytes(32);
    const fileA = path.join(dir, 'wal-a');
    const fileB = path.join(dir, 'wal-b');
    const symlinkPath = path.join(dir, 'wal-link');
    const contentA = Buffer.from('WAL-SEGMENT-SECRET-PAYLOAD-'.repeat(2000));
    const contentB = Buffer.from('WAL-SEGMENT-DIFFERENT-PAYLOAD-'.repeat(2000));
    fs.writeFileSync(fileA, contentA);
    fs.writeFileSync(fileB, contentB);
    fs.symlinkSync(fileA, symlinkPath);

    const first = await archiveWalSegment({ store, key, walName: WAL_NAME, inputPath: fileA });
    assert.equal(first.status, 'archived');
    assert.equal(JSON.stringify([...store.m]).includes('WAL-SEGMENT-SECRET-PAYLOAD'), false);

    // Identical re-archive -> already_archived (exit 0 equivalent)
    const second = await archiveWalSegment({ store, key, walName: WAL_NAME, inputPath: fileA });
    assert.equal(second.status, 'already_archived');
    assert.equal(second.walName, WAL_NAME);

    // Different content under same WAL name -> wal_hash_conflict, never overwrites
    await assert.rejects(
      () => archiveWalSegment({ store, key, walName: WAL_NAME, inputPath: fileB }),
      { code: 'wal_hash_conflict' }
    );
    const checkOut = path.join(dir, 'verify');
    await restoreWalSegment({ store, key, walName: WAL_NAME, outputPath: checkOut });
    assert.deepEqual(fs.readFileSync(checkOut), contentA);

    // Valid .backup and .partial suffixes allowed
    assert.equal((await archiveWalSegment({ store, key, walName: WAL_BACKUP_NAME, inputPath: fileA })).status, 'archived');
    assert.equal((await archiveWalSegment({ store, key, walName: WAL_PARTIAL_NAME, inputPath: fileA })).status, 'archived');

    // Invalid names / traversal rejected
    for (const badName of ['../000000010000000000000001', `${WAL_NAME}/x`, 'SHORT', `${WAL_NAME}.bak`, '']) {
      await assert.rejects(
        () => archiveWalSegment({ store, key, walName: badName, inputPath: fileA }),
        { code: 'wal_invalid_name' }
      );
    }

    // Symlink blocked (O_NOFOLLOW)
    await assert.rejects(() => archiveWalSegment({ store, key, walName: '000000010000000000000002', inputPath: symlinkPath }));

    // Empty WAL rejected
    const emptyPath = path.join(dir, 'empty');
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    await assert.rejects(
      () => archiveWalSegment({ store, key, walName: '000000010000000000000003', inputPath: emptyPath }),
      { code: 'wal_empty_segment' }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL restore rejects tampered chunk, missing chunk, extra chunk, and wrong key', async () => {
  const dir = makeTempDir();
  try {
    const store = createMockStore();
    const key = crypto.randomBytes(32);
    const inputPath = path.join(dir, 'wal-src');
    const outputPath = path.join(dir, 'wal-out');
    fs.writeFileSync(inputPath, crypto.randomBytes(180_000));
    const archived = await archiveWalSegment({
      store,
      key,
      walName: WAL_NAME,
      inputPath,
      maxObjectRawBytes: 60_000
    });
    assert.ok(archived.chunkCount >= 3);

    const tamper = createMockStore();
    for (const [k, v] of store.m.entries()) tamper.m.set(k, structuredClone(v));
    const c0 = tamper.m.get(`wal/${WAL_NAME}/chunks/000000.json`);
    const ct = Buffer.from(c0.data.ciphertext, 'base64');
    ct[0] ^= 0xaa;
    c0.data.ciphertext = ct.toString('base64');
    await assert.rejects(() => restoreWalSegment({ store: tamper, key, walName: WAL_NAME, outputPath }), { code: 'wal_chunk_tampered' });

    const missing = createMockStore();
    for (const [k, v] of store.m.entries()) missing.m.set(k, structuredClone(v));
    missing.m.delete(`wal/${WAL_NAME}/chunks/000001.json`);
    await assert.rejects(() => restoreWalSegment({ store: missing, key, walName: WAL_NAME, outputPath }), { code: 'wal_chunks_missing' });

    const extra = createMockStore();
    for (const [k, v] of store.m.entries()) extra.m.set(k, structuredClone(v));
    extra.m.set(`wal/${WAL_NAME}/chunks/000099.json`, { data: { junk: true }, etag: 'e' });
    await assert.rejects(() => restoreWalSegment({ store: extra, key, walName: WAL_NAME, outputPath }), { code: 'wal_chunks_unexpected' });

    await assert.rejects(
      () => restoreWalSegment({ store, key: crypto.randomBytes(32), walName: WAL_NAME, outputPath }),
      { code: 'wal_decrypt_failed' }
    );
    assert.equal(fs.existsSync(outputPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL CLI fails closed with sanitized JSON on invalid arguments', () => {
  const cliPath = path.resolve('tools/oci-wal-archive.mjs');
  let caught;
  try {
    execFileSync(process.execPath, [cliPath, '--mode', 'delete'], { env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.status, 1);
  const parsed = JSON.parse(caught.stderr.trim());
  assert.equal(parsed.event, 'wal_cli_failed');
  assert.equal(parsed.code, 'wal_invalid_args');
});

test('PITR recovery plan prevents duplicate sends for all terminal outcomes, supports delta replay & key rotation', async () => {
  const store = createMemoryJournalStore();
  const k1 = crypto.randomBytes(32);
  const k2 = crypto.randomBytes(32);
  const keysById = { k1, k2 };

  // Base checkpoint entries (seq 1..2)
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'cp-1', payload: { label: 'before-backup' }, now: 1000
  });
  const cp = await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'cp-2', payload: { label: 'at-backup' }, now: 2000
  });

  const terminalStatuses = [
    'enrolled_v3',
    'exhausted',
    'invite_timeout_manual',
    'invite_manual_required',
    'order_not_paid'
  ];
  for (let i = 0; i < terminalStatuses.length; i += 1) {
    const orderId = `ord-term-${i}`;
    await appendJournalEntry({
      store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_claimed',
      idempotencyKey: `claim-term-${i}`, payload: { orderId }, now: 3000 + i
    });
    await appendJournalEntry({
      store, key: k2, keyId: 'k2', epoch: 2, market: 'brl', opType: 'webhook_outcome',
      idempotencyKey: `out-term-${i}`, payload: { orderId, overallStatus: terminalStatuses[i] }, now: 4000 + i
    });
  }
  // Subsequent side_effect_recorded must NOT re-queue a terminal order
  await appendJournalEntry({
    store, key: k2, keyId: 'k2', epoch: 2, market: 'brl', opType: 'side_effect_recorded',
    idempotencyKey: 'se-after-term', payload: { orderId: 'ord-term-0', ga4Sent: true }, now: 4500
  });

  // Pending order (claimed + non-terminal outcome)
  await appendJournalEntry({
    store, key: k2, keyId: 'k2', epoch: 2, market: 'usd', opType: 'webhook_claimed',
    idempotencyKey: 'claim-pend-1', payload: { orderId: 'ord-pending-1' }, now: 5000
  });
  await appendJournalEntry({
    store, key: k2, keyId: 'k2', epoch: 2, market: 'usd', opType: 'webhook_outcome',
    idempotencyKey: 'out-pend-1', payload: { orderId: 'ord-pending-1', overallStatus: 'retry_scheduled' }, now: 5100
  });

  // Replayable cart & buyer directory entries
  await appendJournalEntry({
    store, key: k2, keyId: 'k2', epoch: 2, market: 'brl', opType: 'cart_checkout_saved',
    idempotencyKey: 'cart-1', payload: { cartKey: 'ck-1', priceCents: 9900 }, now: 5200
  });
  await appendJournalEntry({
    store, key: k2, keyId: 'k2', epoch: 2, market: 'brl', opType: 'buyer_directory_upsert',
    idempotencyKey: 'buyer-1', payload: { orderId: 'ord-pending-1', customerEmail: 'buyer@example.com' }, now: 5300
  });

  const allEntries = await store.listEntries({ fromSeq: 1 });
  const manifest = { manifestId: 'b-test', journalHead: { seq: cp.seq, hash: cp.entryHash } };
  const plan = buildPitrRecoveryPlan({
    manifest,
    journalEntries: allEntries,
    keysById,
    walSegments: [WAL_NAME, WAL_BACKUP_NAME],
    rpoEvaluation: { rpoBreached: false, reason: 'within_rpo' }
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.forcePreflight, true);
  assert.equal(plan.walAvailableCount, 2);
  assert.equal(plan.replayBlocked, false);
  assert.equal(plan.rpoBreached, false);
  assert.equal(plan.rpoReason, 'within_rpo');
  assert.deepEqual(
    plan.completedOrderKeys,
    terminalStatuses.map((_, i) => `brl:ord-term-${i}`)
  );
  assert.deepEqual(plan.pendingOrderKeys, ['usd:ord-pending-1']);
  assert.equal(plan.cartCheckoutsToReplay.length, 1);
  assert.equal(plan.buyerDirectoryToReplay.length, 1);
  assert.deepEqual(plan.uncertainOperationIds, []);

  // Starting directly at seq + 1 with matching prevHash succeeds identically
  const tailEntries = allEntries.filter((e) => e.seq > cp.seq);
  const tailPlan = buildPitrRecoveryPlan({ manifest, journalEntries: tailEntries, keysById });
  assert.equal(tailPlan.deltaCount, plan.deltaCount);
  assert.deepEqual(tailPlan.completedOrderKeys, plan.completedOrderKeys);
  assert.deepEqual(tailPlan.pendingOrderKeys, plan.pendingOrderKeys);
});

test('PITR recovery plan detects gaps, hash mismatch, tampered journal, and quarantines uncertain operations', async () => {
  const store = createMemoryJournalStore();
  const k1 = crypto.randomBytes(32);
  const keysById = { k1 };
  const e1 = await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'brl', opType: 'checkpoint_marker',
    idempotencyKey: 'e-1', payload: { n: 1 }, now: 1000
  });
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'brl', opType: 'webhook_claimed',
    idempotencyKey: 'e-2', payload: { orderId: 'o2' }, now: 2000
  });
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'brl', opType: 'webhook_claimed',
    idempotencyKey: 'e-3', payload: { orderId: 'o3' }, now: 3000
  });
  const all = await store.listEntries({ fromSeq: 1 });

  // Hash mismatch at checkpoint
  assert.throws(
    () => buildPitrRecoveryPlan({
      manifest: { journalHead: { seq: 1, hash: 'f'.repeat(64) } },
      journalEntries: all,
      keysById
    }),
    { code: 'pitr_journal_gap' }
  );

  // Gap starting at seq + 2
  assert.throws(
    () => buildPitrRecoveryPlan({
      manifest: { journalHead: { seq: 1, hash: e1.entryHash } },
      journalEntries: all.slice(2),
      keysById
    }),
    { code: 'pitr_journal_gap' }
  );

  // Empty journal when manifest expects seq > 0
  assert.throws(
    () => buildPitrRecoveryPlan({
      manifest: { journalHead: { seq: 1, hash: e1.entryHash } },
      journalEntries: [],
      keysById
    }),
    { code: 'pitr_journal_gap' }
  );

  // Tampered prevHash at seq + 1
  const badTail = structuredClone(all.slice(1));
  badTail[0].prevHash = '0'.repeat(64);
  assert.throws(
    () => buildPitrRecoveryPlan({
      manifest: { journalHead: { seq: 1, hash: e1.entryHash } },
      journalEntries: badTail,
      keysById
    }),
    { code: 'pitr_journal_gap' }
  );

  // Uncertain operations quarantine and block replay
  const plan = buildPitrRecoveryPlan({
    manifest: { journalHead: { seq: 1, hash: e1.entryHash } },
    journalEntries: all,
    keysById,
    activeOperations: {
      'op-normal': { state: 'completed' },
      'op-uncertain': { state: 'uncertain' },
      'op-side-effect': { opType: 'side_effect_recorded', ambiguous: true }
    }
  });
  assert.deepEqual(plan.uncertainOperationIds, ['op-side-effect', 'op-uncertain']);
  assert.equal(plan.replayBlocked, true);
  assert.equal(plan.forcePreflight, true);

  // Genesis checkpoint (seq 0) with gap before seq 1 fails closed
  assert.throws(
    () => buildPitrRecoveryPlan({
      manifest: { journalHead: { seq: 0, hash: '0'.repeat(64) } },
      journalEntries: all.slice(1),
      keysById
    }),
    { code: 'pitr_journal_gap' }
  );

  // Genesis checkpoint (seq 0) starting at seq 1 succeeds
  const genesisPlan = buildPitrRecoveryPlan({
    manifest: { journalHead: { seq: 0, hash: '0'.repeat(64) } },
    journalEntries: all,
    keysById
  });
  assert.equal(genesisPlan.deltaCount, 3);
});

test('WAL archive defaults to 1 MiB chunks, supports .history, enforces MAX_WAL_RAW_BYTES, and reuses identical orphan chunks safely', async () => {
  const dir = makeTempDir();
  try {
    assert.equal(DEFAULT_OBJECT_RAW_BYTES, 1024 * 1024);
    assert.equal(MAX_WAL_RAW_BYTES, 64 * 1024 * 1024);

    const store = createMockStore();
    const key = crypto.randomBytes(32);
    const historyName = '00000002.history';
    const historyFile = path.join(dir, historyName);
    fs.writeFileSync(historyFile, Buffer.from('1\t0/1000000\tno recovery target specified\n'));
    const hRes = await archiveWalSegment({ store, key, walName: historyName, inputPath: historyFile });
    assert.equal(hRes.status, 'archived');
    const hOut = path.join(dir, 'history.out');
    await restoreWalSegment({ store, key, walName: historyName, outputPath: hOut });
    assert.deepEqual(fs.readFileSync(hOut), fs.readFileSync(historyFile));
    for (const badHistory of ['0002.history', '00000002.history.bak']) {
      await assert.rejects(
        () => archiveWalSegment({ store, key, walName: badHistory, inputPath: historyFile }),
        { code: 'wal_invalid_name' }
      );
    }

    // Oversized WAL file rejected before read
    const hugePath = path.join(dir, 'huge.wal');
    const fd = fs.openSync(hugePath, 'w');
    fs.ftruncateSync(fd, MAX_WAL_RAW_BYTES + 1);
    fs.closeSync(fd);
    await assert.rejects(
      () => archiveWalSegment({ store, key, walName: '000000010000000000000009', inputPath: hugePath }),
      { code: 'wal_segment_too_large' }
    );

    // Oversized rawBytes in manifest rejected on restore
    const badManifestStore = createMockStore();
    for (const [k, v] of store.m.entries()) badManifestStore.m.set(k, structuredClone(v));
    const hm = badManifestStore.m.get(`wal/${historyName}/manifest.json`);
    hm.data.rawBytes = MAX_WAL_RAW_BYTES + 1;
    await assert.rejects(
      () => restoreWalSegment({ store: badManifestStore, key, walName: historyName, outputPath: path.join(dir, 'bad.out') }),
      { code: 'wal_manifest_invalid' }
    );

    // Partial retry with identical orphan chunk reuses it and restores exact bytes
    const retryStore = createMockStore();
    const srcPath = path.join(dir, 'retry-src');
    const srcBytes = crypto.randomBytes(150_000);
    fs.writeFileSync(srcPath, srcBytes);
    const retryWal = '000000010000000000000010';
    const origSet = retryStore.setJSON.bind(retryStore);
    retryStore.setJSON = async (k, v, o) => {
      if (k.endsWith('/chunks/000001.json')) throw new Error('simulated drop');
      return origSet(k, v, o);
    };
    await assert.rejects(() => archiveWalSegment({
      store: retryStore,
      key,
      walName: retryWal,
      inputPath: srcPath,
      maxObjectRawBytes: 60_000
    }));
    assert.equal(retryStore.m.has(`wal/${retryWal}/chunks/000000.json`), true);
    assert.equal(retryStore.m.has(`wal/${retryWal}/manifest.json`), false);

    retryStore.setJSON = origSet;
    const recovered = await archiveWalSegment({
      store: retryStore,
      key,
      walName: retryWal,
      inputPath: srcPath,
      maxObjectRawBytes: 60_000
    });
    assert.equal(recovered.status, 'archived');
    const retryOut = path.join(dir, 'retry-out');
    await restoreWalSegment({ store: retryStore, key, walName: retryWal, outputPath: retryOut });
    assert.deepEqual(fs.readFileSync(retryOut), srcBytes);

    // Orphan chunk with different content triggers wal_hash_conflict
    const conflictPath = path.join(dir, 'conflict-src');
    fs.writeFileSync(conflictPath, crypto.randomBytes(150_000));
    retryStore.m.delete(`wal/${retryWal}/manifest.json`);
    await assert.rejects(
      () => archiveWalSegment({
        store: retryStore,
        key,
        walName: retryWal,
        inputPath: conflictPath,
        maxObjectRawBytes: 60_000
      }),
      { code: 'wal_hash_conflict' }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runWalCli configures timeoutMs 15000, aligns keyId fallback, and tracks optional local quota state file', async () => {
  const dir = makeTempDir();
  try {
    const store = createMockStore();
    const storeOpts = [];
    const createOciRecoveryStoreFn = (opts) => {
      storeOpts.push(opts);
      return store;
    };
    const key = crypto.randomBytes(32);
    const walFile = path.join(dir, WAL_NAME);
    fs.writeFileSync(walFile, Buffer.from('WAL-CLI-DATA-'.repeat(100)));
    const quotaFile = path.join(dir, 'wal-quota.json');
    const baseEnv = {
      TB_OCI_RECOVERY_URL: 'https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/FAKE/n/ns/b/tb-bass-ir-recovery-private/o/',
      TB_BACKUP_KEY_B64: key.toString('base64'),
      TB_BACKUP_KEY_ID: 'b9',
      TB_WAL_QUOTA_STATE_FILE: quotaFile
    };

    const res = await runWalCli(['--mode', 'archive', '--wal', WAL_NAME, '--file', walFile], baseEnv, {
      createOciRecoveryStoreFn,
      now: () => Date.UTC(2026, 11, 27, 12, 0, 0)
    });
    assert.equal(res.status, 'archived');
    assert.equal(res.keyId, 'b9');
    assert.equal(storeOpts[0].timeoutMs, 15_000);
    const savedQuota = JSON.parse(fs.readFileSync(quotaFile, 'utf8'));
    assert.equal(savedQuota.monthKey, '2026-12');
    assert.ok(savedQuota.usedBytes > 0);
    assert.ok(savedQuota.monthRequests >= 3);

    // TB_WAL_KEY_B64 defaults to w1
    const wal2 = '000000010000000000000005';
    const resW = await runWalCli(['--mode', 'archive', '--wal', wal2, '--file', walFile], {
      ...baseEnv,
      TB_WAL_KEY_B64: key.toString('base64'),
      TB_WAL_KEY_ID: ''
    }, { createOciRecoveryStoreFn, now: () => Date.UTC(2026, 11, 27, 12, 5, 0) });
    assert.equal(resW.keyId, 'w1');

    // TB_BACKUP_KEY_B64 without TB_BACKUP_KEY_ID defaults to b1
    const walDefaultB = '000000010000000000000007';
    const resB = await runWalCli(['--mode', 'archive', '--wal', walDefaultB, '--file', walFile], {
      ...baseEnv,
      TB_WAL_KEY_B64: '',
      TB_WAL_KEY_ID: '',
      TB_BACKUP_KEY_ID: ''
    }, { createOciRecoveryStoreFn, now: () => Date.UTC(2026, 11, 27, 12, 6, 0) });
    assert.equal(resB.keyId, 'b1');

    // TB_BACKUP_MAX_MONTHLY_REQUESTS enforced via local quota file
    const wal3 = '000000010000000000000006';
    await assert.rejects(
      () => runWalCli(['--mode', 'archive', '--wal', wal3, '--file', walFile], {
        ...baseEnv,
        TB_BACKUP_MAX_MONTHLY_REQUESTS: String(JSON.parse(fs.readFileSync(quotaFile, 'utf8')).monthRequests)
      }, { createOciRecoveryStoreFn, now: () => Date.UTC(2026, 11, 27, 12, 10, 0) }),
      { code: 'oci_quota_exceeded' }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PITR recovery normalizes order keys, handles legacy_mark without reopening terminal orders, and blocks ambiguous side effects', async () => {
  const store = createMemoryJournalStore();
  const k1 = crypto.randomBytes(32);
  const keysById = { k1 };
  const cp = await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'cp-norm', payload: { ok: true }, now: 1000
  });

  // legacy_claim with prefixed orderId + mirror_legacy with rawOrderId -> same normalized key brl:123
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_claimed',
    idempotencyKey: 'lc-123', payload: { phase: 'legacy_claim', orderId: 'brl:123' }, now: 2000
  });
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_outcome',
    idempotencyKey: 'ml-123', payload: { phase: 'mirror_legacy', rawOrderId: '123', overallStatus: 'enrolled_v3' }, now: 2100
  });
  // mark_paid and update_email after terminal outcome must NOT reopen brl:123
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_outcome',
    idempotencyKey: 'mp-123', payload: { phase: 'mark_paid', orderId: '123', orderVerifiedPaid: true }, now: 2200
  });
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_outcome',
    idempotencyKey: 'ue-123', payload: { phase: 'update_email', orderId: 'brl:123', customerEmail: 'a@b.com' }, now: 2300
  });

  // legacy_mark with enrollmentStatus object terminal status
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'webhook_outcome',
    idempotencyKey: 'lm-456', payload: { phase: 'legacy_mark', orderId: 'brl:456', enrollmentStatus: { status: 'order_not_paid' } }, now: 2400
  });
  // Ambiguous side_effect_recorded in deltaRecords blocks replay
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 2, market: 'brl', opType: 'side_effect_recorded',
    idempotencyKey: 'se-ambig', payload: { orderId: 'brl:789', ambiguous: true }, now: 2500
  });

  const allEntries = await store.listEntries({ fromSeq: 1 });
  const plan = buildPitrRecoveryPlan({
    manifest: { manifestId: 'b-norm', journalHead: { seq: cp.seq, hash: cp.entryHash } },
    journalEntries: allEntries,
    keysById,
    activeOperations: {
      'op-se-unknown': { opType: 'side_effect_recorded' },
      'op-se-confirmed': { opType: 'side_effect_recorded', confirmed: true },
      'op-se-explicit': { opType: 'side_effect_recorded', sideEffectConfirmed: true }
    }
  });
  assert.deepEqual(plan.completedOrderKeys, ['brl:123', 'brl:456']);
  assert.deepEqual(plan.pendingOrderKeys, ['brl:789']);
  assert.deepEqual(plan.uncertainOperationIds, ['op-se-unknown', 'se-ambig']);
  assert.equal(plan.sideEffectsRecordedByOrder['brl:789']?.[0]?.uncertain, true);
  assert.equal(plan.replayBlocked, true);
});
