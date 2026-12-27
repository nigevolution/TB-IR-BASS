import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  RPC_OP_ALLOWLIST,
  signRpcRequest,
  createNonceStore,
  createRpcIdempotencyCache
} from '../netlify/functions/lib/oracle-rpc-protocol.mjs';
import { createOracleRpcServer } from '../netlify/functions/lib/oracle-rpc-server.mjs';
import { createOracleRpcClient } from '../netlify/functions/lib/oracle-rpc-client.mjs';

const SECRET = 'tb-rpc-test-secret-0123456789abcdef';

async function startTestServer(opts = {}) {
  const { handlers: extraHandlers, ...rest } = opts;
  const logs = [];
  const server = createOracleRpcServer({
    keysById: { k1: SECRET },
    getOwnershipEpoch: () => 2,
    logger: (entry) => logs.push(entry),
    ...rest,
    handlers: {
      'health.ping': async () => ({ pong: true }),
      'cart.save': async ({ params }) => ({ saved: true, cartKey: params.cartKey }),
      'webhook.brl.claim': async ({ params }) => ({ action: 'fresh', orderId: params.orderId }),
      ...(extraHandlers || {})
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}`, logs };
}

test('RPC_OP_ALLOWLIST contém exatamente as 26 operações fechadas sem SQL arbitrário', () => {
  assert.equal(Object.isFrozen(RPC_OP_ALLOWLIST), true);
  assert.equal(RPC_OP_ALLOWLIST.length, 26);
  for (const forbidden of ['sql.exec', 'sql.query', 'db.raw', 'pg.query']) {
    assert.equal(RPC_OP_ALLOWLIST.includes(forbidden), false);
  }
});

test('cliente exige https e só permite http em loopback com flag explícita de teste', () => {
  assert.throws(() => createOracleRpcClient({
    baseUrl: 'http://example.com', keyId: 'k1', secret: SECRET
  }));
  assert.throws(() => createOracleRpcClient({
    baseUrl: 'http://127.0.0.1:9999', keyId: 'k1', secret: SECRET
  }));
  assert.throws(() => createOracleRpcClient({
    baseUrl: 'http://example.com', keyId: 'k1', secret: SECRET, allowInsecureLoopbackForTest: true
  }));
  assert.ok(createOracleRpcClient({
    baseUrl: 'http://127.0.0.1:9999', keyId: 'k1', secret: SECRET, allowInsecureLoopbackForTest: true
  }));
  assert.ok(createOracleRpcClient({
    baseUrl: 'https://oracle.example.invalid', keyId: 'k1', secret: SECRET
  }));
});

test('nonce store é bounded sem despejar nonces vivos e idempotency cache expira TTL', () => {
  let t = 1_000_000;
  const nonces = createNonceStore({ maxEntries: 3, ttlMs: 1000, now: () => t });
  assert.equal(nonces.checkAndAdd('n1'), true);
  assert.equal(nonces.checkAndAdd('n1'), false);
  assert.equal(nonces.checkAndAdd('n2'), true);
  assert.equal(nonces.checkAndAdd('n3'), true);
  // Não despeja nonces vivos dentro do TTL (fail-closed contra replay)
  assert.equal(nonces.checkAndAdd('n4'), false);
  assert.equal(nonces.size(), 3);
  t += 1001;
  assert.equal(nonces.checkAndAdd('n2'), true);

  const cache = createRpcIdempotencyCache({ maxEntries: 2, ttlMs: 500, now: () => t });
  cache.set('r1', { op: 'cart.save', epoch: 1, status: 200, bodyJson: '{"ok":true}' });
  cache.set('r2', { op: 'cart.save', epoch: 1, status: 200, bodyJson: '{"ok":true}' });
  cache.set('r3', { op: 'cart.save', epoch: 1, status: 200, bodyJson: '{"ok":true}' });
  assert.equal(cache.size(), 2);
  assert.equal(cache.get('r1'), null);
  assert.ok(cache.get('r3'));
});

test('servidor real em 127.0.0.1 porta 0: healthz, RPC HMAC, replay, epoch, allowlist, SQL bruto, 413 e logs sem PII', async () => {
  let executedCount = 0;
  const { server, baseUrl, logs } = await startTestServer({
    maxBodyBytes: 512,
    handlers: {
      'cart.save': async () => {
        executedCount += 1;
        return { saved: true };
      }
    }
  });
  try {
    // GET /healthz sem auth
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, backend: 'oracle-local' });

    // Método/rota inválida
    assert.equal((await fetch(`${baseUrl}/healthz`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${baseUrl}/rpc/v1`, { method: 'GET' })).status, 405);
    assert.equal((await fetch(`${baseUrl}/other`, { method: 'POST' })).status, 404);

    // Chamada legítima via client
    const client = createOracleRpcClient({
      baseUrl, keyId: 'k1', secret: SECRET, allowInsecureLoopbackForTest: true
    });
    const res = await client.call({
      op: 'cart.save',
      requestId: 'req-cart-1',
      epoch: 2,
      market: 'brl',
      params: { customerEmail: 'pii@example.invalid', phone: '5511999999999' }
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, { saved: true });
    assert.equal(executedCount, 1);

    // Idempotência por requestId com mesmos parâmetros não reexecuta handler
    const resReplayReqId = await client.call({
      op: 'cart.save',
      requestId: 'req-cart-1',
      epoch: 2,
      market: 'brl',
      params: { phone: '5511999999999', customerEmail: 'pii@example.invalid' }
    });
    assert.equal(resReplayReqId.ok, true);
    assert.equal(executedCount, 1);

    // Mesmo requestId com params diferentes -> 409 request_id_conflict (uncertain=true)
    await assert.rejects(
      () => client.call({
        op: 'cart.save',
        requestId: 'req-cart-1',
        epoch: 2,
        market: 'brl',
        params: { customerEmail: 'other@example.invalid' }
      }),
      (err) => err.status === 409 && err.message === 'rpc_request_id_conflict' && err.uncertain === true && err.noSideEffect === false
    );
    assert.equal(executedCount, 1);

    // Logs estruturados não vazam PII nem segredo
    const logsText = JSON.stringify(logs);
    assert.ok(!logsText.includes('pii@example.invalid'));
    assert.ok(!logsText.includes('5511999999999'));
    assert.ok(!logsText.includes(SECRET));

    // Replay do mesmo nonce -> 401
    const rawBody = JSON.stringify({ op: 'health.ping', requestId: 'req-replay', epoch: 2, market: 'shared', params: {} });
    const ts = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const sig = signRpcRequest({ secret: SECRET, timestamp: ts, nonce, rawBody });
    const headers = {
      'content-type': 'application/json',
      'x-tb-rpc-key-id': 'k1',
      'x-tb-rpc-timestamp': ts,
      'x-tb-rpc-nonce': nonce,
      'x-tb-rpc-signature': sig
    };
    assert.equal((await fetch(`${baseUrl}/rpc/v1`, { method: 'POST', headers, body: rawBody })).status, 200);
    assert.equal((await fetch(`${baseUrl}/rpc/v1`, { method: 'POST', headers, body: rawBody })).status, 401);

    // Timestamp expirado (> 120s) -> 401
    const oldTs = String(Date.now() - 125_000);
    const oldNonce = crypto.randomBytes(16).toString('hex');
    const oldSig = signRpcRequest({ secret: SECRET, timestamp: oldTs, nonce: oldNonce, rawBody });
    const oldRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        ...headers,
        'x-tb-rpc-timestamp': oldTs,
        'x-tb-rpc-nonce': oldNonce,
        'x-tb-rpc-signature': oldSig
      },
      body: rawBody
    });
    assert.equal(oldRes.status, 401);

    // Epoch divergente -> 409 com err.noSideEffect = true, err.uncertain = false
    await assert.rejects(
      () => client.call({ op: 'cart.save', requestId: 'req-bad-epoch', epoch: 1, market: 'brl', params: {} }),
      (err) => err.status === 409 && err.noSideEffect === true && err.uncertain === false
    );

    // Op fora da allowlist e SQL bruto -> 400 com noSideEffect = true
    const badOpBody = JSON.stringify({ op: 'SELECT 1', requestId: 'req-sql', epoch: 2, market: 'brl', params: {} });
    const badOpNonce = crypto.randomBytes(16).toString('hex');
    const badOpRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        ...headers,
        'x-tb-rpc-nonce': badOpNonce,
        'x-tb-rpc-signature': signRpcRequest({ secret: SECRET, timestamp: ts, nonce: badOpNonce, rawBody: badOpBody })
      },
      body: badOpBody
    });
    assert.equal(badOpRes.status, 400);

    await assert.rejects(
      () => client.call({
        op: 'cart.save', requestId: 'req-raw-sql', epoch: 2, market: 'brl',
        params: { sql: 'SELECT * FROM cart_checkouts' }
      }),
      (err) => err.status === 400 && err.noSideEffect === true && err.uncertain === false
    );

    // JSON inválido -> 400
    const badJson = '{invalid';
    const badJsonNonce = crypto.randomBytes(16).toString('hex');
    const badJsonRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        ...headers,
        'x-tb-rpc-nonce': badJsonNonce,
        'x-tb-rpc-signature': signRpcRequest({ secret: SECRET, timestamp: ts, nonce: badJsonNonce, rawBody: badJson })
      },
      body: badJson
    });
    assert.equal(badJsonRes.status, 400);

    // Body > maxBodyBytes -> 413
    const hugeBody = JSON.stringify({ op: 'health.ping', requestId: 'req-huge', epoch: 2, market: 'shared', params: { pad: 'x'.repeat(700) } });
    const hugeNonce = crypto.randomBytes(16).toString('hex');
    const hugeRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        ...headers,
        'x-tb-rpc-nonce': hugeNonce,
        'x-tb-rpc-signature': signRpcRequest({ secret: SECRET, timestamp: ts, nonce: hugeNonce, rawBody: hugeBody })
      },
      body: hugeBody
    });
    assert.equal(hugeRes.status, 413);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('cliente nunca faz auto-retry e marca timeout/5xx/JSON inválido como uncertain=true com requestId', async () => {
  for (const mode of ['timeout', 'reset', 'http500', 'badjson']) {
    let attempts = 0;
    const client = createOracleRpcClient({
      baseUrl: 'https://oracle.example.invalid',
      keyId: 'k1',
      secret: SECRET,
      timeoutMs: 30,
      fetchFn: async (_url, init) => {
        attempts += 1;
        if (mode === 'timeout') {
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          });
        }
        if (mode === 'reset') throw new Error('ECONNRESET');
        if (mode === 'http500') return new Response('{"ok":false}', { status: 503 });
        return new Response('not-json', { status: 200 });
      }
    });

    await assert.rejects(
      () => client.call({ op: 'webhook.brl.claim', requestId: `req-${mode}`, epoch: 1, market: 'brl', params: {} }),
      (err) => err.uncertain === true && err.noSideEffect === false && err.requestId === `req-${mode}`
    );
    assert.equal(attempts, 1);
  }
});

test('P0-2: idempotency cache reserva in_flight, valida meta completa e limita maxEntryBytes/maxTotalBytes', () => {
  const t = 10_000;
  const cache = createRpcIdempotencyCache({
    maxEntries: 10,
    maxEntryBytes: 64,
    maxTotalBytes: 128,
    ttlMs: 5000,
    now: () => t
  });
  const m1 = { keyId: 'k1', op: 'cart.save', epoch: 2, market: 'brl', paramsHash: 'a'.repeat(64) };
  assert.equal(cache.begin('r1', m1).status, 'new');
  assert.equal(cache.begin('r1', m1).status, 'in_flight');
  assert.equal(cache.begin('r1', { ...m1, keyId: 'k2' }).status, 'conflict');
  assert.equal(cache.begin('r1', { ...m1, market: 'usd' }).status, 'conflict');
  assert.equal(cache.begin('r1', { ...m1, paramsHash: 'b'.repeat(64) }).status, 'conflict');

  // Resposta acima de maxEntryBytes vira marcador oversized sem estourar memória
  cache.complete('r1', m1, { status: 200, bodyJson: JSON.stringify({ big: 'x'.repeat(200) }) });
  const replayOversized = cache.begin('r1', m1);
  assert.equal(replayOversized.status, 'replay');
  assert.equal(replayOversized.entry.oversized, true);
  assert.equal(replayOversized.entry.bodyJson, null);

  // maxTotalBytes despeja entradas finalizadas antigas, mas não in_flight
  const m2 = { ...m1, paramsHash: 'c'.repeat(64) };
  const m3 = { ...m1, paramsHash: 'd'.repeat(64) };
  assert.equal(cache.begin('r2', m2).status, 'new');
  cache.complete('r2', m2, { status: 200, bodyJson: '{"a":"' + '1'.repeat(50) + '"}' });
  assert.equal(cache.begin('r3', m3).status, 'new');
  cache.complete('r3', m3, { status: 200, bodyJson: '{"a":"' + '2'.repeat(50) + '"}' });
  assert.equal(cache.begin('r4', { ...m1, paramsHash: 'e'.repeat(64) }).status, 'new');
  cache.complete('r4', { ...m1, paramsHash: 'e'.repeat(64) }, { status: 200, bodyJson: '{"a":"' + '3'.repeat(50) + '"}' });
  assert.equal(cache.begin('r2', m2).status, 'new'); // despejada por maxTotalBytes

  // Abort remove apenas se in_flight e meta coincidir
  assert.equal(cache.abort('r4', { ...m1, paramsHash: 'e'.repeat(64) }), false);
  assert.equal(cache.abort('r2', { ...m1, keyId: 'wrong' }), false);
  assert.equal(cache.abort('r2', m2), true);
  assert.equal(cache.begin('r2', m2).status, 'new');
});

test('P0-2/P1-1: servidor exige getOwnershipEpoch, headersTimeout > keepAliveTimeout, in_flight 409, timeout de handler, chave vazia, sanitização CR/LF e catch 500', async () => {
  // Exigir getOwnershipEpoch função
  assert.throws(() => createOracleRpcServer({ keysById: { k1: SECRET } }));

  let releaseHandler;
  let calls = 0;
  let shouldThrowEpoch = false;
  const { server, baseUrl, logs } = await startTestServer({
    keysById: { k1: SECRET, empty: '' },
    getOwnershipEpoch: () => {
      if (shouldThrowEpoch) throw new Error('epoch_boom');
      return 2;
    },
    handlerTimeoutMs: 60,
    handlers: {
      'cart.save': async () => {
        calls += 1;
        await new Promise((resolve) => { releaseHandler = resolve; });
        return { saved: true };
      }
    }
  });
  try {
    assert.ok(server.headersTimeout > server.keepAliveTimeout);
    assert.equal(server.headersTimeout, 6000);

    // Chave vazia em keysById -> 401 auth_misconfigured
    const bodyStr = JSON.stringify({ op: 'health.ping', requestId: 'req-empty', epoch: 2, market: 'shared', params: {} });
    const ts = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const emptyRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tb-rpc-key-id': 'empty',
        'x-tb-rpc-timestamp': ts,
        'x-tb-rpc-nonce': nonce,
        'x-tb-rpc-signature': signRpcRequest({ secret: 'dummy', timestamp: ts, nonce, rawBody: bodyStr })
      },
      body: bodyStr
    });
    assert.equal(emptyRes.status, 401);

    // Retry simultâneo enquanto handler está in_flight -> 409 request_in_flight e apenas 1 execução
    const client = createOracleRpcClient({
      baseUrl, keyId: 'k1', secret: SECRET, allowInsecureLoopbackForTest: true, timeoutMs: 500
    });
    const first = client.call({ op: 'cart.save', requestId: 'req-inflight', epoch: 2, market: 'brl', params: { x: 1 } });
    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(
      () => client.call({ op: 'cart.save', requestId: 'req-inflight', epoch: 2, market: 'brl', params: { x: 1 } }),
      (err) => err.status === 409 && err.message === 'rpc_request_in_flight' && err.uncertain === true && err.noSideEffect === false
    );
    // Primeira requisição sofre handlerTimeoutMs (60ms) -> 504
    await assert.rejects(
      () => first,
      (err) => err.status === 504 && err.uncertain === true && err.noSideEffect === false
    );
    assert.equal(calls, 1);
    releaseHandler?.();
    await new Promise((r) => setTimeout(r, 20));

    // Erro em getOwnershipEpoch -> 500 sanitizado sem derrubar servidor
    shouldThrowEpoch = true;
    await assert.rejects(
      () => client.call({ op: 'health.ping', requestId: 'req-ep-err', epoch: 2, market: 'shared', params: {} }),
      (err) => err.status === 500 && err.uncertain === true
    );
    shouldThrowEpoch = false;

    // Sanitização CR/LF em logs para requestId/op malicioso
    const crlfBody = JSON.stringify({ op: 'bad\r\nop', requestId: 'id\r\nforged', epoch: 2, market: 'shared', params: {} });
    const n2 = crypto.randomBytes(16).toString('hex');
    const crlfRes = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tb-rpc-key-id': 'k1',
        'x-tb-rpc-timestamp': String(Date.now()),
        'x-tb-rpc-nonce': n2,
        'x-tb-rpc-signature': signRpcRequest({ secret: SECRET, timestamp: String(Date.now()), nonce: n2, rawBody: crlfBody })
      },
      body: crlfBody
    });
    assert.equal(crlfRes.status, 400);
    for (const log of logs) {
      for (const field of ['op', 'requestId', 'errCode']) {
        if (log[field] !== null) assert.equal(/[\r\n]/.test(log[field]), false);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('P1-2: cliente usa redirect error, rejeita path != /, limita maxResponseBytes, mantém timeout no body e valida requestId', async () => {
  assert.throws(() => createOracleRpcClient({
    baseUrl: 'https://oracle.example.invalid/api', keyId: 'k1', secret: SECRET
  }));

  let seenRedirect;
  const client = createOracleRpcClient({
    baseUrl: 'https://oracle.example.invalid',
    keyId: 'k1',
    secret: SECRET,
    maxResponseBytes: 64,
    timeoutMs: 40,
    fetchFn: async (_url, init) => {
      seenRedirect = init.redirect;
      return new Response(JSON.stringify({ ok: true, requestId: 'wrong-id', result: {} }), { status: 200 });
    }
  });
  await assert.rejects(
    () => client.call({ op: 'health.ping', requestId: 'expected-id', epoch: 1, market: 'shared', params: {} }),
    (err) => err.message === 'rpc_request_id_mismatch' && err.uncertain === true
  );
  assert.equal(seenRedirect, 'error');

  // Resposta acima de maxResponseBytes
  const bigClient = createOracleRpcClient({
    baseUrl: 'https://oracle.example.invalid',
    keyId: 'k1',
    secret: SECRET,
    maxResponseBytes: 32,
    fetchFn: async () => new Response(JSON.stringify({ ok: true, requestId: 'r-big', result: 'x'.repeat(100) }), { status: 200 })
  });
  await assert.rejects(
    () => bigClient.call({ op: 'health.ping', requestId: 'r-big', epoch: 1, market: 'shared', params: {} }),
    (err) => err.message === 'rpc_response_too_large' && err.uncertain === true
  );

  // Timeout ativo durante leitura de response.text()/body
  const slowBodyClient = createOracleRpcClient({
    baseUrl: 'https://oracle.example.invalid',
    keyId: 'k1',
    secret: SECRET,
    timeoutMs: 30,
    fetchFn: async (_url, init) => ({
      status: 200,
      ok: true,
      headers: new Headers(),
      async text() {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
    })
  });
  await assert.rejects(
    () => slowBodyClient.call({ op: 'health.ping', requestId: 'r-slow', epoch: 1, market: 'shared', params: {} }),
    (err) => err.uncertain === true && err.noSideEffect === false
  );

  // 409 request_id_conflict e request_in_flight -> uncertain=true, noSideEffect=false; epoch_mismatch -> noSideEffect=true
  for (const [errorCode, expectedNoSideEffect] of [
    ['request_id_conflict', false],
    ['request_in_flight', false],
    ['epoch_mismatch', true]
  ]) {
    const c409 = createOracleRpcClient({
      baseUrl: 'https://oracle.example.invalid',
      keyId: 'k1',
      secret: SECRET,
      fetchFn: async () => new Response(JSON.stringify({ ok: false, error: errorCode }), { status: 409 })
    });
    await assert.rejects(
      () => c409.call({ op: 'cart.save', requestId: `r-${errorCode}`, epoch: 1, market: 'brl', params: {} }),
      (err) => err.status === 409 && err.noSideEffect === expectedNoSideEffect && err.uncertain === !expectedNoSideEffect
    );
  }
});

test('Final Polish B: hasForbiddenKeys memoiza DAG sem explosão, cache respeita oversized=true e callback tardio preserva erro', async () => {
  const { hasForbiddenKeys } = await import('../netlify/functions/lib/oracle-rpc-protocol.mjs');
  // DAG de 10 chaves x 8 níveis: sem memoização explodiria em 10^8 visitas!
  let node = { leaf: 'ok' };
  for (let lvl = 0; lvl < 7; lvl += 1) {
    const parent = {};
    for (let k = 0; k < 10; k += 1) parent[`k${k}`] = node;
    node = parent;
  }
  const t0 = Date.now();
  assert.equal(hasForbiddenKeys(node), false);
  assert.ok(Date.now() - t0 < 500, 'DAG memoization must prevent exponential blowup');

  // Ciclo real continua bloqueado
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(hasForbiddenKeys(cyclic), true);

  // Cache respeita oversized: true explícito mesmo com bodyJson curto
  const cache = createRpcIdempotencyCache();
  const meta = { keyId: 'k1', op: 'cart.save', epoch: 1, market: 'brl', paramsHash: 'b'.repeat(64) };
  assert.equal(cache.begin('req-ov', meta).status, 'new');
  assert.equal(cache.complete('req-ov', meta, { status: 500, bodyJson: '{"ok":false}', oversized: true }), true);
  const replayOv = cache.begin('req-ov', meta);
  assert.equal(replayOv.status, 'replay');
  assert.equal(replayOv.entry.oversized, true);
  assert.equal(replayOv.entry.bodyJson, null);

  // Callback tardio rejeitando com journal_append_failed grava oversized=true sem abortar
  const srvCache = createRpcIdempotencyCache();
  let releaseLate;
  const lateGate = new Promise((_res, rej) => { releaseLate = rej; });
  const { server, baseUrl } = await startTestServer({
    handlerTimeoutMs: 25,
    idempotencyCache: srvCache,
    handlers: {
      'cart.save': async () => lateGate
    }
  });
  try {
    const payload = JSON.stringify({ op: 'cart.save', requestId: 'req-late-j', epoch: 2, market: 'brl', params: {} });
    const ts = String(Date.now());
    const nonce = 'nonce_late_journal_01';
    const sig = signRpcRequest({ secret: SECRET, timestamp: ts, nonce, rawBody: payload });
    const r1 = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tb-rpc-key-id': 'k1', 'x-tb-rpc-timestamp': ts, 'x-tb-rpc-nonce': nonce, 'x-tb-rpc-signature': sig },
      body: payload
    });
    assert.equal(r1.status, 504);

    releaseLate(Object.assign(new Error('journal failed'), { code: 'journal_append_failed' }));
    await new Promise((r) => setTimeout(r, 30));

    const ts2 = String(Date.now());
    const nonce2 = 'nonce_late_journal_02';
    const sig2 = signRpcRequest({ secret: SECRET, timestamp: ts2, nonce: nonce2, rawBody: payload });
    const r2 = await fetch(`${baseUrl}/rpc/v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tb-rpc-key-id': 'k1', 'x-tb-rpc-timestamp': ts2, 'x-tb-rpc-nonce': nonce2, 'x-tb-rpc-signature': sig2 },
      body: payload
    });
    assert.equal(r2.status, 409);
    assert.equal((await r2.json()).error, 'response_not_cached');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
