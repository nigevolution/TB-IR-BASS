import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  SIX_CORE_TABLES,
  computeSixTablesFingerprint,
  verifyNextvalNoCollision,
  encryptBackupBytes,
  decryptBackupBytes
} from '../netlify/functions/lib/backup-verifier.mjs';

function makeMockPool({ tables, columns, constraints, indexes, sequences, seqState }) {
  return {
    async query(sqlText, params = []) {
      if (sqlText.includes('SELECT to_jsonb(t) AS record FROM')) {
        const match = sqlText.match(/FROM\s+([a-z_]+)\s+AS\s+t/);
        const table = match?.[1];
        const rows = (tables[table] || []).map((record) => ({ record }));
        return { rows };
      }
      if (sqlText.includes('information_schema.columns')) {
        return { rows: columns.filter((c) => params[0].includes(c.table_name)) };
      }
      if (sqlText.includes('pg_constraint')) {
        return { rows: constraints.filter((c) => params[0].includes(c.table_name)) };
      }
      if (sqlText.includes('pg_indexes')) {
        return { rows: indexes.filter((i) => params[0].includes(i.table_name)) };
      }
      if (sqlText.includes('pg_sequences')) {
        return { rows: sequences };
      }
      if (sqlText.includes('MAX(')) {
        const rows = tables.cart_checkouts || [];
        const maxId = rows.reduce((m, r) => (r.id > m ? r.id : m), 0);
        return { rows: [{ max_id: String(maxId) }] };
      }
      if (sqlText.includes('pg_get_serial_sequence')) {
        const seqName = seqState && Object.hasOwn(seqState, 'seqName')
          ? seqState.seqName
          : 'public.cart_checkouts_id_seq';
        return { rows: [{ seq_name: seqName }] };
      }
      if (sqlText.includes('last_value')) {
        return { rows: [{ last_value: String(seqState?.lastValue ?? 0), is_called: Boolean(seqState?.isCalled ?? true) }] };
      }
      throw new Error(`Unexpected query: ${sqlText}`);
    }
  };
}

function baseFixture() {
  return {
    tables: {
      cart_checkouts: [{ id: 1, cart_key: 'b', price_cents: 100 }, { id: 2, cart_key: 'a', price_cents: 200 }],
      cakto_webhook_orders: [{ order_id: 'brl-1', ga4_sent: true }],
      cakto_buyer_directory: [{ order_id: 'brl-1', phone_last8: '99998888' }],
      checkout_rate_limits: [{ bucket_key: 'h1', request_count: 1 }],
      brl_delivery_jobs: [{ order_id: 'brl:1', overall_status: 'enrolled_v3' }],
      usd_delivery_jobs: [{ order_id: 'usd:1', overall_status: 'pending_retry' }]
    },
    columns: [
      { table_name: 'cart_checkouts', ordinal_position: 1, column_name: 'id', data_type: 'bigint', udt_name: 'int8', is_nullable: 'NO', column_default: "nextval('cart_checkouts_id_seq'::regclass)" }
    ],
    constraints: [
      { table_name: 'cart_checkouts', conname: 'cart_checkouts_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' }
    ],
    indexes: [
      { table_name: 'brl_delivery_jobs', indexname: 'idx_brl_delivery_jobs_due', indexdef: "CREATE INDEX idx_brl_delivery_jobs_due ON public.brl_delivery_jobs USING btree (next_retry_at) WHERE (overall_status = 'pending_retry')" }
    ],
    sequences: [
      { sequencename: 'cart_checkouts_id_seq', data_type: 'bigint', start_value: '1', min_value: '1', max_value: '9223372036854775807', increment_by: '1', cycle: false, last_value: '2' }
    ],
    seqState: { seqName: 'public.cart_checkouts_id_seq', lastValue: 2, isCalled: true }
  };
}

test('SIX_CORE_TABLES lista exatamente as 6 tabelas centrais', () => {
  assert.deepEqual([...SIX_CORE_TABLES], [
    'cart_checkouts',
    'cakto_webhook_orders',
    'cakto_buyer_directory',
    'checkout_rate_limits',
    'brl_delivery_jobs',
    'usd_delivery_jobs'
  ]);
});

test('computeSixTablesFingerprint exige 6 tabelas populadas por padrão e é independente de ordem/collation', async () => {
  const f1 = baseFixture();
  const f2 = baseFixture();
  // Inverte ordem das linhas e ordem das chaves JSON e de metadata
  f2.tables.cart_checkouts = [
    { price_cents: 200, cart_key: 'a', id: 2 },
    { cart_key: 'b', id: 1, price_cents: 100 }
  ];

  const r1 = await computeSixTablesFingerprint(makeMockPool(f1));
  const r2 = await computeSixTablesFingerprint(makeMockPool(f2));
  assert.equal(r1.dataDigest, r2.dataDigest);
  assert.equal(r1.schemaDigest, r2.schemaDigest);
  assert.equal(r1.combinedDigest, r2.combinedDigest);
  assert.equal(r1.counts.cart_checkouts, 2);

  // Detecta mudança em índice parcial no schemaDigest
  const fIdx = baseFixture();
  fIdx.indexes[0].indexdef += ' /* changed */';
  const rIdx = await computeSixTablesFingerprint(makeMockPool(fIdx));
  assert.notEqual(rIdx.schemaDigest, r1.schemaDigest);
  assert.equal(rIdx.dataDigest, r1.dataDigest);

  // Falha se alguma tabela estiver vazia quando requireAllPopulated=true
  const fEmpty = baseFixture();
  fEmpty.tables.cakto_buyer_directory = [];
  await assert.rejects(() => computeSixTablesFingerprint(makeMockPool(fEmpty)), /cakto_buyer_directory/);
  const allowedEmpty = await computeSixTablesFingerprint(makeMockPool(fEmpty), { requireAllPopulated: false });
  assert.equal(allowedEmpty.counts.cakto_buyer_directory, 0);

  // Falha se cart_checkouts_id_seq estiver atrás do MAX(id)
  const fSeq = baseFixture();
  fSeq.sequences[0].last_value = '1';
  fSeq.seqState.lastValue = 1;
  await assert.rejects(() => computeSixTablesFingerprint(makeMockPool(fSeq)), /sequence/i);
});

test('P1-4: is_called=false exige last_value > MAX(id), sequence ausente falha fechado, ORDER BY sequencename e transação READ ONLY REPEATABLE READ UTC', async () => {
  // is_called = false com last_value === maxId (2 === 2) DEVE falhar (colisão iminente!)
  const uncalledCollide = baseFixture();
  uncalledCollide.seqState = { seqName: 'public.cart_checkouts_id_seq', lastValue: 2, isCalled: false };
  await assert.rejects(() => verifyNextvalNoCollision(makeMockPool(uncalledCollide)), /sequence/i);
  await assert.rejects(() => computeSixTablesFingerprint(makeMockPool(uncalledCollide)), /sequence/i);

  // is_called = false com last_value > maxId (3 > 2) PASSA
  const uncalledOk = baseFixture();
  uncalledOk.seqState = { seqName: 'public.cart_checkouts_id_seq', lastValue: 3, isCalled: false };
  const okUncalled = await verifyNextvalNoCollision(makeMockPool(uncalledOk));
  assert.equal(okUncalled.ok, true);
  assert.equal(okUncalled.isCalled, false);
  assert.ok((await computeSixTablesFingerprint(makeMockPool(uncalledOk))).combinedDigest);

  // maxId > 0 e pg_get_serial_sequence retorna null -> falha fechado em computeSixTablesFingerprint
  const missingSeq = baseFixture();
  missingSeq.seqState = { seqName: null, lastValue: 2, isCalled: true };
  await assert.rejects(() => computeSixTablesFingerprint(makeMockPool(missingSeq)), /sequence_missing/i);

  // Quando pool.connect existir, usa BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ + SET LOCAL TimeZone = 'UTC' + COMMIT + release
  const executedQueries = [];
  let released = false;
  const mockInner = makeMockPool(baseFixture());
  const txPool = {
    async connect() {
      return {
        async query(sqlText, params) {
          executedQueries.push(sqlText);
          if (sqlText.startsWith('BEGIN') || sqlText.startsWith('SET LOCAL') || sqlText === 'COMMIT' || sqlText === 'ROLLBACK') {
            return { rows: [] };
          }
          return mockInner.query(sqlText, params);
        },
        release() {
          released = true;
        }
      };
    },
    query() {
      throw new Error('should use connected client transaction');
    }
  };
  await computeSixTablesFingerprint(txPool);
  assert.equal(released, true);
  assert.equal(executedQueries[0], 'BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
  assert.equal(executedQueries[1], "SET LOCAL TimeZone = 'UTC'");
  assert.equal(executedQueries.at(-1), 'COMMIT');
  const pgSeqQuery = executedQueries.find((q) => q.includes('pg_sequences'));
  assert.ok(pgSeqQuery && /ORDER BY\s+sequencename/i.test(pgSeqQuery));
  assert.ok(executedQueries.some((q) => q.includes('pg_get_serial_sequence')));

  // Rollback + release em caso de erro
  const errQueries = [];
  let errReleased = false;
  const emptyPool = {
    async connect() {
      return {
        async query(sqlText) {
          errQueries.push(sqlText);
          if (sqlText.startsWith('SELECT to_jsonb')) return { rows: [] };
          return { rows: [] };
        },
        release() {
          errReleased = true;
        }
      };
    },
    query() {
      throw new Error('should use client');
    }
  };
  await assert.rejects(() => computeSixTablesFingerprint(emptyPool), /table_empty/);
  assert.equal(errReleased, true);
  assert.ok(errQueries.includes('ROLLBACK'));
});

test('verifyNextvalNoCollision valida last_value >= MAX(id) e smoke insert opcional', async () => {
  const f = baseFixture();
  const ok = await verifyNextvalNoCollision(makeMockPool(f));
  assert.equal(ok.ok, true);
  assert.equal(ok.maxId, '2');
  assert.equal(ok.lastValue, '2');

  const behind = baseFixture();
  behind.seqState.lastValue = 1;
  await assert.rejects(() => verifyNextvalNoCollision(makeMockPool(behind)), /sequence/i);

  const smokeOk = await verifyNextvalNoCollision(makeMockPool(f), {
    smokeInsertFn: async () => 3
  });
  assert.equal(smokeOk.smokeInsertedId, '3');

  await assert.rejects(() => verifyNextvalNoCollision(makeMockPool(f), {
    smokeInsertFn: async () => 2
  }), /collision/i);
});

test('encryptBackupBytes + decryptBackupBytes protege com AES-256-GCM e digests SHA-256', () => {
  const key = crypto.randomBytes(32);
  const wrongKey = crypto.randomBytes(32);
  const plaintext = Buffer.from('pg-custom-backup-synthetic-bytes-0123456789');

  const env = encryptBackupBytes(plaintext, { key, keyId: 'b1' });
  assert.equal(Buffer.isBuffer(env), true);
  assert.ok(!env.includes(plaintext));

  const out = decryptBackupBytes(env, { keysById: { b1: key } });
  assert.deepEqual(out, plaintext);

  assert.throws(() => decryptBackupBytes(env, { keysById: {} }));
  assert.throws(() => decryptBackupBytes(env, { keysById: { b1: wrongKey } }));

  const parsed = JSON.parse(env.toString('utf8'));
  parsed.ciphertextSha256 = '0'.repeat(64);
  assert.throws(() => decryptBackupBytes(Buffer.from(JSON.stringify(parsed)), { keysById: { b1: key } }));

  const parsed2 = JSON.parse(env.toString('utf8'));
  parsed2.plaintextSha256 = 'f'.repeat(64);
  assert.throws(() => decryptBackupBytes(Buffer.from(JSON.stringify(parsed2)), { keysById: { b1: key } }));
});
