import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  JOURNAL_OP_TYPES,
  parseJournalKey,
  appendJournalEntry,
  verifyAndDecryptJournal,
  createMemoryJournalStore,
  createFileJournalStore,
  createBlobJournalStore,
  evaluateJournalRpo
} from '../netlify/functions/lib/encrypted-journal.mjs';

const makeKey = () => crypto.randomBytes(32);

test('JOURNAL_OP_TYPES é allowlist fechada com as 8 operações esperadas', () => {
  assert.equal(Object.isFrozen(JOURNAL_OP_TYPES), true);
  assert.deepEqual([...JOURNAL_OP_TYPES], [
    'cart_checkout_saved',
    'webhook_claimed',
    'webhook_outcome',
    'areas_checkpoint',
    'side_effect_recorded',
    'buyer_directory_upsert',
    'ownership_transition',
    'checkpoint_marker'
  ]);
});

test('parseJournalKey aceita Buffer 32 bytes e base64 estrito, rejeitando entradas inválidas sem vazar chave', () => {
  const raw = makeKey();
  const b64 = raw.toString('base64');
  assert.deepEqual(parseJournalKey(raw), raw);
  assert.deepEqual(parseJournalKey(b64), raw);

  const shortSecret = 'super-secret-short-value';
  assert.throws(() => parseJournalKey(shortSecret), (err) => {
    assert.ok(!err.message.includes(shortSecret));
    return true;
  });
  assert.throws(() => parseJournalKey(Buffer.alloc(31)));
  assert.throws(() => parseJournalKey(Buffer.alloc(33)));
  assert.throws(() => parseJournalKey(''));
  assert.throws(() => parseJournalKey(null));
  assert.throws(() => parseJournalKey(b64 + '!'));
});

test('append + verifyAndDecrypt encadeia entradas, suporta rotação de chaves e deduplica idempotencyKey', async () => {
  const k1 = makeKey();
  const k2 = makeKey();
  const store = createMemoryJournalStore();

  const r1 = await appendJournalEntry({
    store,
    key: k1,
    keyId: 'k1',
    epoch: 1,
    market: 'brl',
    opType: 'cart_checkout_saved',
    idempotencyKey: 'cart:brl:1',
    payload: { cartKey: 'lab-brl', priceCents: 123, itemIds: ['test-ir'] },
    now: 1_700_000_000_000
  });
  assert.equal(r1.appended, true);
  assert.equal(r1.duplicate, false);

  const dup = await appendJournalEntry({
    store,
    key: k1,
    keyId: 'k1',
    epoch: 1,
    market: 'brl',
    opType: 'cart_checkout_saved',
    idempotencyKey: 'cart:brl:1',
    payload: { cartKey: 'lab-brl', priceCents: 123, itemIds: ['test-ir'] },
    now: 1_700_000_000_100
  });
  assert.equal(dup.appended, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.entryHash, r1.entryHash);

  const r2 = await appendJournalEntry({
    store,
    key: k2,
    keyId: 'k2',
    epoch: 2,
    market: 'usd',
    opType: 'webhook_outcome',
    idempotencyKey: 'wh:usd:2',
    payload: { orderId: 'usd:fake-1', status: 'enrolled_v3' },
    now: 1_700_000_005_000
  });
  assert.equal(r2.appended, true);
  assert.equal(r2.seq, 2);

  const entries = await store.listEntries();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].prevHash, '0'.repeat(64));
  assert.equal(entries[1].prevHash, entries[0].entryHash);
  assert.ok(!JSON.stringify(entries).includes('lab-brl'));

  const verified = verifyAndDecryptJournal({
    entries,
    keysById: { k1, k2 }
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.lastSeq, 2);
  assert.equal(verified.lastHash, entries[1].entryHash);
  assert.equal(verified.records[0].opType, 'cart_checkout_saved');
  assert.deepEqual(verified.records[0].payload, { cartKey: 'lab-brl', priceCents: 123, itemIds: ['test-ir'] });
  assert.equal(verified.records[1].keyId, 'k2');
  assert.equal(verified.records[1].epoch, 2);
});

test('appendJournalEntry valida market, opType, epoch e idempotencyKey', async () => {
  const key = makeKey();
  const store = createMemoryJournalStore();
  const base = {
    store,
    key,
    keyId: 'k1',
    epoch: 1,
    market: 'brl',
    opType: 'checkpoint_marker',
    idempotencyKey: 'chk:1',
    payload: { ok: true },
    now: 1_700_000_000_000
  };
  await assert.rejects(() => appendJournalEntry({ ...base, market: 'eur' }));
  await assert.rejects(() => appendJournalEntry({ ...base, opType: 'drop_table' }));
  await assert.rejects(() => appendJournalEntry({ ...base, epoch: 0 }));
  await assert.rejects(() => appendJournalEntry({ ...base, epoch: 1.5 }));
  await assert.rejects(() => appendJournalEntry({ ...base, idempotencyKey: 'bad|pipe' }));
  await assert.rejects(() => appendJournalEntry({ ...base, idempotencyKey: '__proto__' }));
});

test('verifyAndDecryptJournal detecta chave ausente/errada, adulteração, quebra de chain, seq e idempotencyKey duplicada', async () => {
  const k1 = makeKey();
  const wrongKey = makeKey();
  const store = createMemoryJournalStore();
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_claimed', idempotencyKey: 'idem-1', payload: { secretText: 'nao-vazar' }, now: 1000
  });
  await appendJournalEntry({
    store, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_outcome', idempotencyKey: 'idem-2', payload: { done: true }, now: 2000
  });
  const entries = await store.listEntries();

  assert.throws(() => verifyAndDecryptJournal({ entries, keysById: {} }), (err) => {
    assert.ok(!err.message.includes('nao-vazar'));
    return true;
  });
  assert.throws(() => verifyAndDecryptJournal({ entries, keysById: { k1: wrongKey } }), (err) => {
    assert.ok(!err.message.includes('nao-vazar'));
    return true;
  });

  // AAD adulterado (market)
  const tamperedMarket = structuredClone(entries);
  tamperedMarket[0].market = 'usd';
  assert.throws(() => verifyAndDecryptJournal({ entries: tamperedMarket, keysById: { k1 } }));

  // Ciphertext adulterado
  const tamperedCt = structuredClone(entries);
  const ctBuf = Buffer.from(tamperedCt[0].ciphertext, 'base64');
  ctBuf[0] ^= 0xff;
  tamperedCt[0].ciphertext = ctBuf.toString('base64');
  assert.throws(() => verifyAndDecryptJournal({ entries: tamperedCt, keysById: { k1 } }));

  // Tag adulterada
  const tamperedTag = structuredClone(entries);
  const tagBuf = Buffer.from(tamperedTag[0].tag, 'base64');
  tagBuf[0] ^= 0x01;
  tamperedTag[0].tag = tagBuf.toString('base64');
  assert.throws(() => verifyAndDecryptJournal({ entries: tamperedTag, keysById: { k1 } }));

  // entryHash divergente
  const tamperedHash = structuredClone(entries);
  tamperedHash[0].entryHash = 'f'.repeat(64);
  assert.throws(() => verifyAndDecryptJournal({ entries: tamperedHash, keysById: { k1 } }));

  // Gap / reordenação de seq
  assert.throws(() => verifyAndDecryptJournal({ entries: [entries[1]], keysById: { k1 } }));
  assert.throws(() => verifyAndDecryptJournal({ entries: [entries[1], entries[0]], keysById: { k1 } }));

  // prevHash quebrado
  const brokenPrev = structuredClone(entries);
  brokenPrev[1].prevHash = '1'.repeat(64);
  assert.throws(() => verifyAndDecryptJournal({ entries: brokenPrev, keysById: { k1 } }));

  // idempotencyKey duplicada em duas entradas cifradas válidas
  const dupStore = createMemoryJournalStore();
  const s1 = await appendJournalEntry({
    store: dupStore, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_claimed', idempotencyKey: 'dup-k', payload: { n: 1 }, now: 1000
  });
  const s2Store = createMemoryJournalStore();
  await appendJournalEntry({
    store: s2Store, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_claimed', idempotencyKey: 'dup-k', payload: { n: 2 }, now: 2000
  });
  // Forçar cadeia válida de hashes com mesma idempotencyKey (simula store sem dedupe)
  const bypassedStore = {
    entries: [],
    async getHead() {
      const last = this.entries.at(-1);
      return { seq: last ? last.seq : 0, hash: last ? last.entryHash : '0'.repeat(64) };
    },
    async findByIdempotencyDigest() { return null; },
    async append(entry) { this.entries.push(entry); return { appended: true }; }
  };
  await appendJournalEntry({
    store: bypassedStore, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_claimed', idempotencyKey: 'dup-k', payload: { n: 1 }, now: 1000
  });
  await appendJournalEntry({
    store: bypassedStore, key: k1, keyId: 'k1', epoch: 1, market: 'brl',
    opType: 'webhook_outcome', idempotencyKey: 'dup-k', payload: { n: 2 }, now: 2000
  });
  assert.ok(s1.appended);
  assert.throws(() => verifyAndDecryptJournal({ entries: bypassedStore.entries, keysById: { k1 } }), /duplicate/i);
});

test('memory store rejeita append concorrente fora de ordem (expectedPrevHash)', async () => {
  const k1 = makeKey();
  const store = createMemoryJournalStore();
  await appendJournalEntry({
    store, key: k1, epoch: 1, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'c1', payload: { a: 1 }, now: 10
  });
  const staleStore = {
    getHead: () => Promise.resolve({ seq: 0, hash: '0'.repeat(64) }),
    findByIdempotencyDigest: () => Promise.resolve(null),
    append: (entry, expectedPrevHash) => store.append(entry, expectedPrevHash)
  };
  await assert.rejects(() => appendJournalEntry({
    store: staleStore, key: k1, epoch: 1, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'c2', payload: { a: 2 }, now: 20
  }), /conflict/i);
});

test('createFileJournalStore grava com permissões 0o700/0o600, persiste NDJSON e recarrega estado', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-journal-test-'));
  try {
    const journalDir = path.join(tmpDir, 'secure');
    const filePath = path.join(journalDir, 'journal.ndjson');
    const k1 = makeKey();

    const store1 = createFileJournalStore(filePath);
    await appendJournalEntry({
      store: store1, key: k1, epoch: 1, market: 'brl', opType: 'buyer_directory_upsert',
      idempotencyKey: 'buyer:1', payload: { orderId: 'fake-1' }, now: 100
    });

    const dirMode = fs.statSync(journalDir).mode & 0o777;
    const fileMode = fs.statSync(filePath).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);

    // Novo handle sobre o mesmo arquivo deve enxergar head e dedupe
    const store2 = createFileJournalStore(filePath);
    const dup = await appendJournalEntry({
      store: store2, key: k1, epoch: 1, market: 'brl', opType: 'buyer_directory_upsert',
      idempotencyKey: 'buyer:1', payload: { orderId: 'fake-1' }, now: 101
    });
    assert.equal(dup.duplicate, true);

    await appendJournalEntry({
      store: store2, key: k1, epoch: 1, market: 'usd', opType: 'ownership_transition',
      idempotencyKey: 'own:2', payload: { to: 'neon' }, now: 102
    });

    // Concorrência com expectedPrevHash errado deve falhar
    await assert.rejects(() => store2.append({ seq: 3, prevHash: '0'.repeat(64) }, '0'.repeat(64)), /conflict/i);

    const verified = verifyAndDecryptJournal({ entries: await store2.listEntries(), keysById: { k1 } });
    assert.equal(verified.ok, true);
    assert.equal(verified.lastSeq, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createBlobJournalStore usa onlyIfNew nas entradas e onlyIfMatch no head', async () => {
  const objects = new Map();
  const calls = [];
  let seqEtag = 0;
  const mockBlobStore = {
    async getWithMetadata(key) {
      const item = objects.get(key);
      if (!item) return null;
      return { data: structuredClone(item.data), etag: item.etag };
    },
    async setJSON(key, value, opts = {}) {
      calls.push({ key, opts });
      if (opts.onlyIfNew && objects.has(key)) return { modified: false };
      if (opts.onlyIfMatch !== undefined) {
        const cur = objects.get(key);
        if (!cur || cur.etag !== opts.onlyIfMatch) return { modified: false };
      }
      const etag = `etag-${++seqEtag}`;
      objects.set(key, { data: structuredClone(value), etag });
      return { modified: true, etag };
    },
    async list({ prefix }) {
      const blobs = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key }));
      return { blobs };
    },
    async get(key) {
      const item = objects.get(key);
      return item ? structuredClone(item.data) : null;
    }
  };

  const k1 = makeKey();
  const store = createBlobJournalStore({ blobStore: mockBlobStore, prefix: 'tb-journal-v1/' });
  await appendJournalEntry({
    store, key: k1, epoch: 1, market: 'brl', opType: 'areas_checkpoint',
    idempotencyKey: 'area:1', payload: { state: 'invited_pending' }, now: 10
  });
  await appendJournalEntry({
    store, key: k1, epoch: 1, market: 'brl', opType: 'side_effect_recorded',
    idempotencyKey: 'fx:1', payload: { ga4Sent: true }, now: 20
  });

  const entryCalls = calls.filter((c) => c.key.includes('/entries/'));
  const headCalls = calls.filter((c) => c.key.endsWith('/head.json'));
  assert.equal(entryCalls.every((c) => c.opts.onlyIfNew === true), true);
  assert.equal(headCalls[0].opts.onlyIfNew, true);
  assert.equal(headCalls[1].opts.onlyIfMatch, 'etag-2');

  const verified = verifyAndDecryptJournal({ entries: await store.listEntries(), keysById: { k1 } });
  assert.equal(verified.ok, true);
  assert.equal(verified.lastSeq, 2);

  // Simular conflito no head (etag mudou por outro writer)
  objects.get('tb-journal-v1/head.json').etag = 'etag-other';
  await assert.rejects(() => store.append(
    { seq: 3, prevHash: verified.lastHash, entryHash: 'a'.repeat(64) },
    verified.lastHash,
    { expectedHeadEtag: 'etag-4' }
  ), /conflict/i);
});

test('createFileJournalStore usa lock exclusivo, não altera chmod de diretório existente, reconstrói índice corrompido e lê cauda em chunks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-journal-p03-'));
  try {
    // 1. Diretório pré-existente com modo 0o755 NÃO deve sofrer chmodSync
    const existingDir = path.join(tmpDir, 'existing');
    fs.mkdirSync(existingDir, { mode: 0o755 });
    const preMode = fs.statSync(existingDir).mode & 0o777;
    const filePath = path.join(existingDir, 'journal.ndjson');
    const k1 = makeKey();

    const store = createFileJournalStore(filePath);
    assert.equal(fs.statSync(existingDir).mode & 0o777, preMode);

    // 2. Lock exclusivo: se .lock existir, append falha com journal_locked sem apagar lock alheio
    const lockPath = `${filePath}.lock`;
    fs.writeFileSync(lockPath, 'held', { mode: 0o600 });
    await assert.rejects(() => appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'checkpoint_marker',
      idempotencyKey: 'locked:1', payload: { ok: true }, now: 100
    }), /journal_locked/);
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(lockPath);

    // 3. Append com payload grande (> 16KB) para exercitar leitura de cauda em chunks
    const r1 = await appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'cart_checkout_saved',
      idempotencyKey: 'big:1', payload: { pad: 'A'.repeat(20_000) }, now: 200
    });
    const r2 = await appendJournalEntry({
      store, key: k1, epoch: 2, market: 'usd', opType: 'webhook_outcome',
      idempotencyKey: 'big:2', payload: { pad: 'B'.repeat(20_000) }, now: 300
    });
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(r2.seq, 2);
    const head = await store.getHead();
    assert.equal(head.seq, 2);
    assert.equal(head.hash, r2.entryHash);
    assert.equal(head.epoch, 2);

    // Verificar que não usa somente .idx.json.tmp fixo (não deixa tmp órfão)
    const leftovers = fs.readdirSync(existingDir).filter((f) => f.includes('.tmp'));
    assert.deepEqual(leftovers, []);

    // 4. .idx.json corrompido deve reconstruir a partir do journal e manter deduplicação
    const indexPath = `${filePath}.idx.json`;
    fs.writeFileSync(indexPath, '{corrupted-json', { mode: 0o600 });
    const dupAfterRebuild = await appendJournalEntry({
      store, key: k1, epoch: 2, market: 'brl', opType: 'cart_checkout_saved',
      idempotencyKey: 'big:1', payload: { pad: 'A'.repeat(20_000) }, now: 301
    });
    assert.equal(dupAfterRebuild.duplicate, true);
    assert.equal(dupAfterRebuild.entryHash, r1.entryHash);

    // 5. Se JSONL do journal estiver corrompido e .idx.json corrompido, falhar fechado
    fs.writeFileSync(indexPath, 'not-json', { mode: 0o600 });
    fs.appendFileSync(filePath, '{broken-jsonl\n', 'utf8');
    await assert.rejects(() => store.findByIdempotencyDigest('0'.repeat(64)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createBlobJournalStore exige consistency strong, pagina list, recupera órfão idêntico e rejeita órfão conflitante', async () => {
  const objects = new Map();
  const consistencySeen = [];
  let seqEtag = 0;
  const mockBlobStore = {
    async getWithMetadata(key, opts = {}) {
      consistencySeen.push({ key, consistency: opts.consistency ?? null });
      const item = objects.get(key);
      if (!item) return null;
      return { data: structuredClone(item.data), etag: item.etag };
    },
    async setJSON(key, value, opts = {}) {
      if (opts.onlyIfNew && objects.has(key)) return { modified: false };
      if (opts.onlyIfMatch !== undefined) {
        const cur = objects.get(key);
        if (!cur || cur.etag !== opts.onlyIfMatch) return { modified: false };
      }
      const etag = `etag-${++seqEtag}`;
      objects.set(key, { data: structuredClone(value), etag });
      return { modified: true, etag };
    },
    async list({ prefix, cursor }) {
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key }));
      const idx = cursor ? Number(cursor) : 0;
      const slice = all.slice(idx, idx + 1);
      const next = idx + 1 < all.length ? String(idx + 1) : undefined;
      return { blobs: slice, cursor: next };
    },
    async get(key) {
      const item = objects.get(key);
      return item ? structuredClone(item.data) : null;
    }
  };

  const k1 = makeKey();
  const store = createBlobJournalStore({ blobStore: mockBlobStore, prefix: 'tb-journal-v1/' });
  const r1 = await appendJournalEntry({
    store, key: k1, epoch: 1, market: 'brl', opType: 'areas_checkpoint',
    idempotencyKey: 'p13:1', payload: { n: 1 }, now: 10
  });
  await appendJournalEntry({
    store, key: k1, epoch: 1, market: 'brl', opType: 'areas_checkpoint',
    idempotencyKey: 'p13:2', payload: { n: 2 }, now: 20
  });

  // 1. consistency: 'strong' em readHead
  assert.ok(consistencySeen.length >= 2);
  assert.equal(consistencySeen.every((c) => c.consistency === 'strong'), true);

  // 2. Paginação em listEntries (cursor retorna 1 chave por página)
  const listed = await store.listEntries();
  assert.equal(listed.length, 2);

  // 3. Órfão idêntico no seq 3 com head em seq 2 -> recupera avançando head via CAS
  const orphanEntry = {
    v: 1,
    seq: 3,
    epoch: 1,
    market: 'brl',
    prevHash: listed[1].entryHash,
    keyId: 'k1',
    iv: listed[1].iv,
    tag: listed[1].tag,
    ciphertext: listed[1].ciphertext,
    createdAt: 30,
    entryHash: 'b'.repeat(64)
  };
  const orphanKey = 'tb-journal-v1/entries/0000000000000003.json';
  objects.set(orphanKey, { data: structuredClone(orphanEntry), etag: 'etag-orphan' });
  const recovered = await store.append(orphanEntry, listed[1].entryHash, { idempotencyDigest: 'c'.repeat(64) });
  assert.equal(recovered.appended, true);
  assert.equal((await store.getHead()).seq, 3);

  // 4. Órfão divergente no seq 4 com head em seq 3 -> lança journal_orphan_conflict
  const conflictKey = 'tb-journal-v1/entries/0000000000000004.json';
  objects.set(conflictKey, { data: { seq: 4, entryHash: 'd'.repeat(64) }, etag: 'etag-orphan-bad' });
  await assert.rejects(() => store.append(
    { seq: 4, epoch: 1, prevHash: orphanEntry.entryHash, entryHash: 'e'.repeat(64) },
    orphanEntry.entryHash
  ), /journal_orphan_conflict/);
  assert.ok(r1.appended);
});

test('appendJournalEntry e verifyAndDecryptJournal rejeitam epoch regressivo', async () => {
  const k1 = makeKey();
  const store = createMemoryJournalStore();
  await appendJournalEntry({
    store, key: k1, epoch: 3, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'ep:1', payload: { ok: true }, now: 100
  });
  await assert.rejects(() => appendJournalEntry({
    store, key: k1, epoch: 2, market: 'shared', opType: 'checkpoint_marker',
    idempotencyKey: 'ep:2', payload: { ok: false }, now: 200
  }), /epoch/i);

  // Forçar duas entradas criptograficamente válidas com regressão de epoch (3 -> 2)
  const rawStore = {
    entries: [],
    async getHead() {
      const last = this.entries.at(-1);
      return { seq: last ? last.seq : 0, hash: last ? last.entryHash : '0'.repeat(64) };
    },
    async findByIdempotencyDigest() { return null; },
    async append(entry) { this.entries.push(entry); return { appended: true }; }
  };
  await appendJournalEntry({
    store: rawStore, key: k1, epoch: 3, market: 'brl', opType: 'checkpoint_marker',
    idempotencyKey: 'ep-r1', payload: { n: 1 }, now: 100
  });
  await appendJournalEntry({
    store: rawStore, key: k1, epoch: 2, market: 'brl', opType: 'checkpoint_marker',
    idempotencyKey: 'ep-r2', payload: { n: 2 }, now: 200
  });
  assert.throws(() => verifyAndDecryptJournal({ entries: rawStore.entries, keysById: { k1 } }), /epoch/i);
});

test('evaluateJournalRpo falha fechado em timestamps inválidos/futuros ou RPO excedido', () => {
  const now = 1_700_000_500_000;
  const ok = evaluateJournalRpo({
    lastSnapshotAt: now - 600_000,
    lastJournalSyncedAt: now - 60_000,
    now,
    maxRpoMs: 300_000
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.rpoBreached, false);
  assert.equal(ok.forcePreflightOnRecovery, true);
  assert.equal(ok.snapshotAgeMs, 600_000);
  assert.equal(ok.journalAgeMs, 60_000);

  const breached = evaluateJournalRpo({
    lastSnapshotAt: now - 600_000,
    lastJournalSyncedAt: now - 301_000,
    now,
    maxRpoMs: 300_000
  });
  assert.equal(breached.ok, false);
  assert.equal(breached.rpoBreached, true);
  assert.equal(breached.forcePreflightOnRecovery, true);

  for (const bad of [
    { lastSnapshotAt: null, lastJournalSyncedAt: now - 1000 },
    { lastSnapshotAt: now - 1000, lastJournalSyncedAt: 'invalid' },
    { lastSnapshotAt: now + 5000, lastJournalSyncedAt: now - 1000 },
    { lastSnapshotAt: now - 1000, lastJournalSyncedAt: now + 5000 }
  ]) {
    const res = evaluateJournalRpo({ ...bad, now, maxRpoMs: 300_000 });
    assert.equal(res.ok, false);
    assert.equal(res.rpoBreached, true);
    assert.equal(res.forcePreflightOnRecovery, true);
  }
});

test('createFileJournalStore grava PID no lockfile, recupera lock órfão de PID morto e mantém JOURNAL_LOCKED para PID vivo ou ilegítimo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-journal-lock-'));
  try {
    const filePath = path.join(tmpDir, 'journal.ndjson');
    const lockPath = `${filePath}.lock`;
    const k1 = makeKey();
    const store = createFileJournalStore(filePath);

    // Encontra um PID morto de forma determinística
    let deadPid = 999999;
    while (true) {
      try {
        process.kill(deadPid, 0);
        deadPid += 1;
      } catch (err) {
        if (err?.code === 'ESRCH') break;
        deadPid += 1;
      }
    }

    // Lock órfão de PID morto -> remove e readquire uma vez
    fs.writeFileSync(lockPath, `${deadPid}\n`, { mode: 0o600 });
    const r1 = await appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'checkpoint_marker',
      idempotencyKey: 'stale-ok:1', payload: { ok: true }, now: 100
    });
    assert.equal(r1.appended, true);
    assert.equal(fs.existsSync(lockPath), false);

    // Lock de PID vivo (process.pid) -> mantém JOURNAL_LOCKED sem remover lock alheio
    fs.writeFileSync(lockPath, `${process.pid}\n`, { mode: 0o600 });
    await assert.rejects(() => appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'checkpoint_marker',
      idempotencyKey: 'live-lock:1', payload: { ok: false }, now: 101
    }), (err) => err.code === 'JOURNAL_LOCKED' && err.message === 'journal_locked');
    assert.equal(fs.existsSync(lockPath), true);

    // Lock > 64 bytes -> ilegítimo, mantém JOURNAL_LOCKED
    fs.writeFileSync(lockPath, '1'.repeat(65), { mode: 0o600 });
    await assert.rejects(() => appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'checkpoint_marker',
      idempotencyKey: 'big-lock:1', payload: { ok: false }, now: 102
    }), (err) => err.code === 'JOURNAL_LOCKED');
    assert.equal(fs.existsSync(lockPath), true);

    // Lock com symlink -> ilegítimo, mantém JOURNAL_LOCKED
    fs.unlinkSync(lockPath);
    const target = path.join(tmpDir, 'dead-pid.txt');
    fs.writeFileSync(target, `${deadPid}\n`, { mode: 0o600 });
    fs.symlinkSync(target, lockPath);
    await assert.rejects(() => appendJournalEntry({
      store, key: k1, epoch: 1, market: 'brl', opType: 'checkpoint_marker',
      idempotencyKey: 'sym-lock:1', payload: { ok: false }, now: 103
    }), (err) => err.code === 'JOURNAL_LOCKED');
    assert.equal(fs.lstatSync(lockPath).isSymbolicLink(), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
