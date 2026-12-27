import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const funcsLib = path.join(root, 'netlify', 'functions', 'lib');

function extractSpecifiers(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const specifiers = [];
  const staticRe = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    let m;
    while ((m = re.exec(src)) !== null) {
      specifiers.push(m[1]);
    }
  }
  return specifiers;
}

function collectDependencyGraph(entryPath) {
  const visited = new Set();
  const external = new Set();
  const queue = [entryPath];
  while (queue.length > 0) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const spec of extractSpecifiers(current)) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = path.resolve(path.dirname(current), spec);
        if (fs.existsSync(target)) queue.push(target);
      } else {
        external.add(spec);
      }
    }
  }
  return { visited, external };
}

test('verify-buyer -> buyer-verification -> cakto-client -> brl-cakto-client não importa db.mjs, pg nem neon', () => {
  const entry = path.join(root, 'netlify', 'functions', 'verify-buyer.mjs');
  const { visited, external } = collectDependencyGraph(entry);
  const visitedBases = [...visited].map((p) => path.relative(root, p));

  assert.ok(visitedBases.includes('netlify/functions/lib/buyer-verification.mjs'));
  assert.ok(visitedBases.includes('netlify/functions/lib/cakto-client.mjs'));
  assert.ok(visitedBases.includes('netlify/functions/lib/brl-cakto-client.mjs'));
  assert.ok(visitedBases.includes('netlify/functions/lib/env.mjs'));
  assert.equal(visitedBases.some((p) => p.endsWith('/db.mjs')), false, `não deveria importar db.mjs: ${visitedBases.join(', ')}`);
  assert.equal(external.has('pg'), false, 'não deveria importar pg');
  assert.equal(external.has('@neondatabase/serverless'), false, 'não deveria importar @neondatabase/serverless');

  const usdSpecs = extractSpecifiers(path.join(funcsLib, 'usd-cakto-client.mjs'));
  assert.ok(usdSpecs.includes('./env.mjs'));
  assert.equal(usdSpecs.includes('./db.mjs'), false);
});

test('env.mjs e db.mjs compartilham a mesma função getEnv', async () => {
  const envMod = await import('../netlify/functions/lib/env.mjs');
  const dbMod = await import('../netlify/functions/lib/db.mjs');
  assert.equal(typeof envMod.getEnv, 'function');
  assert.equal(dbMod.getEnv, envMod.getEnv);
});

async function withGuard(promise, label, ms = 400) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: não abortou dentro de ${ms}ms`)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('cakto-client.mjs aplica timeout AbortController em getCaktoAccessToken e caktoRequest', async () => {
  const { getCaktoAccessToken, fetchCaktoOrder } = await import('../netlify/functions/lib/cakto-client.mjs');

  let seenSignalToken = null;
  const hangingFetch = (_url, init) => {
    seenSignalToken = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  await assert.rejects(
    withGuard(getCaktoAccessToken(hangingFetch, { clientId: 'timeout-id', clientSecret: 'timeout-sec' }, 60), 'getCaktoAccessToken'),
    (err) => err?.isTimeout === true || /timed out/i.test(err?.message || '')
  );
  assert.ok(seenSignalToken instanceof AbortSignal);

  let seenSignalReq = null;
  const hangingReqFetch = (_url, init) => {
    seenSignalReq = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
  await assert.rejects(
    withGuard(fetchCaktoOrder('tok', 'ord-1', hangingReqFetch, 60), 'fetchCaktoOrder'),
    (err) => err?.isTimeout === true || /timed out/i.test(err?.message || '')
  );
  assert.ok(seenSignalReq instanceof AbortSignal);
});

test('buyer-verification.mjs aplica timeout AbortController em fetchFn', async () => {
  const { handleVerifyBuyerRequest } = await import('../netlify/functions/lib/buyer-verification.mjs');

  let seenSignal = null;
  const hangingFetch = (_url, init) => {
    seenSignal = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  const res = await withGuard(
    handleVerifyBuyerRequest(
      {
        headers: { authorization: 'Bearer test-tok' },
        body: JSON.stringify({ phone: '+55 75 98178-7763' })
      },
      {
        verifyToken: 'test-tok',
        getAccessToken: async () => 'cakto-tok',
        fetchFn: hangingFetch,
        timeoutMs: 60
      }
    ),
    'handleVerifyBuyerRequest'
  );
  assert.equal(res.statusCode, 502);
  const body = JSON.parse(res.body);
  assert.equal(body.error, 'cakto_lookup_failed');
  assert.match(body.message, /timed out/i);
  assert.ok(seenSignal instanceof AbortSignal);
});
