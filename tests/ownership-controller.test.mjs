import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquireDeliveryOperation,
  releaseDeliveryOperation,
  beginNeonFailover,
  completeNeonFailover,
  abortNeonFailover,
  beginOracleFailback,
  completeOracleFailback,
  markOperationUncertain,
  evaluateFailoverEligibility,
  createMemoryOwnershipStore,
  createBlobOwnershipStore,
  readOwnershipState,
  casUpdateOwnershipState,
  withOwnedDeliveryOperation,
} from '../netlify/functions/lib/ownership-controller.mjs';

const now = 2_000_000;
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);

const activeOracle = () => ({
  version: 1,
  epoch: 1,
  status: 'active',
  backend: 'oracle-local',
  operations: {},
});

const activeNeon = () => ({
  version: 1,
  epoch: 2,
  status: 'active',
  backend: 'neon',
  operations: {},
});

const downChecks = (t = now) => [
  { id: 'probe-1', at: t - 65_000, status: 'unreachable' },
  { id: 'probe-2', at: t - 32_000, status: 'unreachable' },
  { id: 'probe-3', at: t, status: 'unreachable' },
];

const healthyChecks = (t = now) => [
  { id: 'ok-1', at: t - 65_000, status: 'reachable' },
  { id: 'ok-2', at: t - 32_000, status: 'reachable' },
  { id: 'ok-3', at: t, status: 'reachable' },
];

test('re-exporta transições originais de failover-transition.mjs', () => {
  assert.equal(typeof acquireDeliveryOperation, 'function');
  assert.equal(typeof releaseDeliveryOperation, 'function');
  assert.equal(typeof beginNeonFailover, 'function');
  assert.equal(typeof completeNeonFailover, 'function');
});

test('abortNeonFailover volta para oracle-local preservando operações em voo', () => {
  const withOp = acquireDeliveryOperation(activeOracle(), {
    id: 'op_inflight_1',
    backend: 'oracle-local',
    market: 'brl',
    now: now - 10,
  });
  const switching = beginNeonFailover(withOp, {
    checks: downChecks(now),
    pending: true,
    now,
  });

  const aborted = abortNeonFailover(switching, {
    epoch: 1,
    oracleRecovered: true,
    sourceNeverFenced: true,
    now: now + 5_000,
    reason: 'oracle recovered / transient blip!',
  });

  assert.equal(aborted.status, 'active');
  assert.equal(aborted.backend, 'oracle-local');
  assert.equal(aborted.epoch, 1);
  assert.equal('target' in aborted, false);
  assert.equal('switchStartedAt' in aborted, false);
  assert.deepEqual(Object.keys(aborted.operations), ['op_inflight_1']);
  assert.equal(aborted.lastSwitchAbort.at, now + 5_000);
  assert.match(aborted.lastSwitchAbort.reason, /^[a-zA-Z0-9_.:-]+$/);
  // Original não sofreu mutação
  assert.equal(switching.status, 'switching');
  assert.equal(switching.target, 'neon');
});

test('abortNeonFailover rejeita provas inválidas, flags não estritas, estado inválido e relógio regressivo', () => {
  const switching = beginNeonFailover(activeOracle(), {
    checks: downChecks(now),
    pending: true,
    now,
  });
  const valid = {
    epoch: 1,
    oracleRecovered: true,
    sourceNeverFenced: true,
    now: now + 1000,
  };

  for (const bad of [
    { ...valid, epoch: 2 },
    { ...valid, oracleRecovered: 'true' },
    { ...valid, oracleRecovered: false },
    { ...valid, sourceNeverFenced: 1 },
    { ...valid, sourceNeverFenced: false },
    { ...valid, now: now - 1 },
    { ...valid, now: Number.NaN },
  ]) {
    assert.throws(() => abortNeonFailover(switching, bad));
  }

  assert.throws(() => abortNeonFailover(activeOracle(), valid));
  assert.throws(() => abortNeonFailover({ ...switching, target: 'oracle-local' }, valid));
  assert.throws(() => abortNeonFailover({ ...switching, operations: [] }, valid));
  assert.throws(() => abortNeonFailover({ ...switching, version: 2 }, valid));
  assert.throws(() =>
    abortNeonFailover(
      { ...switching, epoch: Number.MAX_SAFE_INTEGER },
      { ...valid, epoch: Number.MAX_SAFE_INTEGER }
    )
  );
});

test('beginOracleFailback exige 3 sondas reachable frescas, distintas, ordenadas e espaçadas', () => {
  const switching = beginOracleFailback(activeNeon(), {
    checks: healthyChecks(now),
    oracleHealthy: true,
    now,
  });

  assert.equal(switching.status, 'switching');
  assert.equal(switching.backend, 'neon');
  assert.equal(switching.target, 'oracle-local');
  assert.equal(switching.switchStartedAt, now);

  const invalidCases = [
    { oracleHealthy: false, checks: healthyChecks(now), now },
    { oracleHealthy: 'true', checks: healthyChecks(now), now },
    { oracleHealthy: true, checks: healthyChecks(now).slice(-2), now },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 65_000, status: 'reachable' },
        { id: 'ok-1', at: now - 32_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 130_000, status: 'reachable' },
        { id: 'ok-2', at: now - 32_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 70_000, status: 'reachable' },
        { id: 'ok-2', at: now - 10_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 59_999, status: 'reachable' },
        { id: 'ok-2', at: now - 30_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 65_000, status: 'unreachable' },
        { id: 'ok-2', at: now - 32_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 32_000, status: 'reachable' },
        { id: 'ok-2', at: now - 65_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: 'ok-1', at: now - 65_000, status: 'reachable' },
        { id: 'ok-2', at: now - 32_000, status: 'reachable' },
        { id: 'ok-3', at: now + 1, status: 'reachable' },
      ],
      now,
    },
    {
      oracleHealthy: true,
      checks: [
        { id: '__proto__', at: now - 65_000, status: 'reachable' },
        { id: 'ok-2', at: now - 32_000, status: 'reachable' },
        { id: 'ok-3', at: now, status: 'reachable' },
      ],
      now,
    },
  ];

  for (const c of invalidCases) {
    assert.throws(() => beginOracleFailback(activeNeon(), c));
  }

  assert.throws(() =>
    beginOracleFailback(activeOracle(), {
      checks: healthyChecks(now),
      oracleHealthy: true,
      now,
    })
  );
  assert.throws(() =>
    beginOracleFailback(
      { ...activeNeon(), operations: null },
      { checks: healthyChecks(now), oracleHealthy: true, now }
    )
  );
});

test('completeOracleFailback exige prova completa, deltaSynced, digest hex-64 e nenhuma operação aberta', () => {
  const withOp = acquireDeliveryOperation(activeNeon(), {
    id: 'op_neon_1',
    backend: 'neon',
    market: 'usd',
    now: now - 5,
  });
  const switchingWithOp = beginOracleFailback(withOp, {
    checks: healthyChecks(now),
    oracleHealthy: true,
    now,
  });

  const proof = {
    epoch: 2,
    sourceFenced: true,
    restored: true,
    reconciled: true,
    deltaSynced: true,
    checkpointDigest: digestB,
    now: now + 120_000,
  };

  assert.throws(() => completeOracleFailback(switchingWithOp, proof), /unresolved/);

  const drained = releaseDeliveryOperation(switchingWithOp, {
    id: 'op_neon_1',
    epoch: 2,
    outcome: 'complete',
  });

  for (const bad of [
    { ...proof, epoch: 1 },
    { ...proof, sourceFenced: 'true' },
    { ...proof, restored: 1 },
    { ...proof, reconciled: false },
    { ...proof, deltaSynced: false },
    { ...proof, deltaSynced: 'true' },
    { ...proof, checkpointDigest: 'Z'.repeat(64) },
    { ...proof, checkpointDigest: digestA.slice(0, 63) },
    { ...proof, now: now - 1 },
  ]) {
    assert.throws(() => completeOracleFailback(drained, bad));
  }

  const completed = completeOracleFailback(drained, proof);
  assert.equal(completed.backend, 'oracle-local');
  assert.equal(completed.status, 'active');
  assert.equal(completed.epoch, 3);
  assert.equal(completed.checkpointDigest, digestB);
  assert.equal(completed.switchedAt, now + 120_000);
  assert.equal('target' in completed, false);
  assert.equal('switchStartedAt' in completed, false);
});

test('markOperationUncertain mantém operação bloqueando failover até reconciliação explícita', () => {
  const s1 = acquireDeliveryOperation(activeOracle(), {
    id: 'op_amb_1',
    backend: 'oracle-local',
    market: 'brl',
    now: now - 10,
  });
  const s2 = markOperationUncertain(s1, {
    id: 'op_amb_1',
    epoch: 1,
    reason: 'socket timeout\nsecret=abc',
    now,
  });

  assert.equal(Object.hasOwn(s2.operations, 'op_amb_1'), true);
  assert.equal(s2.operations.op_amb_1.state, 'uncertain');
  assert.equal(s2.operations.op_amb_1.uncertainAt, now);
  assert.match(s2.operations.op_amb_1.uncertainReason, /^[a-zA-Z0-9_.:-]+$/);

  const switching = beginNeonFailover(s2, {
    checks: downChecks(now),
    pending: true,
    now,
  });
  assert.throws(
    () =>
      completeNeonFailover(switching, {
        epoch: 1,
        sourceFenced: true,
        restored: true,
        reconciled: true,
        checkpointDigest: digestA,
        now: now + 60_000,
      }),
    /unresolved/
  );

  // Reconciliação explícita libera a operação e destrava a conclusão
  const reconciled = releaseDeliveryOperation(switching, {
    id: 'op_amb_1',
    epoch: 1,
    outcome: 'reconciled',
  });
  const done = completeNeonFailover(reconciled, {
    epoch: 1,
    sourceFenced: true,
    restored: true,
    reconciled: true,
    checkpointDigest: digestA,
    now: now + 60_000,
  });
  assert.equal(done.backend, 'neon');
  assert.equal(done.epoch, 2);

  // Validações estritas
  assert.throws(() =>
    markOperationUncertain(s1, { id: 'missing', epoch: 1, now })
  );
  assert.throws(() =>
    markOperationUncertain(s1, { id: 'toString', epoch: 1, now })
  );
  assert.throws(() =>
    markOperationUncertain(s1, { id: 'op_amb_1', epoch: 2, now })
  );
  assert.throws(() =>
    markOperationUncertain(s1, { id: 'op_amb_1', epoch: 1, now: Number.NaN })
  );
});

test('evaluateFailoverEligibility rejeita motivos inválidos e ignora erros Cakto/HTTP/rate_limit', () => {
  assert.deepEqual(
    evaluateFailoverEligibility({
      state: null,
      checks: downChecks(now),
      pendingDeliveries: true,
      now,
    }),
    { eligible: false, reason: 'invalid_state' }
  );

  assert.equal(
    evaluateFailoverEligibility({
      state: { ...activeOracle(), status: 'switching', target: 'neon', switchStartedAt: now },
      checks: downChecks(now),
      pendingDeliveries: true,
      now,
    }).eligible,
    false
  );

  assert.equal(
    evaluateFailoverEligibility({
      state: activeNeon(),
      checks: downChecks(now),
      pendingDeliveries: true,
      now,
    }).eligible,
    false
  );

  assert.deepEqual(
    evaluateFailoverEligibility({
      state: activeOracle(),
      checks: downChecks(now),
      pendingDeliveries: false,
      now,
    }),
    { eligible: false, reason: 'no_pending_deliveries' }
  );

  assert.deepEqual(
    evaluateFailoverEligibility({
      state: activeOracle(),
      checks: downChecks(now),
      pendingDeliveries: 'true',
      now,
    }),
    { eligible: false, reason: 'no_pending_deliveries' }
  );

  for (const status of ['cakto_error', 'cakto_timeout', 'http_502', 'rate_limit']) {
    const res = evaluateFailoverEligibility({
      state: activeOracle(),
      checks: [...downChecks(now).slice(0, 2), { id: 'probe-3', at: now, status }],
      pendingDeliveries: true,
      now,
    });
    assert.deepEqual(res, { eligible: false, reason: 'cakto_error_ignored' });
  }

  const badWindow = evaluateFailoverEligibility({
    state: activeOracle(),
    checks: downChecks(now).slice(-1),
    pendingDeliveries: true,
    now,
  });
  assert.equal(badWindow.eligible, false);

  const ok = evaluateFailoverEligibility({
    state: activeOracle(),
    checks: downChecks(now),
    pendingDeliveries: true,
    now,
  });
  assert.equal(ok.eligible, true);
});

test('memory store e CAS impedem blind overwrite e tratam contenção concorrente', async () => {
  const emptyStore = createMemoryOwnershipStore();
  const initialRead = await readOwnershipState(emptyStore);
  assert.deepEqual(initialRead, { state: null, etag: null });

  const create1 = await casUpdateOwnershipState(emptyStore, {
    expectedEtag: null,
    nextState: activeOracle(),
  });
  assert.equal(create1.updated, true);
  assert.equal(create1.etag, '1');

  const createConflict = await casUpdateOwnershipState(emptyStore, {
    expectedEtag: null,
    nextState: activeNeon(),
  });
  assert.equal(createConflict.updated, false);
  assert.equal(createConflict.conflict, true);

  const emptyEtag = await casUpdateOwnershipState(emptyStore, {
    expectedEtag: '',
    nextState: activeNeon(),
  });
  assert.equal(emptyEtag.updated, false);
  assert.equal(emptyEtag.conflict, true);

  const stale = await casUpdateOwnershipState(emptyStore, {
    expectedEtag: '999',
    nextState: activeNeon(),
  });
  assert.equal(stale.updated, false);
  assert.equal(stale.conflict, true);

  // Mock com resposta { etag } sem modified explícito
  const legacyMock = {
    async setJSON(_k, _v, opts) {
      assert.equal(opts.onlyIfMatch, 'abc');
      return { etag: 'def' };
    },
  };
  const legacyRes = await casUpdateOwnershipState(legacyMock, {
    expectedEtag: 'abc',
    nextState: activeOracle(),
  });
  assert.equal(legacyRes.updated, true);
  assert.equal(legacyRes.etag, 'def');
});

test('createBlobOwnershipStore usa consistency strong e timeout bounded', async () => {
  const calls = [];
  const blobStore = createBlobOwnershipStore({
    storeName: 'custom-store',
    key: 'custom-key',
    timeoutMs: 50,
    getStoreFn: (opts) => {
      calls.push(['getStore', opts]);
      return {
        async getWithMetadata(k, o) {
          calls.push(['getWithMetadata', k, o]);
          return { data: activeOracle(), etag: 'e1', metadata: {} };
        },
        async setJSON(k, data, o) {
          calls.push(['setJSON', k, data, o]);
          return { modified: true, etag: 'e2' };
        },
      };
    },
  });

  const read = await readOwnershipState(blobStore);
  assert.equal(read.etag, 'e1');
  assert.equal(read.state.backend, 'oracle-local');
  const write = await casUpdateOwnershipState(blobStore, {
    expectedEtag: 'e1',
    nextState: activeOracle(),
  });
  assert.equal(write.updated, true);
  assert.equal(write.etag, 'e2');
  const storeCalls = calls.filter((c) => c[0] === 'getStore');
  const getCalls = calls.filter((c) => c[0] === 'getWithMetadata');
  const setCalls = calls.filter((c) => c[0] === 'setJSON');
  assert.ok(storeCalls.length >= 2);
  for (const [, opts] of storeCalls) {
    assert.deepEqual(opts, { name: 'custom-store', consistency: 'strong' });
  }
  assert.equal(getCalls[0][1], 'custom-key');
  assert.equal(getCalls[0][2].consistency, 'strong');
  assert.equal(setCalls[0][1], 'custom-key');
  assert.deepEqual(setCalls[0][3], { onlyIfMatch: 'e1' });

  const slowStore = createBlobOwnershipStore({
    timeoutMs: 20,
    getStoreFn: () => ({
      getWithMetadata: () => new Promise(() => {}),
      setJSON: () => new Promise(() => {}),
    }),
  });
  await assert.rejects(() => readOwnershipState(slowStore), /timeout/i);
  await assert.rejects(
    () => casUpdateOwnershipState(slowStore, { expectedEtag: 'e1', nextState: activeOracle() }),
    /timeout/i
  );
});

test('withOwnedDeliveryOperation bloqueia oracle em modo legacy e admite neon legado', async () => {
  let runs = 0;
  const blocked = await withOwnedDeliveryOperation({
    mode: 'legacy',
    backend: 'oracle-local',
    market: 'brl',
    fn: async () => {
      runs++;
    },
  });
  assert.equal(blocked.admitted, false);
  assert.equal(blocked.skipped, 'managed_mode_required');
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.failureKind, 'ownership_blocked');
  assert.equal(runs, 0);

  const legacy = await withOwnedDeliveryOperation({
    mode: 'legacy',
    backend: 'neon',
    market: 'usd',
    opId: 'op_leg_1',
    fn: async (ctx) => {
      assert.equal(ctx.epoch, null);
      assert.equal(ctx.backend, 'neon');
      assert.equal(ctx.mode, 'legacy');
      assert.equal(await ctx.assertStillOwner(), true);
      return { ok: true };
    },
  });
  assert.equal(legacy.admitted, true);
  assert.equal(legacy.epoch, null);
  assert.equal(legacy.opId, 'op_leg_1');
  assert.deepEqual(legacy.value, { ok: true });
});

test('withOwnedDeliveryOperation executa acquire, assertStillOwner e release via CAS', async () => {
  const store = createMemoryOwnershipStore(activeOracle());
  let duringOp = null;

  const res = await withOwnedDeliveryOperation({
    store,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    opId: 'op_ok_1',
    now,
    fn: async ({ epoch, backend, mode, opId, assertStillOwner }) => {
      assert.equal(epoch, 1);
      assert.equal(backend, 'oracle-local');
      assert.equal(mode, 'managed');
      assert.equal(opId, 'op_ok_1');
      assert.equal(await assertStillOwner(), true);
      duringOp = await readOwnershipState(store);
      return { delivered: true };
    },
  });

  assert.equal(res.admitted, true);
  assert.equal(res.epoch, 1);
  assert.deepEqual(res.value, { delivered: true });
  assert.equal(Object.hasOwn(duringOp.state.operations, 'op_ok_1'), true);

  const after = await readOwnershipState(store);
  assert.deepEqual(after.state.operations, {});
});

test('withOwnedDeliveryOperation trata erro ambíguo como uncertain sem liberar e libera noSideEffect', async () => {
  const store = createMemoryOwnershipStore(activeOracle());
  const alerts = [];

  const amb = await withOwnedDeliveryOperation({
    store,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'usd',
    opId: 'op_timeout_1',
    now,
    onUncertain: async (evt) => alerts.push(evt),
    fn: async () => {
      throw Object.assign(new Error('network reset after POST'), { code: 'ECONNRESET' });
    },
  });

  assert.equal(amb.admitted, true);
  assert.equal(amb.uncertain, true);
  assert.equal(amb.opId, 'op_timeout_1');
  assert.equal(alerts.length, 1);
  const afterAmb = await readOwnershipState(store);
  assert.equal(afterAmb.state.operations.op_timeout_1.state, 'uncertain');
  assert.equal(afterAmb.state.operations.op_timeout_1.uncertainReason, 'ECONNRESET');

  // Erro explícito noSideEffect libera via reconciled e relança
  const noSideErr = Object.assign(new Error('validation failed before send'), {
    noSideEffect: true,
  });
  await assert.rejects(
    () =>
      withOwnedDeliveryOperation({
        store,
        mode: 'managed',
        backend: 'oracle-local',
        market: 'brl',
        opId: 'op_safe_fail',
        now,
        fn: async () => {
          throw noSideErr;
        },
      }),
    (e) => e === noSideErr
  );

  const afterSafe = await readOwnershipState(store);
  assert.equal(Object.hasOwn(afterSafe.state.operations, 'op_safe_fail'), false);
  // op_timeout_1 continua retida até reconciliação!
  assert.equal(Object.hasOwn(afterSafe.state.operations, 'op_timeout_1'), true);

  // Retorno explícito { uncertain: true } também marca como uncertain sem liberar
  const retUncertain = await withOwnedDeliveryOperation({
    store,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    opId: 'op_ret_unc',
    now,
    onUncertain: async (evt) => alerts.push(evt),
    fn: async () => ({ uncertain: true, uncertainReason: 'ambiguous_cakto_ack' }),
  });
  assert.equal(retUncertain.uncertain, true);
  assert.equal(alerts.length, 2);
  const afterRet = await readOwnershipState(store);
  assert.equal(afterRet.state.operations.op_ret_unc.state, 'uncertain');
  assert.equal(afterRet.state.operations.op_ret_unc.uncertainReason, 'ambiguous_cakto_ack');
});

test('withOwnedDeliveryOperation resiste a contenção concorrente CAS e detecta perda de ownership', async () => {
  let injected = false;
  let store;
  store = createMemoryOwnershipStore(activeOracle(), {
    onBeforeSet: async () => {
      if (injected) return;
      injected = true;
      // Simula escritor concorrente adicionando outra op antes do CAS deste caller
      const cur = await readOwnershipState(store);
      const next = acquireDeliveryOperation(cur.state, {
        id: 'op_peer',
        backend: 'oracle-local',
        market: 'usd',
        now: now - 1,
      });
      await casUpdateOwnershipState(store, { expectedEtag: cur.etag, nextState: next });
    },
  });

  const res = await withOwnedDeliveryOperation({
    store,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    opId: 'op_mine',
    now,
    maxCasRetries: 3,
    fn: async ({ assertStillOwner }) => {
      assert.equal(await assertStillOwner(), true);
      // Simula virada de epoch durante a operação
      const cur = await readOwnershipState(store);
      await casUpdateOwnershipState(store, {
        expectedEtag: cur.etag,
        nextState: { ...cur.state, epoch: 2, backend: 'neon' },
      });
      assert.equal(await assertStillOwner(), false);
      return { checkedLostOwnership: true };
    },
  });

  assert.equal(res.admitted, true);
  assert.deepEqual(res.value, { checkedLostOwnership: true });
  assert.equal(res.releasePending, true);

  // Sem retries suficientes em contenção contínua -> cas_conflict
  let interfering = false;
  const hotStore = createMemoryOwnershipStore(activeOracle(), {
    onBeforeSet: async () => {
      if (interfering) return;
      interfering = true;
      try {
        const cur = await readOwnershipState(hotStore);
        await casUpdateOwnershipState(hotStore, {
          expectedEtag: cur.etag,
          nextState: { ...cur.state },
        });
      } finally {
        interfering = false;
      }
    },
  });
  const conflict = await withOwnedDeliveryOperation({
    store: hotStore,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    maxCasRetries: 2,
    fn: async () => ({ shouldNotRun: true }),
  });
  assert.equal(conflict.admitted, false);
  assert.equal(conflict.skipped, 'cas_conflict');
  assert.equal(conflict.statusCode, 503);
  assert.equal(conflict.failureKind, 'ownership_blocked');
});

test('withOwnedDeliveryOperation bloqueia standby, switching, estado inválido e erro de leitura', async () => {
  const standbyStore = createMemoryOwnershipStore(activeNeon());
  const standby = await withOwnedDeliveryOperation({
    store: standbyStore,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    fn: async () => ({ bad: true }),
  });
  assert.equal(standby.admitted, false);
  assert.equal(standby.skipped, 'standby');

  const switchingStore = createMemoryOwnershipStore(
    beginNeonFailover(activeOracle(), { checks: downChecks(now), pending: true, now })
  );
  const switching = await withOwnedDeliveryOperation({
    store: switchingStore,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    fn: async () => ({ bad: true }),
  });
  assert.equal(switching.admitted, false);
  assert.equal(switching.skipped, 'switching');

  const brokenStore = {
    async getWithMetadata() {
      throw new Error('blob down');
    },
    async setJSON() {
      throw new Error('blob down');
    },
  };
  const unavailable = await withOwnedDeliveryOperation({
    store: brokenStore,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    fn: async () => ({ bad: true }),
  });
  assert.equal(unavailable.admitted, false);
  assert.equal(unavailable.skipped, 'ownership_unavailable');
});

test('P1-5: evaluateFailoverEligibility rejeita epoch_overflow_risk, beginOracleFailback bloqueia uncertain, withTimeout sem unhandledRejection e uncertainAt usa Date.now()', async () => {
  assert.deepEqual(
    evaluateFailoverEligibility({
      state: { ...activeOracle(), epoch: Number.MAX_SAFE_INTEGER },
      checks: downChecks(now),
      pendingDeliveries: true,
      now,
    }),
    { eligible: false, reason: 'epoch_overflow_risk' }
  );

  const neonWithOp = acquireDeliveryOperation(activeNeon(), {
    id: 'op_unc_1',
    backend: 'neon',
    market: 'brl',
    now: now - 1000,
  });
  const neonUncertain = markOperationUncertain(neonWithOp, {
    id: 'op_unc_1',
    epoch: 2,
    reason: 'ambiguous',
    now: now - 500,
  });
  assert.throws(
    () =>
      beginOracleFailback(neonUncertain, {
        checks: healthyChecks(now),
        oracleHealthy: true,
        now,
      }),
    /unresolved uncertain operations/
  );

  // withTimeout não gera unhandledRejection quando store rejeita após o timeout
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const lateFailStore = createBlobOwnershipStore({
      timeoutMs: 20,
      getStoreFn: () => ({
        getWithMetadata: () =>
          new Promise((_, reject) => setTimeout(() => reject(new Error('late reject')), 50)),
        setJSON: () =>
          new Promise((_, reject) => setTimeout(() => reject(new Error('late cas reject')), 50)),
      }),
    });
    await assert.rejects(() => readOwnershipState(lateFailStore), /timeout/i);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(unhandled.length, 0, `unhandledRejection inesperado: ${unhandled.map(String).join(', ')}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // Sem now fixo, uncertainAt reflete o instante posterior após fn demorar
  const store = createMemoryOwnershipStore(activeOracle());
  const before = Date.now();
  const res = await withOwnedDeliveryOperation({
    store,
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    opId: 'op_delayed_unc',
    fn: async () => {
      await new Promise((r) => setTimeout(r, 40));
      throw new Error('late ambiguity');
    },
  });
  assert.equal(res.uncertain, true);
  const after = await readOwnershipState(store);
  const op = after.state.operations.op_delayed_unc;
  assert.ok(op.startedAt >= before);
  assert.ok(op.uncertainAt >= op.startedAt + 30, `esperava uncertainAt (${op.uncertainAt}) >= startedAt + 30 (${op.startedAt + 30})`);
});
