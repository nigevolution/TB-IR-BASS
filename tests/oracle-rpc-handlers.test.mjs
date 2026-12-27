import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RPC_OP_ALLOWLIST,
  computeParamsHash,
  signRpcRequest
} from '../netlify/functions/lib/oracle-rpc-protocol.mjs';
import { createOracleRpcServer } from '../netlify/functions/lib/oracle-rpc-server.mjs';
import { createOracleRpcClient } from '../netlify/functions/lib/oracle-rpc-client.mjs';
import {
  createFileJournalStore,
  verifyAndDecryptJournal
} from '../netlify/functions/lib/encrypted-journal.mjs';
import {
  createPersistentRpcIdempotencyStore,
  ensureRpcIdempotencySchema,
  createPgRpcIdempotencyStore
} from '../netlify/functions/lib/oracle-rpc-idempotency-store.mjs';
import { createOracleRpcHandlers } from '../netlify/functions/lib/oracle-rpc-handlers.mjs';
import {
  buildDaemonConfig,
  createDaemonRuntime,
  readEpochFromFile
} from '../tools/oracle-rpc-daemon.mjs';

const RPC_SECRET = 'tb-rpc-handlers-test-secret-0123456789abcdef';
const JOURNAL_KEY = crypto.randomBytes(32);
const JOURNAL_KEY_B64 = JOURNAL_KEY.toString('base64');
const VALID_UUID = '11111111-2222-4333-8444-555555555555';
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeTempDir(t, prefix = 'tb-rpc-lote1-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakePgIdempotencySql() {
  const rows = new Map();
  const ddl = [];
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ').trim();
    if (/CREATE TABLE|CREATE INDEX/i.test(query)) {
      ddl.push(query);
      return [];
    }
    if (query.startsWith('DELETE FROM oracle_rpc_idempotency WHERE expires_at')) {
      const cutoffMs = Number(values[0]) * 1000;
      for (const [k, r] of rows) {
        if (r.expires_at_ms <= cutoffMs) rows.delete(k);
      }
      return [];
    }
    if (query.startsWith('INSERT INTO oracle_rpc_idempotency')) {
      const [requestId, keyId, op, epoch, market, paramsHash, expiresAtSec] = values;
      if (rows.has(requestId)) return [];
      rows.set(requestId, {
        request_id: requestId,
        key_id: keyId,
        op,
        epoch: Number(epoch),
        market,
        params_hash: paramsHash,
        state: 'in_flight',
        http_status: null,
        body_json: null,
        oversized: false,
        expires_at_ms: Number(expiresAtSec) * 1000
      });
      return [{ request_id: requestId }];
    }
    if (query.startsWith('SELECT key_id, op, epoch, market, params_hash, state, http_status, body_json, oversized FROM oracle_rpc_idempotency')) {
      const [requestId] = values;
      const r = rows.get(requestId);
      return r ? [r] : [];
    }
    if (query.startsWith('UPDATE oracle_rpc_idempotency SET state =')) {
      const [httpStatus, bodyJson, oversized, expiresAtSec, requestId, keyId, op, epoch, market, paramsHash] = values;
      const r = rows.get(requestId);
      if (!r || r.state !== 'in_flight') return [];
      if (r.key_id !== keyId || r.op !== op || r.epoch !== Number(epoch) || r.market !== market || r.params_hash !== paramsHash) {
        return [];
      }
      r.state = 'completed';
      r.http_status = httpStatus;
      r.body_json = bodyJson;
      r.oversized = Boolean(oversized);
      r.expires_at_ms = Number(expiresAtSec) * 1000;
      return [{ request_id: requestId }];
    }
    if (query.startsWith('DELETE FROM oracle_rpc_idempotency WHERE request_id')) {
      const [requestId, keyId, op, epoch, market, paramsHash] = values;
      const r = rows.get(requestId);
      if (!r || r.state !== 'in_flight') return [];
      if (r.key_id !== keyId || r.op !== op || r.epoch !== Number(epoch) || r.market !== market || r.params_hash !== paramsHash) {
        return [];
      }
      rows.delete(requestId);
      return [{ request_id: requestId }];
    }
    if (query.includes('COUNT(*)::int AS cnt')) {
      const cutoffMs = Number(values[0]) * 1000;
      let cnt = 0;
      for (const r of rows.values()) {
        if (r.expires_at_ms > cutoffMs) cnt += 1;
      }
      return [{ cnt }];
    }
    if (query.includes('SUM(octet_length(body_json))')) {
      const cutoffMs = Number(values[0]) * 1000;
      let total = 0;
      for (const r of rows.values()) {
        if (r.expires_at_ms > cutoffMs && r.body_json) {
          total += Buffer.byteLength(r.body_json, 'utf8');
        }
      }
      return [{ total_bytes: total }];
    }
    throw new Error(`Unexpected SQL in fake PG store: ${query}`);
  };
  return { sql, rows, ddl };
}

function makeMockDeps() {
  const calls = [];
  const rec = (name, value) => async (...args) => {
    calls.push({ name, args });
    return typeof value === 'function' ? value(...args) : value;
  };
  return {
    calls,
    dbModule: {
      findCachedCheckout: rec('db.findCachedCheckout', { cart_key: 'ck1', price_cents: 1000 }),
      saveCachedCheckout: rec('db.saveCachedCheckout', (_sql, r) => ({ cart_key: r.cartKey, price_cents: r.priceCents })),
      findOrderItemsByOfferId: rec('db.findOrderItemsByOfferId', ['ir-1']),
      findOrderItemsByProductId: rec('db.findOrderItemsByProductId', ['ir-2']),
      claimWebhookOrder: rec('db.claimWebhookOrder', true),
      markWebhookOrderResult: rec('db.markWebhookOrderResult', undefined),
      upsertBuyerDirectoryRecord: rec('db.upsertBuyerDirectoryRecord', undefined)
    },
    brlStore: {
      claimBrlJobForWebhook: rec('brl.claimBrlJobForWebhook', { action: 'fresh', job: { orderId: 'brl:o1' } }),
      checkpointBrlAreasState: rec('brl.checkpointBrlAreasState', { saved: true, fencedOut: false }),
      markBrlOrderVerifiedPaid: rec('brl.markBrlOrderVerifiedPaid', { saved: true, fencedOut: false }),
      updateBrlJobCustomerEmail: rec('brl.updateBrlJobCustomerEmail', { saved: true, fencedOut: false }),
      getBrlJobSideEffectState: rec('brl.getBrlJobSideEffectState', { found: true, fencedOut: false, ga4Sent: false, ga4Skipped: false, legacyLicenseSent: false, legacyLicenseSkipped: false }),
      markBrlSideEffects: rec('brl.markBrlSideEffects', { saved: true, fencedOut: false }),
      saveBrlJobOutcome: rec('brl.saveBrlJobOutcome', { saved: true, fencedOut: false }),
      mirrorLegacyBrlOrderSummary: rec('brl.mirrorLegacyBrlOrderSummary', undefined),
      claimDueBrlJobsForReconcile: rec('brl.claimDueBrlJobsForReconcile', [{ orderId: 'brl:o1' }])
    },
    usdStore: {
      claimJobForWebhook: rec('usd.claimJobForWebhook', { action: 'fresh', job: { orderId: 'o2' } }),
      checkpointAreasState: rec('usd.checkpointAreasState', { saved: true, fencedOut: false }),
      saveJobOutcome: rec('usd.saveJobOutcome', { saved: true, fencedOut: false }),
      mirrorLegacyOrderSummary: rec('usd.mirrorLegacyOrderSummary', undefined),
      claimDueJobsForReconcile: rec('usd.claimDueJobsForReconcile', [{ orderId: 'o2' }])
    },
    rateLimitModule: {
      consumeRateLimit: rec('rl.consumeRateLimit', { allowed: true, count: 1, retryAfterSeconds: 600 })
    },
    nextDueModule: {
      nextBrlDeliveryDue: rec('nd.nextBrlDeliveryDue', 12345),
      nextUsdDeliveryDue: rec('nd.nextUsdDeliveryDue', 67890)
    }
  };
}

test('idempotency store persistente: modo 0600/0700, replay após restart, conflict, abort, interrupted_uncertain e compactação atômica', (t) => {
  const root = makeTempDir(t);
  const stateDir = path.join(root, 'nested-state');
  const filePath = path.join(stateDir, 'rpc-idempotency.ndjson');
  let nowMs = 1_000_000;

  const store1 = createPersistentRpcIdempotencyStore({
    filePath,
    maxEntries: 3,
    maxEntryBytes: 128,
    maxTotalBytes: 256,
    ttlMs: 60_000,
    now: () => nowMs
  });
  const dirMode = fs.statSync(stateDir).mode & 0o777;
  const fileMode = fs.statSync(filePath).mode & 0o777;
  assert.equal(dirMode, 0o700);
  assert.equal(fileMode, 0o600);

  const meta1 = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: 'a'.repeat(64) };
  const meta2 = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: 'b'.repeat(64) };
  const metaCrash = { keyId: 'k1', op: 'webhook.brl.claim', epoch: 2, market: 'brl', paramsHash: 'c'.repeat(64) };

  assert.equal(store1.begin('req-1', meta1).status, 'new');
  assert.equal(store1.complete('req-1', meta1, { status: 200, bodyJson: '{"ok":true,"r":1}' }), true);
  assert.equal(store1.begin('req-abort', meta2).status, 'new');
  assert.equal(store1.abort('req-abort', { ...meta2, keyId: 'wrong' }), false);
  assert.equal(store1.abort('req-abort', meta2), true);

  // Simula crash enquanto req-crash estava in_flight (sem complete nem abort)
  assert.equal(store1.begin('req-crash', metaCrash).status, 'new');
  store1.close();

  // Restart do daemon carrega o NDJSON
  const store2 = createPersistentRpcIdempotencyStore({
    filePath,
    maxEntries: 3,
    maxEntryBytes: 128,
    maxTotalBytes: 256,
    ttlMs: 60_000,
    now: () => nowMs
  });
  try {
    const replay = store2.begin('req-1', meta1);
    assert.equal(replay.status, 'replay');
    assert.equal(replay.entry.status, 200);
    assert.equal(replay.entry.bodyJson, '{"ok":true,"r":1}');
    assert.equal(store2.begin('req-1', { ...meta1, paramsHash: 'd'.repeat(64) }).status, 'conflict');

    // req-abort não impede nova execução após restart
    assert.equal(store2.begin('req-abort', meta2).status, 'new');
    assert.equal(store2.abort('req-abort', meta2), true);

    // req-crash virou interrupted_uncertain -> nunca reexecuta automaticamente
    const crashed = store2.begin('req-crash', metaCrash);
    assert.equal(crashed.status, 'replay');
    assert.equal(crashed.entry.status, 'interrupted_uncertain');
    assert.equal(crashed.entry.oversized, true);
    assert.equal(crashed.entry.bodyJson, null);

    // Dispara compactação (> maxEntries * 2 = 6 registros)
    nowMs += 1000;
    for (let i = 0; i < 6; i += 1) {
      const m = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: String(i).repeat(64).slice(0, 64) };
      const b = store2.begin(`req-c-${i}`, m);
      if (b.status === 'new') {
        store2.complete(`req-c-${i}`, m, { status: 200, bodyJson: `{"i":${i}}` });
      }
    }
    const leftovers = fs.readdirSync(stateDir).filter((name) => name.includes('.tmp'));
    assert.deepEqual(leftovers, []);

    // Oversized explícito mantém bodyJson null e oversized true
    const mOver = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: 'e'.repeat(64) };
    assert.equal(store2.begin('req-over', mOver).status, 'new');
    assert.equal(store2.complete('req-over', mOver, { status: 500, bodyJson: '{"ok":false}', oversized: true }), true);
    const overReplay = store2.begin('req-over', mOver);
    assert.equal(overReplay.status, 'replay');
    assert.equal(overReplay.entry.oversized, true);
    assert.equal(overReplay.entry.bodyJson, null);
    assert.equal(store2.size() <= 3, true);
    assert.equal(store2.totalBytes() <= 256, true);
  } finally {
    store2.close();
  }
});

test('idempotency store persistente recusa symlink e arquivo corrompido', (t) => {
  const root = makeTempDir(t);
  const realFile = path.join(root, 'real.ndjson');
  const linkFile = path.join(root, 'link.ndjson');
  fs.writeFileSync(realFile, '', { mode: 0o600 });
  fs.symlinkSync(realFile, linkFile);
  assert.throws(() => createPersistentRpcIdempotencyStore({ filePath: linkFile }));

  const badFile = path.join(root, 'bad.ndjson');
  fs.writeFileSync(badFile, '{broken-json\n', { mode: 0o600 });
  assert.throws(() => createPersistentRpcIdempotencyStore({ filePath: badFile }));
});

test('createPgRpcIdempotencyStore persiste apenas em oracle_rpc_idempotency', async () => {
  const { sql, ddl } = makeFakePgIdempotencySql();
  await ensureRpcIdempotencySchema(sql);
  assert.equal(ddl.some((q) => q.includes('oracle_rpc_idempotency')), true);
  for (const domainTable of ['cart_checkouts', 'cakto_webhook_orders', 'cakto_buyer_directory', 'checkout_rate_limits', 'brl_delivery_jobs', 'usd_delivery_jobs']) {
    assert.equal(ddl.some((q) => q.includes(domainTable)), false);
  }

  let nowMs = 2_000_000;
  const store = createPgRpcIdempotencyStore(sql, { maxEntryBytes: 32, ttlMs: 10_000, now: () => nowMs });
  const meta = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: 'a'.repeat(64) };
  assert.equal((await store.begin('pg-1', meta)).status, 'new');
  assert.equal((await store.begin('pg-1', meta)).status, 'in_flight');
  assert.equal((await store.begin('pg-1', { ...meta, keyId: 'k2' })).status, 'conflict');
  assert.equal(await store.complete('pg-1', meta, { status: 200, bodyJson: '{"ok":true}' }), true);
  const replay = await store.begin('pg-1', meta);
  assert.equal(replay.status, 'replay');
  assert.equal(replay.entry.bodyJson, '{"ok":true}');
  assert.equal(await store.size(), 1);
  assert.equal(await store.totalBytes(), Buffer.byteLength('{"ok":true}', 'utf8'));

  // Abort e oversized
  assert.equal((await store.begin('pg-2', meta)).status, 'new');
  assert.equal(await store.abort('pg-2', meta), true);
  assert.equal((await store.begin('pg-3', meta)).status, 'new');
  assert.equal(await store.complete('pg-3', meta, { status: 200, bodyJson: '{"x":"' + 'z'.repeat(80) + '"}' }), true);
  const over = await store.begin('pg-3', meta);
  assert.equal(over.entry.oversized, true);
  assert.equal(over.entry.bodyJson, null);
  await store.close();
});

test('createOracleRpcHandlers cobre todas as 26 ops, valida params, grava journal criptografado e falha fechado', async (t) => {
  const root = makeTempDir(t);
  const journalPath = path.join(root, 'journal.ndjson');
  const journalStore = createFileJournalStore(journalPath);
  const fakeSql = async () => [];
  const deps = makeMockDeps();
  const logs = [];

  assert.throws(() => createOracleRpcHandlers({ sql: null }));
  assert.throws(() => createOracleRpcHandlers({ sql: fakeSql, requireJournal: true }));
  assert.throws(() => createOracleRpcHandlers({ sql: fakeSql, journalStore }));

  const handlers = createOracleRpcHandlers({
    sql: fakeSql,
    journalStore,
    journalKey: JOURNAL_KEY,
    journalKeyId: 'k1',
    requireJournal: true,
    ...deps,
    logger: (entry) => logs.push(entry),
    now: () => 1_700_000_000_000
  });

  // Exatamente as 26 operações da allowlist
  assert.deepEqual(Object.keys(handlers).sort(), [...RPC_OP_ALLOWLIST].sort());

  const invocations = [
    ['health.ping', 'shared', {}],
    ['cart.find', 'brl', { cartKey: 'ck1', priceCents: 1000 }],
    ['cart.save', 'brl', { cartKey: 'ck1', priceCents: 1000, caktoProductId: 'p1', caktoOfferId: 'of1', checkoutUrl: 'https://pay.example.invalid/c1', itemIds: ['ir-1'] }],
    ['rateLimit.consume', 'shared', { bucket: 'checkout', ip: '198.51.100.1', windowSeconds: 600, maxRequests: 15 }],
    ['webhook.brl.resolveOffer', 'brl', { caktoOfferId: 'of1' }],
    ['webhook.brl.resolveProduct', 'brl', { caktoProductId: 'p1' }],
    ['webhook.brl.claim', 'brl', { orderId: 'brl:o1', rawOrderId: 'o1', customerEmail: 'buyer@example.invalid', caktoProductId: 'p1', itemIds: ['ir-1'], areas: [{ irId: 'ir-1', memberAreaId: 'm1' }] }],
    ['webhook.brl.checkpoint', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID, areasState: [{ irId: 'ir-1', status: 'invited_pending' }] }],
    ['webhook.brl.markPaid', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID }],
    ['webhook.brl.updateEmail', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID, customerEmail: 'new@example.invalid' }],
    ['webhook.brl.getSideEffects', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID }],
    ['webhook.brl.markSideEffects', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID, ga4Sent: true, ga4Skipped: false, legacyLicenseSent: true, legacyLicenseSkipped: false }],
    ['webhook.brl.saveOutcome', 'brl', { orderId: 'brl:o1', leaseToken: VALID_UUID, areasState: [], overallStatus: 'enrolled_v3', attemptCount: 1, pollCount: 0 }],
    ['webhook.brl.mirrorLegacy', 'brl', { rawOrderId: 'o1', customerEmail: 'buyer@example.invalid', caktoProductId: 'p1', itemIds: ['ir-1'], outcome: { overallStatus: 'enrolled_v3', attemptCount: 1, pollCount: 0 }, ga4Sent: true }],
    ['webhook.brl.legacyClaim', 'brl', { orderId: 'o1', customerEmail: 'buyer@example.invalid', caktoProductId: 'p1', itemIds: ['ir-1'] }],
    ['webhook.brl.legacyMarkResult', 'brl', { orderId: 'o1', enrollmentStatus: { status: 'enrolled_v3' }, ga4Sent: true }],
    ['webhook.brl.buyerUpsert', 'brl', { orderId: 'o1', customerEmail: 'buyer@example.invalid', customerPhone: '5511999999999', phoneLast8: '99999999', customerName: 'Buyer', productName: 'Pack', orderStatus: 'paid' }],
    ['webhook.brl.claimDue', 'brl', { limit: 5, leaseSeconds: 90 }],
    ['webhook.brl.nextDue', 'brl', {}],
    ['webhook.usd.resolveOffer', 'usd', { caktoOfferId: 'of-usd' }],
    ['webhook.usd.claim', 'usd', { orderId: 'o2', customerEmail: 'usd@example.invalid', caktoProductId: 'p2', itemIds: ['ir-u1'], areas: [{ irId: 'ir-u1', memberAreaId: 'mu1' }] }],
    ['webhook.usd.checkpoint', 'usd', { orderId: 'o2', leaseToken: VALID_UUID, areasState: [{ irId: 'ir-u1', status: 'enrolled_active' }] }],
    ['webhook.usd.saveOutcome', 'usd', { orderId: 'o2', leaseToken: VALID_UUID, areasState: [], overallStatus: 'enrolled_v3', attemptCount: 1, pollCount: 0 }],
    ['webhook.usd.mirrorLegacy', 'usd', { orderId: 'o2', customerEmail: 'usd@example.invalid', caktoProductId: 'p2', itemIds: ['ir-u1'], outcome: { overallStatus: 'enrolled_v3', attemptCount: 1, pollCount: 0 } }],
    ['webhook.usd.claimDue', 'usd', { limit: 5, leaseSeconds: 90 }],
    ['webhook.usd.nextDue', 'usd', {}]
  ];

  assert.equal(invocations.length, 26);
  for (let i = 0; i < invocations.length; i += 1) {
    const [op, market, params] = invocations[i];
    const res = await handlers[op]({ op, requestId: `r-${i}`, epoch: 2, market, params });
    assert.notEqual(res, undefined);
  }

  const entries = await journalStore.listEntries();
  const verified = verifyAndDecryptJournal({ entries, keysById: { k1: JOURNAL_KEY } });
  assert.equal(verified.ok, true);

  // Exatamente 15 mutações com journal (rateLimit.consume NÃO entra!)
  const journalOps = verified.records.map((r) => r.idempotencyKey);
  assert.equal(verified.records.some((r) => r.idempotencyKey.startsWith('rateLimit.consume:')), false);
  assert.equal(verified.records.length, 15);
  assert.ok(journalOps.includes('cart.save:r-2'));
  assert.ok(journalOps.includes('webhook.brl.claim:r-6'));
  assert.ok(journalOps.includes('webhook.brl.checkpoint:r-7'));
  assert.ok(journalOps.includes('webhook.brl.markPaid:r-8'));
  assert.ok(journalOps.includes('webhook.brl.updateEmail:r-9'));
  assert.ok(journalOps.includes('webhook.brl.markSideEffects:r-11'));
  assert.ok(journalOps.includes('webhook.brl.saveOutcome:r-12'));
  assert.ok(journalOps.includes('webhook.brl.mirrorLegacy:r-13'));
  assert.ok(journalOps.includes('webhook.brl.legacyClaim:r-14'));
  assert.ok(journalOps.includes('webhook.brl.legacyMarkResult:r-15'));
  assert.ok(journalOps.includes('webhook.brl.buyerUpsert:r-16'));
  assert.ok(journalOps.includes('webhook.usd.claim:r-20'));
  assert.ok(journalOps.includes('webhook.usd.checkpoint:r-21'));
  assert.ok(journalOps.includes('webhook.usd.saveOutcome:r-22'));
  assert.ok(journalOps.includes('webhook.usd.mirrorLegacy:r-23'));

  // Verifica opTypes e phases
  const byOp = new Map(verified.records.map((r) => [r.idempotencyKey.split(':')[0], r]));
  assert.equal(byOp.get('cart.save').opType, 'cart_checkout_saved');
  assert.equal(byOp.get('webhook.brl.markPaid').payload.phase, 'mark_paid');
  assert.equal(byOp.get('webhook.brl.updateEmail').payload.phase, 'update_email');
  assert.equal(byOp.get('webhook.brl.mirrorLegacy').payload.phase, 'mirror_legacy');
  assert.equal(byOp.get('webhook.brl.legacyMarkResult').payload.phase, 'legacy_mark');
  assert.equal(byOp.get('webhook.brl.markSideEffects').opType, 'side_effect_recorded');
  assert.equal(byOp.get('webhook.brl.buyerUpsert').opType, 'buyer_directory_upsert');
  assert.equal(byOp.get('webhook.usd.mirrorLegacy').payload.phase, 'mirror_legacy');

  // Casos sem efeito não gravam journal (duplicate/in_progress/terminal/fencedOut/claimed=false)
  const noopDeps = makeMockDeps();
  noopDeps.brlStore.claimBrlJobForWebhook = async () => ({ action: 'duplicate', status: 'enrolled_v3' });
  noopDeps.brlStore.checkpointBrlAreasState = async () => ({ saved: false, fencedOut: true });
  noopDeps.brlStore.markBrlOrderVerifiedPaid = async () => ({ saved: false, fencedOut: true });
  noopDeps.brlStore.updateBrlJobCustomerEmail = async () => ({ saved: false, fencedOut: true });
  noopDeps.brlStore.markBrlSideEffects = async () => ({ saved: false, fencedOut: true });
  noopDeps.brlStore.saveBrlJobOutcome = async () => ({ saved: false, fencedOut: true });
  noopDeps.dbModule.claimWebhookOrder = async () => false;
  noopDeps.usdStore.claimJobForWebhook = async () => ({ action: 'in_progress', status: 'processing' });
  noopDeps.usdStore.checkpointAreasState = async () => ({ saved: false, fencedOut: true });
  noopDeps.usdStore.saveJobOutcome = async () => ({ saved: false, fencedOut: true });

  const noopJournalStore = createFileJournalStore(path.join(root, 'noop-journal.ndjson'));
  const noopHandlers = createOracleRpcHandlers({
    sql: fakeSql,
    journalStore: noopJournalStore,
    journalKey: JOURNAL_KEY,
    ...noopDeps
  });
  await noopHandlers['webhook.brl.claim']({ op: 'webhook.brl.claim', requestId: 'n1', epoch: 2, market: 'brl', params: { orderId: 'brl:1', rawOrderId: '1', customerEmail: 'a@b.c' } });
  await noopHandlers['webhook.brl.checkpoint']({ op: 'webhook.brl.checkpoint', requestId: 'n2', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: VALID_UUID, areasState: [] } });
  await noopHandlers['webhook.brl.markPaid']({ op: 'webhook.brl.markPaid', requestId: 'n3', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: VALID_UUID } });
  await noopHandlers['webhook.brl.updateEmail']({ op: 'webhook.brl.updateEmail', requestId: 'n4', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: VALID_UUID, customerEmail: 'a@b.c' } });
  await noopHandlers['webhook.brl.markSideEffects']({ op: 'webhook.brl.markSideEffects', requestId: 'n5', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: VALID_UUID, ga4Sent: true } });
  await noopHandlers['webhook.brl.saveOutcome']({ op: 'webhook.brl.saveOutcome', requestId: 'n6', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: VALID_UUID, areasState: [], overallStatus: 'failed', attemptCount: 1, pollCount: 0 } });
  await noopHandlers['webhook.brl.legacyClaim']({ op: 'webhook.brl.legacyClaim', requestId: 'n7', epoch: 2, market: 'brl', params: { orderId: '1', customerEmail: 'a@b.c' } });
  await noopHandlers['webhook.usd.claim']({ op: 'webhook.usd.claim', requestId: 'n8', epoch: 2, market: 'usd', params: { orderId: '2', customerEmail: 'a@b.c' } });
  await noopHandlers['webhook.usd.checkpoint']({ op: 'webhook.usd.checkpoint', requestId: 'n9', epoch: 2, market: 'usd', params: { orderId: '2', leaseToken: VALID_UUID, areasState: [] } });
  await noopHandlers['webhook.usd.saveOutcome']({ op: 'webhook.usd.saveOutcome', requestId: 'n10', epoch: 2, market: 'usd', params: { orderId: '2', leaseToken: VALID_UUID, areasState: [], overallStatus: 'failed', attemptCount: 1, pollCount: 0 } });
  assert.equal((await noopJournalStore.listEntries()).length, 0);

  // Validação estrita de params lança statusCode 400
  await assert.rejects(
    () => handlers['cart.find']({ op: 'cart.find', requestId: 'bad1', epoch: 2, market: 'brl', params: { cartKey: '', priceCents: -5 } }),
    (err) => err.statusCode === 400 && err.code === 'invalid_params'
  );
  await assert.rejects(
    () => handlers['webhook.brl.checkpoint']({ op: 'webhook.brl.checkpoint', requestId: 'bad2', epoch: 2, market: 'brl', params: { orderId: 'brl:1', leaseToken: 'not-a-uuid', areasState: [] } }),
    (err) => err.statusCode === 400 && err.code === 'invalid_params'
  );

  // Falha de journal é fail-closed e não vaza PII nos logs
  const brokenJournalStore = {
    async getHead() { throw new Error('disk_full_pii@example.invalid'); },
    async append() { throw new Error('disk_full_pii@example.invalid'); }
  };
  const failLogs = [];
  const failHandlers = createOracleRpcHandlers({
    sql: fakeSql,
    journalStore: brokenJournalStore,
    journalKey: JOURNAL_KEY,
    ...deps,
    logger: (e) => failLogs.push(e)
  });
  await assert.rejects(
    () => failHandlers['cart.save']({
      op: 'cart.save',
      requestId: 'jfail-1',
      epoch: 2,
      market: 'brl',
      params: { cartKey: 'ck1', priceCents: 1000, caktoProductId: 'p1', checkoutUrl: 'https://pay.example.invalid/x', itemIds: ['ir-1'] }
    }),
    (err) => err.code === 'journal_append_failed'
  );
  assert.equal(failLogs.length, 1);
  assert.deepEqual(failLogs[0], { event: 'journal_append_failed', op: 'cart.save', requestId: 'jfail-1', epoch: 2 });
  assert.equal(JSON.stringify(failLogs).includes('pii@example.invalid'), false);
});

test('servidor RPC: idempotência assíncrona, interrupted_uncertain 409, journal_append_failed oversized e statusCode/status opcional', async (t) => {
  const root = makeTempDir(t);
  const idemPath = path.join(root, 'idem.ndjson');

  // Pré-grava uma entrada in_flight para simular crash pré-restart
  const preStore = createPersistentRpcIdempotencyStore({ filePath: idemPath });
  const preParams = { cartKey: 'ck-crash', priceCents: 500 };
  const preMeta = { keyId: 'k1', op: 'cart.find', epoch: 2, market: 'brl', paramsHash: computeParamsHash(preParams) };
  preStore.begin('req-crashed', preMeta);
  preStore.close();

  // Wrapper assíncrono sobre o store persistente
  const backing = createPersistentRpcIdempotencyStore({ filePath: idemPath });
  const asyncCache = {
    begin: async (id, meta) => backing.begin(id, meta),
    complete: async (id, meta, val) => backing.complete(id, meta, val),
    abort: async (id, meta) => backing.abort(id, meta)
  };

  let journalFailCalls = 0;
  const server = createOracleRpcServer({
    keysById: { k1: RPC_SECRET },
    getOwnershipEpoch: async () => 2,
    idempotencyCache: asyncCache,
    handlers: {
      'cart.find': async () => ({ ok: true }),
      'cart.save': async () => {
        journalFailCalls += 1;
        const err = new Error('journal_append_failed');
        err.code = 'journal_append_failed';
        throw err;
      },
      'webhook.brl.markPaid': async () => {
        const err = new Error('fenced_out');
        err.code = 'fenced_out';
        err.statusCode = 409;
        throw err;
      },
      'webhook.brl.updateEmail': async () => ({ status: 503, error: 'backend_busy' })
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const client = createOracleRpcClient({
    baseUrl: `http://127.0.0.1:${port}`,
    keyId: 'k1',
    secret: RPC_SECRET,
    allowInsecureLoopbackForTest: true
  });

  try {
    // Entry in_flight pré-restart -> 409 request_interrupted_uncertain
    await assert.rejects(
      () => client.call({ op: 'cart.find', requestId: 'req-crashed', epoch: 2, market: 'brl', params: preParams }),
      (err) => err.status === 409 && err.message === 'rpc_request_interrupted_uncertain'
    );

    // journal_append_failed -> 500 com body exato e retry não reexecuta handler
    const rawBody = JSON.stringify({ op: 'cart.save', requestId: 'req-jfail', epoch: 2, market: 'brl', params: { x: 1 } });
    const ts = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const jfailRes = await fetch(`http://127.0.0.1:${port}/rpc/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tb-rpc-key-id': 'k1',
        'x-tb-rpc-timestamp': ts,
        'x-tb-rpc-nonce': nonce,
        'x-tb-rpc-signature': signRpcRequest({ secret: RPC_SECRET, timestamp: ts, nonce, rawBody })
      },
      body: rawBody
    });
    assert.equal(jfailRes.status, 500);
    assert.deepEqual(await jfailRes.json(), { ok: false, requestId: 'req-jfail', error: 'journal_append_failed' });
    await assert.rejects(
      () => client.call({ op: 'cart.save', requestId: 'req-jfail', epoch: 2, market: 'brl', params: { x: 1 } }),
      (err) => err.status === 409 && err.message === 'rpc_response_not_cached'
    );
    assert.equal(journalFailCalls, 1);

    // err.statusCode propagado (409)
    await assert.rejects(
      () => client.call({ op: 'webhook.brl.markPaid', requestId: 'req-409', epoch: 2, market: 'brl', params: {} }),
      (err) => err.status === 409 && err.message === 'rpc_fenced_out'
    );

    // status opcional retornado do handler (503)
    const raw503 = JSON.stringify({ op: 'webhook.brl.updateEmail', requestId: 'req-503', epoch: 2, market: 'brl', params: {} });
    const ts503 = String(Date.now());
    const n503 = crypto.randomBytes(16).toString('hex');
    const res503 = await fetch(`http://127.0.0.1:${port}/rpc/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tb-rpc-key-id': 'k1',
        'x-tb-rpc-timestamp': ts503,
        'x-tb-rpc-nonce': n503,
        'x-tb-rpc-signature': signRpcRequest({ secret: RPC_SECRET, timestamp: ts503, nonce: n503, rawBody: raw503 })
      },
      body: raw503
    });
    assert.equal(res503.status, 503);
    assert.deepEqual(await res503.json(), { ok: false, requestId: 'req-503', error: 'backend_busy' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    backing.close();
  }
});

test('oracle-rpc-daemon: buildDaemonConfig e createDaemonRuntime (epoch file + blobs)', async (t) => {
  const root = makeTempDir(t);
  const epochFile = path.join(root, 'epoch.json');
  const stateDir = path.join(root, 'daemon-state');

  const baseEnv = {
    TB_ORACLE_PG_URL: 'postgresql://app:pass@127.0.0.1:5432/tbbass',
    TB_ORACLE_RPC_KEYS_JSON: JSON.stringify({ k1: RPC_SECRET }),
    TB_JOURNAL_KEY_B64: JOURNAL_KEY_B64,
    TB_STATE_DIR: stateDir,
    TB_ORACLE_EPOCH_SOURCE: 'file',
    TB_OWNERSHIP_EPOCH_FILE: epochFile
  };

  const cfg = buildDaemonConfig(baseEnv);
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.journalKeyId, 'k1');
  assert.equal(cfg.epochSource, 'file');

  // Rejeita host não-loopback sem flag
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_ORACLE_RPC_HOST: '0.0.0.0' }));
  assert.equal(buildDaemonConfig({
    ...baseEnv,
    TB_ORACLE_RPC_HOST: '0.0.0.0',
    TB_ORACLE_RPC_ALLOW_NON_LOOPBACK: 'true'
  }).host, '0.0.0.0');

  // Falhas fechadas de env
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_ORACLE_PG_URL: 'postgresql://app:pass@remote.example.com/tbbass' }));
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_ORACLE_EPOCH_SOURCE: '' }));
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_ORACLE_EPOCH_SOURCE: 'invalid' }));
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_OWNERSHIP_EPOCH_FILE: '' }));
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_JOURNAL_KEY_B64: Buffer.from('short').toString('base64') }));
  assert.throws(() => buildDaemonConfig({ ...baseEnv, TB_ORACLE_RPC_KEYS_JSON: '{}' }));
  assert.equal(buildDaemonConfig({ ...baseEnv, TB_ORACLE_EPOCH_SOURCE: 'blobs', TB_OWNERSHIP_EPOCH_FILE: '', TB_NETLIFY_SITE_ID: 'fake-site', TB_NETLIFY_BLOBS_TOKEN: 'fake-token' }).epochSource, 'blobs');

  // Nunca vaza segredo na exceção
  try {
    buildDaemonConfig({ ...baseEnv, TB_ORACLE_EPOCH_SOURCE: '' });
  } catch (err) {
    assert.equal(err.message.includes(RPC_SECRET), false);
    assert.equal(err.message.includes(JOURNAL_KEY_B64), false);
  }

  // Runtime completo com epoch file: inactive/wrong backend -> 503; active oracle-local -> 200
  const events = [];
  const runtimeLogs = [];
  const runtime = await createDaemonRuntime(cfg, {
    port: 0,
    logger: (e) => runtimeLogs.push(e),
    getSqlClientFn: () => async () => [],
    closeSqlClientFn: async () => { events.push('sql_closed'); },
    ensureCartSchemaFn: async () => { events.push('cart_schema'); },
    ensureBrlDeliverySchemaFn: async () => { events.push('brl_schema'); },
    ensureUsdDeliverySchemaFn: async () => { events.push('usd_schema'); }
  });
  const started = await runtime.start();
  const client = createOracleRpcClient({
    baseUrl: `http://127.0.0.1:${started.port}`,
    keyId: 'k1',
    secret: RPC_SECRET,
    allowInsecureLoopbackForTest: true
  });
  try {
    assert.deepEqual(events, ['cart_schema', 'brl_schema', 'usd_schema']);
    fs.writeFileSync(epochFile, JSON.stringify({ version: 1, epoch: 5, status: 'switching', backend: 'oracle-local' }));
    await assert.rejects(
      () => client.call({ op: 'health.ping', requestId: 'd-1', epoch: 5, market: 'shared', params: {} }),
      (err) => err.status === 503
    );

    fs.writeFileSync(epochFile, JSON.stringify({ version: 1, epoch: 5, status: 'active', backend: 'neon' }));
    await assert.rejects(
      () => client.call({ op: 'health.ping', requestId: 'd-2', epoch: 5, market: 'shared', params: {} }),
      (err) => err.status === 503
    );

    fs.writeFileSync(epochFile, JSON.stringify({ version: 1, epoch: 5, status: 'active', backend: 'oracle-local' }));
    const ok = await client.call({ op: 'health.ping', requestId: 'd-3', epoch: 5, market: 'shared', params: {} });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.result, { ok: true, backend: 'oracle-local' });
  } finally {
    await runtime.stop();
  }
  assert.ok(events.includes('sql_closed'));

  // Runtime com epochSource: 'blobs'
  const blobsCfg = buildDaemonConfig({
    ...baseEnv,
    TB_STATE_DIR: path.join(root, 'daemon-state-blobs'),
    TB_ORACLE_EPOCH_SOURCE: 'blobs',
    TB_NETLIFY_SITE_ID: 'fake-site', TB_NETLIFY_BLOBS_TOKEN: 'fake-token'
  });
  const blobsRuntime = await createDaemonRuntime(blobsCfg, {
    port: 0,
    getSqlClientFn: () => async () => [],
    closeSqlClientFn: async () => {},
    ensureCartSchemaFn: async () => {},
    ensureBrlDeliverySchemaFn: async () => {},
    ensureUsdDeliverySchemaFn: async () => {},
    getExternalBlobStoreFn: async () => ({ getWithMetadata: async () => null, setJSON: async () => ({ modified: true }) }),
    createBlobOwnershipStoreFn: () => ({ mock: true }),
    readOwnershipStateFn: async () => ({ state: { version: 1, epoch: 7, status: 'active', backend: 'oracle-local' }, etag: 'e1' })
  });
  assert.equal(await blobsRuntime.getOwnershipEpoch(), 7);
  await blobsRuntime.stop();
});

test('templates de deploy Oracle existem com hardening e lowmem sem segredos', () => {
  const svc = fs.readFileSync(path.join(REPO_ROOT, 'deploy/oracle/tb-oracle-rpc.service'), 'utf8');
  assert.ok(svc.includes('NODE_OPTIONS=--max-old-space-size=64'));
  assert.ok(svc.includes('MemoryHigh=96M'));
  assert.ok(svc.includes('MemoryMax=140M'));
  assert.ok(svc.includes('StateDirectory=tb-oracle-rpc'));
  assert.ok(svc.includes('StateDirectoryMode=0700'));
  assert.ok(svc.includes('NoNewPrivileges=true'));
  assert.ok(svc.includes('ProtectSystem=strict'));
  assert.ok(svc.includes('PrivateTmp=true'));
  assert.ok(svc.includes('EnvironmentFile=/etc/tb-oracle-rpc.env'));
  assert.ok(svc.includes('Restart=on-failure'));

  const caddy = fs.readFileSync(path.join(REPO_ROOT, 'deploy/oracle/Caddyfile.example'), 'utf8');
  assert.ok(caddy.includes('tls1.3'));
  assert.ok(caddy.includes('max_size 64KiB'));
  assert.ok(caddy.includes('/rpc/v1'));
  assert.ok(caddy.includes('/healthz'));
  assert.ok(caddy.includes('127.0.0.1:8787'));
  assert.ok(caddy.includes('404'));

  const pgConf = fs.readFileSync(path.join(REPO_ROOT, 'deploy/oracle/99-tbbass-lowmem.conf'), 'utf8');
  assert.ok(pgConf.includes("listen_addresses = '127.0.0.1'"));
  assert.ok(pgConf.includes('max_connections = 15'));
  assert.ok(pgConf.includes('shared_buffers = 64MB'));
  assert.ok(pgConf.includes('work_mem = 2MB'));
  assert.ok(pgConf.includes('wal_level = replica'));
  assert.ok(pgConf.includes('wal_compression = lz4'));
  assert.ok(pgConf.includes('archive_mode = off'));
  assert.ok(pgConf.includes('archive_timeout = 900'));
  assert.ok(pgConf.includes('log_parameter_max_length = 0'));
});

test('Final Polish A: lock órfão, linha truncada final, criptografia AES-256-GCM de PII/leaseToken, epoch file >4KB e epochSource blobs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-polish-a-'));
  try {
    const idemPath = path.join(tmpDir, 'rpc-idempotency.ndjson');
    const lockPath = `${idemPath}.lock`;
    const encKey = crypto.randomBytes(32);

    // Encontra PID morto deterministicamente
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

    fs.writeFileSync(lockPath, `${deadPid}\n`, { mode: 0o600 });
    const store1 = createPersistentRpcIdempotencyStore({
      filePath: idemPath,
      encryptionKey: encKey,
      encryptionKeyId: 'k1'
    });
    const meta = { keyId: 'netlify-v1', op: 'webhook.brl.claim', epoch: 1, market: 'brl', paramsHash: 'a'.repeat(64) };
    assert.equal(store1.begin('req-enc-1', meta).status, 'new');
    const sensitiveBody = JSON.stringify({
      ok: true,
      requestId: 'req-enc-1',
      result: { customerEmail: 'pii-secret@example.invalid', leaseToken: 'lease-super-secret-123' }
    });
    assert.equal(store1.complete('req-enc-1', meta, { status: 200, bodyJson: sensitiveBody }), true);
    store1.close();

    // Em disco NÃO pode conter PII nem leaseToken em texto claro
    const rawDisk = fs.readFileSync(idemPath, 'utf8');
    assert.doesNotMatch(rawDisk, /pii-secret@example\.invalid|lease-super-secret-123/);

    // Simula crash mid-write deixando linha truncada no final
    fs.appendFileSync(idemPath, '{"t":"complete","requestId":"trunc', 'utf8');

    const store2 = createPersistentRpcIdempotencyStore({
      filePath: idemPath,
      encryptionKey: encKey,
      encryptionKeyId: 'k1'
    });
    const replayed = store2.begin('req-enc-1', meta);
    assert.equal(replayed.status, 'replay');
    assert.equal(replayed.entry.bodyJson, sensitiveBody);
    store2.close();

    // Chave errada falha fechado
    assert.throws(() => createPersistentRpcIdempotencyStore({
      filePath: idemPath,
      encryptionKey: crypto.randomBytes(32),
      encryptionKeyId: 'k1'
    }));

    // readEpochFromFile recusa >4096 bytes e MAX_SAFE_INTEGER
    const bigEpoch = path.join(tmpDir, 'big-epoch.json');
    fs.writeFileSync(bigEpoch, ' '.repeat(5000) + '{"version":1,"epoch":1,"status":"active","backend":"oracle-local"}');
    assert.equal(readEpochFromFile(bigEpoch), null);
    const maxEpoch = path.join(tmpDir, 'max-epoch.json');
    fs.writeFileSync(maxEpoch, JSON.stringify({ version: 1, epoch: Number.MAX_SAFE_INTEGER, status: 'active', backend: 'oracle-local' }));
    assert.equal(readEpochFromFile(maxEpoch), null);

    // epochSource='blobs' loga errCode sanitizado em falha
    const logs = [];
    const cfg = buildDaemonConfig({
      TB_ORACLE_PG_URL: 'postgresql://app:fake@127.0.0.1:5432/tb',
      TB_ORACLE_RPC_KEYS_JSON: JSON.stringify({ 'netlify-v1': 'x'.repeat(32) }),
      TB_JOURNAL_KEY_B64: encKey.toString('base64'),
      TB_STATE_DIR: path.join(tmpDir, 'daemon-state'),
      TB_ORACLE_EPOCH_SOURCE: 'blobs',
      TB_NETLIFY_SITE_ID: 'site-1',
      TB_NETLIFY_BLOBS_TOKEN: 'tok-1'
    });
    assert.equal(cfg.netlifySiteId, 'site-1');
    const rt = await createDaemonRuntime(cfg, {
      getSqlClientFn: () => (async () => []),
      ensureCartSchemaFn: async () => {},
      ensureBrlDeliverySchemaFn: async () => {},
      ensureUsdDeliverySchemaFn: async () => {},
      closeSqlClientFn: async () => {},
      getExternalBlobStoreFn: async () => ({ getWithMetadata: async () => null, setJSON: async () => ({ modified: true }) }),
      createBlobOwnershipStoreFn: () => ({}),
      readOwnershipStateFn: async () => { throw Object.assign(new Error('secret token leak'), { code: 'ECONNRESET' }); },
      logger: (e) => logs.push(e)
    });
    assert.equal(await rt.getOwnershipEpoch(), null);
    assert.ok(logs.some((e) => e.event === 'ownership_epoch_read_failed' && e.errCode === 'ECONNRESET'));
    await rt.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
