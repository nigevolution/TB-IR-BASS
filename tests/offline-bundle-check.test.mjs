import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const FUNCTIONS_DIR = path.join(ROOT, 'netlify', 'functions');

function collectRelativeImports(filePath, visited = new Set()) {
  if (visited.has(filePath) || !fs.existsSync(filePath)) return visited;
  visited.add(filePath);
  const src = fs.readFileSync(filePath, 'utf8');
  const re = /(?:import|export)\s+(?:[^'"]+\s+from\s+)?['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  let match;
  while ((match = re.exec(src)) !== null) {
    const spec = match[1] || match[2];
    const resolved = path.resolve(path.dirname(filePath), spec);
    collectRelativeImports(resolved, visited);
  }
  return visited;
}

test('offline bundle: netlify.toml declares esbuild and external_node_modules=["pg"]', () => {
  const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
  assert.match(toml, /\[functions\][\s\S]*?node_bundler\s*=\s*"esbuild"/);
  assert.match(toml, /external_node_modules\s*=\s*\[\s*"pg"\s*\]/);
});

test('offline bundle: all Netlify entrypoints and oracle-rpc-daemon pass node --check', () => {
  const files = [
    path.join(FUNCTIONS_DIR, 'cakto-webhook.js'),
    path.join(FUNCTIONS_DIR, 'cakto-webhook-usd.js'),
    path.join(FUNCTIONS_DIR, 'create-cart-checkout.mjs'),
    path.join(FUNCTIONS_DIR, 'create-cart-checkout-usd.mjs'),
    path.join(FUNCTIONS_DIR, 'reconcile-brl-deliveries.mjs'),
    path.join(FUNCTIONS_DIR, 'reconcile-usd-deliveries.mjs'),
    path.join(FUNCTIONS_DIR, 'verify-buyer.mjs'),
    path.join(ROOT, 'tools', 'oracle-rpc-daemon.mjs')
  ];
  for (const file of files) {
    const res = spawnSync('node', ['--check', file], { encoding: 'utf8' });
    assert.equal(res.status, 0, `Syntax failure in ${file}: ${res.stderr}`);
  }
});

test('offline bundle: Netlify functions do NOT pull daemon/server/journal-file modules', () => {
  const entrypoints = [
    'cakto-webhook.js',
    'cakto-webhook-usd.js',
    'create-cart-checkout.mjs',
    'create-cart-checkout-usd.mjs',
    'reconcile-brl-deliveries.mjs',
    'reconcile-usd-deliveries.mjs'
  ];
  for (const ep of entrypoints) {
    const graph = [...collectRelativeImports(path.join(FUNCTIONS_DIR, ep))];
    const names = graph.map((p) => path.basename(p));
    for (const forbidden of ['oracle-rpc-daemon.mjs', 'oracle-rpc-server.mjs', 'oracle-rpc-handlers.mjs', 'oracle-rpc-idempotency-store.mjs']) {
      assert.equal(names.includes(forbidden), false, `${ep} must not import ${forbidden}`);
    }
  }
});

test('offline bundle: runtime modules are actually wired (no disconnected RPC/journal)', () => {
  const adapterSrc = fs.readFileSync(path.join(FUNCTIONS_DIR, 'lib', 'delivery-backend-adapter.mjs'), 'utf8');
  assert.match(adapterSrc, /createOracleRpcClient/);
  assert.doesNotMatch(adapterSrc, /127\.0\.0\.1|localhost/);

  const handlersSrc = fs.readFileSync(path.join(FUNCTIONS_DIR, 'lib', 'oracle-rpc-handlers.mjs'), 'utf8');
  assert.match(handlersSrc, /appendJournalEntry/);

  const daemonSrc = fs.readFileSync(path.join(ROOT, 'tools', 'oracle-rpc-daemon.mjs'), 'utf8');
  assert.match(daemonSrc, /createOracleRpcServer/);
  assert.match(daemonSrc, /createOracleRpcHandlers/);
  assert.match(daemonSrc, /createPersistentRpcIdempotencyStore/);
  assert.match(daemonSrc, /createFileJournalStore/);

  for (const file of [
    'cakto-webhook-usd.js',
    'create-cart-checkout.mjs',
    'create-cart-checkout-usd.mjs',
    'reconcile-brl-deliveries.mjs',
    'reconcile-usd-deliveries.mjs',
    'lib/cakto-webhook-processor.mjs'
  ]) {
    const src = fs.readFileSync(path.join(FUNCTIONS_DIR, file), 'utf8');
    assert.match(src, /resolveDeliveryAdapter|delivery-backend-adapter\.mjs/, `${file} must wire delivery-backend-adapter.mjs`);
  }
});

test('offline bundle: db.mjs blocks loopback PG inside Netlify when TB_ORACLE_SERVICE_URL or NETLIFY is set', async () => {
  const prev = {
    TB_SQL_BACKEND: process.env.TB_SQL_BACKEND,
    TB_ORACLE_PG_URL: process.env.TB_ORACLE_PG_URL,
    TB_ORACLE_SERVICE_URL: process.env.TB_ORACLE_SERVICE_URL,
    NETLIFY: process.env.NETLIFY
  };
  try {
    process.env.TB_SQL_BACKEND = 'oracle-local';
    process.env.TB_ORACLE_PG_URL = 'postgresql://app:fake@127.0.0.1:5432/tb';
    process.env.TB_ORACLE_SERVICE_URL = 'https://oracle.example.invalid';
    delete process.env.NETLIFY;
    const { getSqlClient } = await import('../netlify/functions/lib/db.mjs');
    assert.throws(() => getSqlClient(), /HTTPS RPC/i);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
