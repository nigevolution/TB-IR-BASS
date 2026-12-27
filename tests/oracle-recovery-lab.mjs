import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import * as db from '../netlify/functions/lib/db.mjs';
import * as rateLimit from '../netlify/functions/lib/rate-limit.mjs';
import * as brl from '../netlify/functions/lib/brl-delivery-store.mjs';
import * as usd from '../netlify/functions/lib/usd-delivery-store.mjs';
import { makeTaggedPgSql } from '../netlify/functions/lib/oracle-local-sql.mjs';
import {
  SIX_CORE_TABLES,
  computeSixTablesFingerprint,
  verifyNextvalNoCollision,
  encryptBackupBytes,
  decryptBackupBytes
} from '../netlify/functions/lib/backup-verifier.mjs';
import {
  parseJournalKey,
  appendJournalEntry,
  verifyAndDecryptJournal,
  createFileJournalStore,
  evaluateJournalRpo
} from '../netlify/functions/lib/encrypted-journal.mjs';
import {
  beginNeonFailover,
  completeNeonFailover,
  beginOracleFailback,
  completeOracleFailback,
  acquireDeliveryOperation,
  releaseDeliveryOperation,
  markOperationUncertain
} from '../netlify/functions/lib/ownership-controller.mjs';

if (process.env.PGDATABASE !== 'tbbass_recovery_lab' || process.env.PGHOST !== '127.0.0.1') {
  throw new Error('only synthetic laboratory allowed');
}

const pool = new pg.Pool({ max: 4, connectionTimeoutMillis: 4000, statement_timeout: 10000 });
const sql = makeTaggedPgSql(pool);

const makeArgs = (market, kind) => ({
  orderId: `${market}:fake-${kind}`,
  rawOrderId: `fake-${kind}`,
  customerEmail: `${market}-${kind}@example.invalid`,
  caktoProductId: `fake-${market}`,
  itemIds: ['test-ir'],
  areas: [{ irId: 'test-ir', memberAreaId: 'test-area' }],
  checkLegacy: false,
  orderVerifiedPaid: true
});

function loadSnapshotArg(arg) {
  if (!arg) throw new Error('snapshot argument required for recover');
  const raw = fs.existsSync(arg) ? fs.readFileSync(arg, 'utf8') : arg;
  return JSON.parse(raw);
}

function resolveSeedLabKey(stateDir) {
  if (process.env.LAB_BACKUP_KEY_B64) {
    return { key: parseJournalKey(process.env.LAB_BACKUP_KEY_B64), keySource: 'env', keyPath: null };
  }
  const key = crypto.randomBytes(32);
  const keyPath = path.join(stateDir, 'lab-key.b64');
  fs.writeFileSync(keyPath, key.toString('base64'), { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return { key, keySource: 'file', keyPath };
}

function resolveRecoverLabKey(before) {
  if (before.keySource === 'env') {
    if (!process.env.LAB_BACKUP_KEY_B64) {
      throw new Error('LAB_BACKUP_KEY_B64 required to recover env-keyed lab artifacts');
    }
    return parseJournalKey(process.env.LAB_BACKUP_KEY_B64);
  }
  if (!before.keyPath || !fs.existsSync(before.keyPath)) {
    throw new Error('ephemeral lab key file missing for recover');
  }
  const mode = fs.statSync(before.keyPath).mode & 0o077;
  if (mode !== 0) {
    throw new Error('ephemeral lab key file permissions must be 0600');
  }
  return parseJournalKey(fs.readFileSync(before.keyPath, 'utf8').trim());
}

async function seedAllSixTables() {
  await db.ensureCartSchema(sql);
  await brl.ensureBrlDeliverySchema(sql);
  await usd.ensureUsdDeliverySchema(sql);

  const pastIso = new Date(Date.now() - 1000).toISOString();

  // 1. cart_checkouts + 4. checkout_rate_limits (BRL e USD)
  for (const [market, priceCents] of [['brl', 123], ['usd', 456]]) {
    await db.saveCachedCheckout(sql, {
      cartKey: `lab-${market}`,
      priceCents,
      caktoProductId: `fake-${market}`,
      caktoOfferId: `fake-offer-${market}`,
      checkoutUrl: `https://example.invalid/${market}`,
      itemIds: ['test-ir']
    });
    await rateLimit.consumeRateLimit(sql, {
      bucket: `checkout-${market}`,
      ip: market === 'brl' ? '192.0.2.10' : '192.0.2.20',
      windowSeconds: 600,
      maxRequests: 15
    });
  }

  // 2. cakto_webhook_orders (legado BRL)
  const legacyClaimed = await db.claimWebhookOrder(sql, {
    orderId: 'legacy-brl-1',
    customerEmail: 'legacy-brl@example.invalid',
    caktoProductId: 'fake-brl',
    itemIds: ['test-ir']
  });
  assert.equal(legacyClaimed, true);
  await db.markWebhookOrderResult(sql, 'legacy-brl-1', {
    enrollmentStatus: { status: 'enrolled_v3', enrolledAreas: ['test-area'] },
    ga4Sent: true
  });

  // 3. cakto_buyer_directory (BRL fictício com telefone/last8)
  await db.upsertBuyerDirectoryRecord(sql, {
    orderId: 'fake-done',
    customerEmail: 'brl-done@example.invalid',
    customerPhone: '5511900001234',
    phoneLast8: '00001234',
    customerName: 'Lab Buyer',
    productName: 'Test IR Pack',
    orderStatus: 'paid'
  });

  // 5. brl_delivery_jobs (done + pending + enrolled_v3 com side effect pendente e ga4_skipped)
  for (const kind of ['done', 'pending', 'sidefx']) {
    const args = makeArgs('brl', kind);
    const { job, action } = await brl.claimBrlJobForWebhook(sql, args);
    assert.equal(action, 'fresh');
    const outcome = kind === 'done'
      ? { overallStatus: 'enrolled_v3', ga4Sent: true, legacyLicenseSent: true, nextRetryAt: null }
      : kind === 'pending'
        ? { overallStatus: 'pending_retry', ga4Sent: false, legacyLicenseSent: false, nextRetryAt: pastIso }
        : {
          overallStatus: 'enrolled_v3',
          ga4Sent: false,
          ga4Skipped: true,
          legacyLicenseSent: false,
          legacyLicenseSkipped: false,
          sideEffectsAttempts: 1,
          sideEffectsNextRetryAt: pastIso,
          nextRetryAt: null
        };
    const saved = await brl.saveBrlJobOutcome(sql, {
      orderId: args.orderId,
      leaseToken: job.leaseToken,
      areasState: job.areasState,
      attemptCount: 1,
      pollCount: 0,
      ...outcome
    });
    assert.equal(saved.saved, true);
    await brl.mirrorLegacyBrlOrderSummary(sql, {
      rawOrderId: args.rawOrderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      outcome: { ...outcome, areasState: job.areasState, attemptCount: 1, pollCount: 0, summary: {} },
      ga4Sent: Boolean(outcome.ga4Sent)
    });
  }

  // 6. usd_delivery_jobs (done + pending)
  for (const kind of ['done', 'pending']) {
    const args = makeArgs('usd', kind);
    const { job, action } = await usd.claimJobForWebhook(sql, args);
    assert.equal(action, 'fresh');
    const outcome = {
      overallStatus: kind === 'done' ? 'enrolled_v3' : 'pending_retry',
      nextRetryAt: kind === 'pending' ? pastIso : null
    };
    const saved = await usd.saveJobOutcome(sql, {
      orderId: args.orderId,
      leaseToken: job.leaseToken,
      areasState: job.areasState,
      attemptCount: 1,
      pollCount: 0,
      ...outcome
    });
    assert.equal(saved.saved, true);
    await usd.mirrorLegacyOrderSummary(sql, {
      orderId: args.orderId,
      customerEmail: args.customerEmail,
      caktoProductId: args.caktoProductId,
      itemIds: args.itemIds,
      outcome: { ...outcome, areasState: job.areasState, attemptCount: 1, pollCount: 0, summary: {} }
    });
  }
}

async function runSeed() {
  await seedAllSixTables();
  const fp = await computeSixTablesFingerprint(pool, { requireAllPopulated: true });
  for (const table of SIX_CORE_TABLES) {
    assert.ok(fp.counts[table] > 0, `expected table populated: ${table}`);
  }

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-recovery-lab-'));
  fs.chmodSync(stateDir, 0o700);
  const { key: journalKey, keySource, keyPath } = resolveSeedLabKey(stateDir);
  const journalPath = path.join(stateDir, 'journal', 'journal.ndjson');
  const jStore = createFileJournalStore(journalPath);
  const now = Date.now();
  await appendJournalEntry({
    store: jStore, key: journalKey, keyId: 'lab-k1', epoch: 1, market: 'shared',
    opType: 'checkpoint_marker', idempotencyKey: 'seed-checkpoint-1',
    payload: { combinedDigest: fp.combinedDigest, counts: fp.counts }, now
  });
  const jEntries = await jStore.listEntries();
  const verified = verifyAndDecryptJournal({ entries: jEntries, keysById: { 'lab-k1': journalKey } });
  assert.equal(verified.ok, true);

  const backupManifest = Buffer.from(JSON.stringify({
    combinedDigest: fp.combinedDigest,
    dataDigest: fp.dataDigest,
    schemaDigest: fp.schemaDigest,
    counts: fp.counts,
    createdAt: now
  }), 'utf8');
  const encryptedBackup = encryptBackupBytes(backupManifest, { key: journalKey, keyId: 'lab-b1' });
  const backupEnvelopePath = path.join(stateDir, 'backup-manifest.enc.json');
  fs.writeFileSync(backupEnvelopePath, encryptedBackup, { mode: 0o600 });
  fs.chmodSync(backupEnvelopePath, 0o600);
  const decrypted = decryptBackupBytes(fs.readFileSync(backupEnvelopePath), { keysById: { 'lab-b1': journalKey } });
  assert.deepEqual(decrypted, backupManifest);

  const snapshot = {
    dataDigest: fp.dataDigest,
    schemaDigest: fp.schemaDigest,
    combinedDigest: fp.combinedDigest,
    counts: fp.counts,
    sequences: fp.sequences,
    seededAt: now,
    journalLastHash: verified.lastHash,
    backupEnvelopePath,
    journalPath,
    keySource,
    keyPath
  };
  console.log(JSON.stringify(snapshot));
}

async function runOwnershipDrill(actualDigest, now) {
  let state = { version: 1, epoch: 1, status: 'active', backend: 'oracle-local', operations: {} };
  const failoverChecks = [
    { id: 'c1', status: 'unreachable', at: now - 65_000 },
    { id: 'c2', status: 'unreachable', at: now - 32_000 },
    { id: 'c3', status: 'unreachable', at: now }
  ];

  // Operação incerta bloqueia failover até reconciliação explícita.
  state = acquireDeliveryOperation(state, { id: 'op-brl-1', backend: 'oracle-local', market: 'brl', now: now - 1000 });
  state = markOperationUncertain(state, { id: 'op-brl-1', epoch: 1, reason: 'rpc_timeout', now });
  state = beginNeonFailover(state, { pending: true, checks: failoverChecks, now });
  assert.throws(() => completeNeonFailover(state, {
    epoch: 1, sourceFenced: true, restored: true, reconciled: true,
    checkpointDigest: actualDigest, now: now + 180_000
  }));
  console.log('PASS operação incerta bloqueou failover');

  // Liberação após reconciliação; falha sem restauração ainda bloqueada.
  state = releaseDeliveryOperation(state, { id: 'op-brl-1', epoch: 1, outcome: 'reconciled' });
  assert.throws(() => completeNeonFailover(state, {
    epoch: 1, sourceFenced: true, restored: false, reconciled: true,
    checkpointDigest: actualDigest, now: now + 180_000
  }));
  console.log('PASS reserva bloqueada sem restauração confirmada');

  const neonActive = completeNeonFailover(state, {
    epoch: 1, sourceFenced: true, restored: true, reconciled: true,
    checkpointDigest: actualDigest, now: now + 180_000
  });
  assert.equal(neonActive.backend, 'neon');
  assert.equal(neonActive.epoch, 2);
  console.log('PASS failover oracle-local -> neon simulado');

  // Failback simulado neon -> oracle-local.
  const fbNow = now + 300_000;
  const healthyChecks = [
    { id: 'h1', status: 'reachable', at: fbNow - 65_000 },
    { id: 'h2', status: 'reachable', at: fbNow - 32_000 },
    { id: 'h3', status: 'reachable', at: fbNow }
  ];
  const switchingBack = beginOracleFailback(neonActive, { checks: healthyChecks, oracleHealthy: true, now: fbNow });
  const oracleRestored = completeOracleFailback(switchingBack, {
    epoch: 2, sourceFenced: true, restored: true, reconciled: true,
    deltaSynced: true, checkpointDigest: actualDigest, now: fbNow + 120_000
  });
  assert.equal(oracleRestored.backend, 'oracle-local');
  assert.equal(oracleRestored.epoch, 3);
  console.log('PASS failback neon -> oracle-local simulado');
}

async function runRecover() {
  const before = loadSnapshotArg(process.argv[3]);
  const actual = await computeSixTablesFingerprint(pool, { requireAllPopulated: true });

  for (const table of SIX_CORE_TABLES) {
    assert.ok(actual.counts[table] > 0, `expected table populated: ${table}`);
    assert.equal(actual.counts[table], before.counts[table], `row count mismatch: ${table}`);
  }
  assert.equal(actual.dataDigest, before.dataDigest, 'dataDigest mismatch');
  assert.equal(actual.schemaDigest, before.schemaDigest, 'schemaDigest mismatch');
  assert.equal(actual.combinedDigest, before.combinedDigest, 'combinedDigest mismatch');
  assert.deepEqual(actual.sequences, before.sequences, 'sequences mismatch');
  console.log('PASS backup íntegro: seis tabelas, schema e sequences idênticos');

  // Validação do envelope cifrado AES-256-GCM e do journal cifrado gravados no seed.
  assert.ok(before.backupEnvelopePath && fs.existsSync(before.backupEnvelopePath), 'backup envelope file missing');
  assert.ok(before.journalPath && fs.existsSync(before.journalPath), 'journal file missing');
  assert.equal(fs.statSync(before.backupEnvelopePath).mode & 0o077, 0, 'backup envelope must be 0600');
  assert.equal(fs.statSync(before.journalPath).mode & 0o077, 0, 'journal file must be 0600');

  const labKey = resolveRecoverLabKey(before);
  const plain = decryptBackupBytes(fs.readFileSync(before.backupEnvelopePath), {
    keysById: { 'lab-b1': labKey }
  });
  const manifest = JSON.parse(plain.toString('utf8'));
  assert.equal(manifest.combinedDigest, actual.combinedDigest);
  assert.equal(manifest.dataDigest, actual.dataDigest);
  assert.equal(manifest.schemaDigest, actual.schemaDigest);
  assert.deepEqual(manifest.counts, actual.counts);
  console.log('PASS envelope de backup cifrado AES-256-GCM lido, decifrado e verificado');

  const jStore = createFileJournalStore(before.journalPath);
  const jEntries = await jStore.listEntries();
  const verifiedJournal = verifyAndDecryptJournal({ entries: jEntries, keysById: { 'lab-k1': labKey } });
  assert.equal(verifiedJournal.ok, true);
  assert.equal(verifiedJournal.lastHash, before.journalLastHash);
  const checkpoint = verifiedJournal.records.find((r) => r.opType === 'checkpoint_marker');
  assert.ok(checkpoint, 'seed checkpoint_marker missing from journal');
  assert.equal(checkpoint.payload.combinedDigest, actual.combinedDigest);
  assert.deepEqual(checkpoint.payload.counts, actual.counts);
  console.log('PASS journal cifrado em arquivo lido, decifrado e verificado');

  // RPO > 0 sempre exige preflight somente leitura na retomada.
  const now = Date.now();
  const rpo = evaluateJournalRpo({
    lastSnapshotAt: before.seededAt || now - 60_000,
    lastJournalSyncedAt: Math.max(0, now - 10_000),
    now,
    maxRpoMs: 300_000
  });
  assert.equal(rpo.forcePreflightOnRecovery, true);
  console.log('PASS forcePreflight obrigatório na recuperação com RPO > 0');

  await runOwnershipDrill(actual.combinedDigest, now);

  // INSERT pós-restore sem colisão de nextval (transação revertida para preservar evidência).
  const seqCheck = await verifyNextvalNoCollision(pool, {
    table: 'cart_checkouts',
    idColumn: 'id',
    smokeInsertFn: async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ins = await client.query(
          `INSERT INTO cart_checkouts (cart_key, price_cents, cakto_product_id, cakto_offer_id, checkout_url, item_ids)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           RETURNING id`,
          ['lab-smoke-nextval', 999, 'smoke-prod', 'smoke-offer', 'https://example.invalid/smoke', '["test-ir"]']
        );
        await client.query('ROLLBACK');
        return ins.rows[0].id;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
  });
  assert.equal(seqCheck.ok, true);
  console.log('PASS INSERT pós-restore sem colisão de nextval', seqCheck.smokeInsertedId);

  // Carrinhos preservados, concluídos retornam duplicate e apenas pendências são retomadas.
  const brlCart = await db.findCachedCheckout(sql, 'lab-brl', 123);
  const usdCart = await db.findCachedCheckout(sql, 'lab-usd', 456);
  assert.deepEqual(brlCart.item_ids, ['test-ir']);
  assert.deepEqual(usdCart.item_ids, ['test-ir']);

  assert.equal((await brl.claimBrlJobForWebhook(sql, makeArgs('brl', 'done'))).action, 'duplicate');
  assert.equal((await usd.claimJobForWebhook(sql, makeArgs('usd', 'done'))).action, 'duplicate');

  const brlDue = await brl.claimDueBrlJobsForReconcile(sql, { limit: 10 });
  assert.deepEqual(
    brlDue.map((j) => j.orderId).sort(),
    ['brl:fake-pending', 'brl:fake-sidefx']
  );
  const sidefxJob = brlDue.find((j) => j.orderId === 'brl:fake-sidefx');
  assert.equal(sidefxJob.ga4Skipped, true);
  assert.equal(sidefxJob.legacyLicenseSent, false);

  const usdDue = await usd.claimDueJobsForReconcile(sql, { limit: 10 });
  assert.deepEqual(usdDue.map((j) => j.orderId), ['usd:fake-pending']);
  console.log('PASS concluídos duplicate e apenas pendências (incluindo side effect BRL) retomadas');
}

try {
  const mode = process.argv[2];
  if (mode === 'seed') await runSeed();
  else if (mode === 'recover') await runRecover();
  else throw new Error('unknown lab mode');
} finally {
  await pool.end();
}
