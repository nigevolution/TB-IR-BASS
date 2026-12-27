import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWhenBackendActive } from '../netlify/functions/lib/backend-ownership.mjs';
import {
  createMemoryOwnershipStore,
  markOperationUncertain,
  acquireDeliveryOperation,
  readOwnershipState
} from '../netlify/functions/lib/ownership-controller.mjs';
import {
  bootstrapOwnership,
  inspectOwnership,
  transitionFailoverToNeon,
  abortFailoverToOracle,
  finalizeFailoverToNeon,
  transitionFailbackToOracle,
  finalizeFailbackToOracle,
  reconcileUncertainOperation,
  runFailoverCtlCli
} from '../tools/failover-ctl.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CTL_PATH = path.join(REPO_ROOT, 'tools', 'failover-ctl.mjs');

const BASE_NOW = 1_700_000_000_000;
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function makeUnreachableChecks(now = BASE_NOW) {
  return [
    { id: 'chk-1', status: 'unreachable', at: now - 70_000 },
    { id: 'chk-2', status: 'unreachable', at: now - 35_000 },
    { id: 'chk-3', status: 'unreachable', at: now }
  ];
}

function makeReachableChecks(now = BASE_NOW + 180_000) {
  return [
    { id: 'fb-1', status: 'reachable', at: now - 70_000 },
    { id: 'fb-2', status: 'reachable', at: now - 35_000 },
    { id: 'fb-3', status: 'reachable', at: now }
  ];
}

function withEnv(key, value, fn) {
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    });
}

test('runWhenBackendActive seleciona backend ativo dinamicamente com TB_OWNER_SELECT=cas (store e readOwnership)', async () => {
  await withEnv('TB_OWNER_SELECT', 'cas', async () => {
    const store = createMemoryOwnershipStore({
      version: 1,
      epoch: 2,
      status: 'active',
      backend: 'neon',
      operations: {}
    });

    const viaStore = await runWhenBackendActive({
      mode: 'managed',
      backend: 'oracle-local',
      market: 'brl',
      opId: 'cas_store_1',
      now: BASE_NOW,
      store,
      run: async (ctx) => ({
        backend: ctx.backend,
        epoch: ctx.epoch,
        mode: ctx.mode,
        still: await ctx.assertStillOwner()
      })
    });
    assert.deepEqual(viaStore, { backend: 'neon', epoch: 2, mode: 'managed', still: true });

    let readerState = {
      version: 1,
      epoch: 2,
      status: 'active',
      backend: 'neon',
      operations: {}
    };
    const viaReader = await runWhenBackendActive({
      mode: 'managed',
      backend: 'oracle-local',
      readOwnership: async () => readerState,
      run: async (ctx) => {
        const stillBefore = await ctx.assertStillOwner();
        readerState = { ...readerState, epoch: 3, backend: 'oracle-local' };
        const stillAfter = await ctx.assertStillOwner();
        return { backend: ctx.backend, epoch: ctx.epoch, mode: ctx.mode, stillBefore, stillAfter };
      }
    });
    assert.deepEqual(viaReader, {
      backend: 'neon',
      epoch: 2,
      mode: 'managed',
      stillBefore: true,
      stillAfter: false
    });

    let ranOnSwitching = 0;
    const switching = await runWhenBackendActive({
      mode: 'managed',
      backend: 'oracle-local',
      readOwnership: async () => ({ ...readerState, status: 'switching' }),
      run: async () => {
        ranOnSwitching += 1;
        return { ok: true };
      }
    });
    assert.equal(switching.ok, false);
    assert.equal(switching.skipped, 'switching');
    assert.equal(ranOnSwitching, 0);
  });

  await withEnv('TB_OWNER_SELECT', undefined, async () => {
    let runs = 0;
    const standby = await runWhenBackendActive({
      mode: 'managed',
      backend: 'oracle-local',
      readOwnership: async () => ({
        version: 1,
        epoch: 2,
        status: 'active',
        backend: 'neon',
        operations: {}
      }),
      run: async () => {
        runs += 1;
        return { ok: true };
      }
    });
    assert.equal(standby.ok, true);
    assert.equal(standby.skipped, 'standby');
    assert.equal(runs, 0);
  });
});

test('bootstrapOwnership grava apenas se novo e nunca sobrescreve existente', async () => {
  const store = createMemoryOwnershipStore();

  const bad = await bootstrapOwnership({ store, backend: 'invalid', epoch: 1 });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'invalid_bootstrap_params');

  const badEpoch = await bootstrapOwnership({ store, backend: 'oracle-local', epoch: 0 });
  assert.equal(badEpoch.ok, false);
  assert.equal(badEpoch.reason, 'invalid_bootstrap_params');

  const first = await bootstrapOwnership({ store, backend: 'oracle-local', epoch: 1 });
  assert.equal(first.ok, true);
  assert.equal(typeof first.etag, 'string');
  assert.deepEqual(first.state, {
    version: 1,
    epoch: 1,
    status: 'active',
    backend: 'oracle-local',
    operations: {}
  });

  const second = await bootstrapOwnership({ store, backend: 'neon', epoch: 5 });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'already_exists');

  const current = await readOwnershipState(store);
  assert.equal(current.state.backend, 'oracle-local');
  assert.equal(current.state.epoch, 1);
});

test('inspectOwnership reporta validade, ops ativas e ops uncertain sem PII', async () => {
  const emptyStore = createMemoryOwnershipStore();
  const emptyInfo = await inspectOwnership({ store: emptyStore });
  assert.equal(emptyInfo.valid, false);
  assert.equal(emptyInfo.state, null);
  assert.deepEqual(emptyInfo.uncertainOps, []);
  assert.deepEqual(emptyInfo.activeOps, []);

  let s = {
    version: 1,
    epoch: 1,
    status: 'active',
    backend: 'oracle-local',
    operations: {}
  };
  s = acquireDeliveryOperation(s, { id: 'op_active', backend: 'oracle-local', market: 'brl', now: BASE_NOW });
  s = acquireDeliveryOperation(s, { id: 'op_unc', backend: 'oracle-local', market: 'usd', now: BASE_NOW });
  s = markOperationUncertain(s, { id: 'op_unc', epoch: 1, reason: 'rpc_transport_uncertain', now: BASE_NOW + 10 });

  const store = createMemoryOwnershipStore(s);
  const info = await inspectOwnership({ store });
  assert.equal(info.valid, true);
  assert.equal(typeof info.etag, 'string');
  assert.equal(info.activeOps.length, 1);
  assert.equal(info.activeOps[0].id, 'op_active');
  assert.equal(info.uncertainOps.length, 1);
  assert.equal(info.uncertainOps[0].id, 'op_unc');
  assert.equal(info.uncertainOps[0].uncertainReason, 'rpc_transport_uncertain');

  const invalidStore = createMemoryOwnershipStore({ version: 1, epoch: 0, status: 'active', backend: 'oracle-local', operations: {} });
  const invalidInfo = await inspectOwnership({ store: invalidStore });
  assert.equal(invalidInfo.valid, false);
});

test('transitionFailoverToNeon rejeita erros Cakto, ausencia de pendencia e ops uncertain sem mutar', async () => {
  const base = { version: 1, epoch: 1, status: 'active', backend: 'oracle-local', operations: {} };
  const store = createMemoryOwnershipStore(base);

  for (const status of ['cakto_http_503', 'cakto_timeout', 'cakto_http_401']) {
    const res = await transitionFailoverToNeon({
      store,
      pendingDeliveries: true,
      now: BASE_NOW,
      checks: [
        { id: 'c1', status, at: BASE_NOW - 70_000 },
        { id: 'c2', status: 'unreachable', at: BASE_NOW - 35_000 },
        { id: 'c3', status: 'unreachable', at: BASE_NOW }
      ]
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'cakto_error_ignored');
    assert.equal((await readOwnershipState(store)).state.status, 'active');
  }

  const noPending = await transitionFailoverToNeon({
    store,
    pendingDeliveries: false,
    now: BASE_NOW,
    checks: makeUnreachableChecks(BASE_NOW)
  });
  assert.equal(noPending.ok, false);
  assert.equal(noPending.reason, 'no_pending_deliveries');
  assert.equal((await readOwnershipState(store)).state.status, 'active');

  const weakChecks = await transitionFailoverToNeon({
    store,
    pendingDeliveries: true,
    now: BASE_NOW,
    checks: [
      { id: 'c1', status: 'unreachable', at: BASE_NOW - 20_000 },
      { id: 'c2', status: 'unreachable', at: BASE_NOW }
    ]
  });
  assert.equal(weakChecks.ok, false);
  assert.equal(weakChecks.reason, 'insufficient_evidence');
  assert.equal((await readOwnershipState(store)).state.status, 'active');

  let withUnc = acquireDeliveryOperation(base, { id: 'op_u1', backend: 'oracle-local', market: 'usd', now: BASE_NOW });
  withUnc = markOperationUncertain(withUnc, { id: 'op_u1', epoch: 1, reason: 'rpc_transport_uncertain', now: BASE_NOW + 5 });
  const uncStore = createMemoryOwnershipStore(withUnc);
  const blocked = await transitionFailoverToNeon({
    store: uncStore,
    pendingDeliveries: true,
    now: BASE_NOW + 100,
    checks: makeUnreachableChecks(BASE_NOW + 100)
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'unresolved_uncertain_operations');
  assert.equal((await readOwnershipState(uncStore)).state.status, 'active');
});

test('ciclo completo CAS: begin failover, abort, begin failover, complete failover, failback e reconcileUncertainOperation', async () => {
  const base = { version: 1, epoch: 1, status: 'active', backend: 'oracle-local', operations: {} };
  let racedOnce = false;
  const store = createMemoryOwnershipStore(base, {
    async onBeforeSet({ store: innerStore }) {
      if (!racedOnce) {
        racedOnce = true;
        const cur = await innerStore.getWithMetadata('owner');
        await innerStore.setJSON('owner', { ...cur.data, lastCheckedNote: 'race' }, { onlyIfMatch: cur.etag });
      }
    }
  });

  const started1 = await transitionFailoverToNeon({
    store,
    pendingDeliveries: true,
    now: BASE_NOW,
    checks: makeUnreachableChecks(BASE_NOW)
  });
  assert.equal(started1.ok, true);
  assert.equal(started1.state.status, 'switching');
  assert.equal(started1.state.target, 'neon');

  const badAbort = await abortFailoverToOracle({
    store,
    epoch: 1,
    oracleRecovered: false,
    sourceNeverFenced: true,
    now: BASE_NOW + 10_000,
    reason: 'oracle recovered'
  });
  assert.equal(badAbort.ok, false);

  const aborted = await abortFailoverToOracle({
    store,
    epoch: 1,
    oracleRecovered: true,
    sourceNeverFenced: true,
    now: BASE_NOW + 10_000,
    reason: 'oracle recovered'
  });
  assert.equal(aborted.ok, true);
  assert.equal(aborted.state.status, 'active');
  assert.equal(aborted.state.backend, 'oracle-local');
  assert.equal(aborted.state.epoch, 1);

  const started2 = await transitionFailoverToNeon({
    store,
    pendingDeliveries: true,
    now: BASE_NOW + 20_000,
    checks: makeUnreachableChecks(BASE_NOW + 20_000)
  });
  assert.equal(started2.ok, true);
  assert.equal(started2.state.status, 'switching');

  const badFinalize = await finalizeFailoverToNeon({
    store,
    epoch: 1,
    sourceFenced: true,
    restored: true,
    reconciled: false,
    checkpointDigest: DIGEST_A,
    now: BASE_NOW + 50_000
  });
  assert.equal(badFinalize.ok, false);
  assert.equal(badFinalize.reason, 'recovery_proof_missing');

  const finalizedNeon = await finalizeFailoverToNeon({
    store,
    epoch: 1,
    sourceFenced: true,
    restored: true,
    reconciled: true,
    checkpointDigest: DIGEST_A,
    now: BASE_NOW + 50_000
  });
  assert.equal(finalizedNeon.ok, true);
  assert.equal(finalizedNeon.state.status, 'active');
  assert.equal(finalizedNeon.state.backend, 'neon');
  assert.equal(finalizedNeon.state.epoch, 2);

  const badFb = await transitionFailbackToOracle({
    store,
    oracleHealthy: false,
    now: BASE_NOW + 180_000,
    checks: makeReachableChecks(BASE_NOW + 180_000)
  });
  assert.equal(badFb.ok, false);

  const fbStart = await transitionFailbackToOracle({
    store,
    oracleHealthy: true,
    now: BASE_NOW + 180_000,
    checks: makeReachableChecks(BASE_NOW + 180_000)
  });
  assert.equal(fbStart.ok, true);
  assert.equal(fbStart.state.status, 'switching');
  assert.equal(fbStart.state.target, 'oracle-local');

  const missingDelta = await finalizeFailbackToOracle({
    store,
    epoch: 2,
    sourceFenced: true,
    restored: true,
    reconciled: true,
    deltaSynced: false,
    checkpointDigest: DIGEST_B,
    now: BASE_NOW + 240_000
  });
  assert.equal(missingDelta.ok, false);
  assert.equal(missingDelta.reason, 'recovery_proof_missing');

  const fbDone = await finalizeFailbackToOracle({
    store,
    epoch: 2,
    sourceFenced: true,
    restored: true,
    reconciled: true,
    deltaSynced: true,
    checkpointDigest: DIGEST_B,
    now: BASE_NOW + 240_000
  });
  assert.equal(fbDone.ok, true);
  assert.equal(fbDone.state.status, 'active');
  assert.equal(fbDone.state.backend, 'oracle-local');
  assert.equal(fbDone.state.epoch, 3);

  // reconcileUncertainOperation
  let s = fbDone.state;
  s = acquireDeliveryOperation(s, { id: 'op_live', backend: 'oracle-local', market: 'brl', now: BASE_NOW + 250_000 });
  s = acquireDeliveryOperation(s, { id: 'op_dead', backend: 'oracle-local', market: 'usd', now: BASE_NOW + 250_000 });
  s = markOperationUncertain(s, { id: 'op_dead', epoch: 3, reason: 'rpc_transport_uncertain', now: BASE_NOW + 250_010 });
  const recStore = createMemoryOwnershipStore(s);

  const badOutcome = await reconcileUncertainOperation({ store: recStore, id: 'op_dead', epoch: 3, outcome: 'complete' });
  assert.equal(badOutcome.ok, false);
  assert.equal(badOutcome.reason, 'reconciled_outcome_required');

  const missingOutcome = await reconcileUncertainOperation({ store: recStore, id: 'op_dead', epoch: 3 });
  assert.equal(missingOutcome.ok, false);
  assert.equal(missingOutcome.reason, 'reconciled_outcome_required');

  const notUncertain = await reconcileUncertainOperation({ store: recStore, id: 'op_live', epoch: 3, outcome: 'reconciled' });
  assert.equal(notUncertain.ok, false);
  assert.equal(notUncertain.reason, 'operation_not_uncertain');

  const wrongEpoch = await reconcileUncertainOperation({ store: recStore, id: 'op_dead', epoch: 2, outcome: 'reconciled' });
  assert.equal(wrongEpoch.ok, false);
  assert.equal(wrongEpoch.reason, 'operation_epoch_mismatch');

  const missingOp = await reconcileUncertainOperation({ store: recStore, id: 'op_missing', epoch: 3, outcome: 'reconciled' });
  assert.equal(missingOp.ok, false);
  assert.equal(missingOp.reason, 'operation_not_found');

  const reconciledAt = BASE_NOW + 250_500;
  const reconciled = await reconcileUncertainOperation({ store: recStore, id: 'op_dead', epoch: 3, outcome: 'reconciled', now: reconciledAt });
  assert.equal(reconciled.ok, true);
  assert.equal(Object.hasOwn(reconciled.state.operations, 'op_dead'), false);
  assert.equal(Object.hasOwn(reconciled.state.operations, 'op_live'), true);
  assert.deepEqual(reconciled.state.lastReconciledOp, { id: 'op_dead', epoch: 3, at: reconciledAt });
});

test('CLI failover-ctl executa acoes em dry-run e nunca vaza TB_OCI_RECOVERY_URL em stdout/stderr', async () => {
  const fakeSecretPar = 'super-secret-par-token-never-print';
  const fakeUrl = `https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/${fakeSecretPar}/n/fake-ns/b/tb-bass-ir-recovery-private/o/`;

  const out = [];
  const errOut = [];
  const codeBoot = await runFailoverCtlCli(
    ['--action', 'bootstrap', '--dry-run', '--backend', 'oracle-local', '--epoch', '1'],
    {
      env: { TB_OCI_RECOVERY_URL: fakeUrl },
      store: createMemoryOwnershipStore(),
      stdout: (s) => out.push(s),
      stderr: (s) => errOut.push(s)
    }
  );
  assert.equal(codeBoot, 0);
  const bootParsed = JSON.parse(out.join(''));
  assert.equal(bootParsed.ok, true);
  assert.equal(bootParsed.dryRun, true);
  assert.doesNotMatch(out.join('') + errOut.join(''), new RegExp(fakeSecretPar));

  // dry-run não grava no store real injetado
  const mem = createMemoryOwnershipStore({ version: 1, epoch: 1, status: 'active', backend: 'oracle-local', operations: {} });
  const out2 = [];
  const codeBegin = await runFailoverCtlCli(
    [
      '--action', 'begin-failover', '--dry-run',
      '--payload-json', JSON.stringify({
        pendingDeliveries: true,
        now: BASE_NOW,
        checks: makeUnreachableChecks(BASE_NOW)
      })
    ],
    {
      env: {},
      store: mem,
      stdout: (s) => out2.push(s),
      stderr: () => {}
    }
  );
  assert.equal(codeBegin, 0);
  assert.equal(JSON.parse(out2.join('')).ok, true);
  assert.equal((await readOwnershipState(mem)).state.status, 'active');

  // Todas as outras ações via store em memória sem --dry-run
  const runAction = async (argv) => {
    const buf = [];
    const code = await runFailoverCtlCli(argv, {
      env: {},
      store: mem,
      stdout: (s) => buf.push(s),
      stderr: () => {}
    });
    return { code, data: JSON.parse(buf.join('')) };
  };

  assert.equal((await runAction(['--action', 'status'])).data.valid, true);
  assert.equal((await runAction([
    '--action', 'begin-failover',
    '--payload-json', JSON.stringify({ pendingDeliveries: true, now: BASE_NOW, checks: makeUnreachableChecks(BASE_NOW) })
  ])).code, 0);
  assert.equal((await runAction([
    '--action', 'abort-failover',
    '--payload-json', JSON.stringify({ epoch: 1, oracleRecovered: true, sourceNeverFenced: true, now: BASE_NOW + 5000, reason: 'recovered' })
  ])).code, 0);
  assert.equal((await runAction([
    '--action', 'begin-failover',
    '--payload-json', JSON.stringify({ pendingDeliveries: true, now: BASE_NOW + 10000, checks: makeUnreachableChecks(BASE_NOW + 10000) })
  ])).code, 0);
  assert.equal((await runAction([
    '--action', 'complete-failover',
    '--payload-json', JSON.stringify({ epoch: 1, sourceFenced: true, restored: true, reconciled: true, checkpointDigest: DIGEST_A, now: BASE_NOW + 20000 })
  ])).code, 0);
  assert.equal((await runAction([
    '--action', 'begin-failback',
    '--payload-json', JSON.stringify({ oracleHealthy: true, now: BASE_NOW + 180000, checks: makeReachableChecks(BASE_NOW + 180000) })
  ])).code, 0);
  assert.equal((await runAction([
    '--action', 'complete-failback',
    '--payload-json', JSON.stringify({ epoch: 2, sourceFenced: true, restored: true, reconciled: true, deltaSynced: true, checkpointDigest: DIGEST_B, now: BASE_NOW + 240000 })
  ])).code, 0);

  // reconcile-op via CLI: sem --outcome deve falhar explicitamente
  const cur = await readOwnershipState(mem);
  let withUnc = acquireDeliveryOperation(cur.state, { id: 'cli_unc', backend: 'oracle-local', market: 'brl', now: BASE_NOW + 250000 });
  withUnc = markOperationUncertain(withUnc, { id: 'cli_unc', epoch: 3, reason: 'timeout', now: BASE_NOW + 250010 });
  await mem.setJSON('owner', withUnc, { onlyIfMatch: cur.etag });
  const recMissingOutcome = await runAction(['--action', 'reconcile-op', '--id', 'cli_unc', '--epoch', '3']);
  assert.equal(recMissingOutcome.code, 1);
  assert.equal(recMissingOutcome.data.ok, false);
  assert.equal(recMissingOutcome.data.reason, 'reconciled_outcome_required');

  const recOk = await runAction(['--action', 'reconcile-op', '--id', 'cli_unc', '--epoch', '3', '--outcome', 'reconciled', '--now', String(BASE_NOW + 250050)]);
  assert.equal(recOk.code, 0);
  assert.deepEqual(recOk.data.state.lastReconciledOp, { id: 'cli_unc', epoch: 3, at: BASE_NOW + 250050 });

  // status com estado ausente ou invalido retorna ok:false e exit code 1
  for (const badStore of [
    createMemoryOwnershipStore(),
    createMemoryOwnershipStore({ version: 1, epoch: 0, status: 'active', backend: 'oracle-local', operations: {} })
  ]) {
    const buf = [];
    const code = await runFailoverCtlCli(['--action', 'status'], {
      env: {},
      store: badStore,
      stdout: (s) => buf.push(s),
      stderr: () => {}
    });
    const data = JSON.parse(buf.join(''));
    assert.equal(code, 1);
    assert.equal(data.ok, false);
    assert.equal(data.valid, false);
  }

  // Ação inválida e URL inválida não vazam segredo
  const badUrlOut = [];
  const badUrlCode = await runFailoverCtlCli(['--action', 'status'], {
    env: { TB_OCI_RECOVERY_URL: `https://evil.example.invalid/p/${fakeSecretPar}/o/` },
    stdout: (s) => badUrlOut.push(s),
    stderr: (s) => badUrlOut.push(s)
  });
  assert.equal(badUrlCode, 1);
  assert.doesNotMatch(badUrlOut.join(''), new RegExp(fakeSecretPar));

  // Execução real como subprocesso CLI com --dry-run
  const sub = await execFileAsync(process.execPath, [CTL_PATH, '--action', 'bootstrap', '--dry-run'], {
    env: { ...process.env, TB_OCI_RECOVERY_URL: '' }
  });
  const subJson = JSON.parse(sub.stdout);
  assert.equal(subJson.ok, true);
  assert.equal(subJson.dryRun, true);
  assert.equal(subJson.state.backend, 'oracle-local');
});

test('P2-7 e P2-8: typo em TB_SQL_BACKEND falha fechado sem throw e CAKTO_ERROR_RE é case-insensitive', async () => {
  let runs = 0;
  await withEnv('TB_SQL_BACKEND', 'oracel-local', async () => {
    const res = await runWhenBackendActive({
      mode: 'managed',
      readOwnership: async () => ({
        version: 1,
        epoch: 1,
        status: 'active',
        backend: 'oracle-local',
        operations: {}
      }),
      run: async () => {
        runs += 1;
        return { ok: true };
      }
    });
    assert.deepEqual(res, {
      ok: false,
      claimed: 0,
      skipped: 'ownership_invalid',
      failureKind: 'ownership_blocked'
    });
  });
  assert.equal(runs, 0);

  const store = createMemoryOwnershipStore({
    version: 1,
    epoch: 1,
    status: 'active',
    backend: 'oracle-local',
    operations: {}
  });
  for (const status of ['CAKTO_TIMEOUT', 'HTTP_503', 'Rate_Limit']) {
    const res = await transitionFailoverToNeon({
      store,
      pendingDeliveries: true,
      now: BASE_NOW,
      checks: [
        { id: 'c1', status, at: BASE_NOW - 70_000 },
        { id: 'c2', status: 'unreachable', at: BASE_NOW - 35_000 },
        { id: 'c3', status: 'unreachable', at: BASE_NOW }
      ]
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'cakto_error_ignored');
  }
});
