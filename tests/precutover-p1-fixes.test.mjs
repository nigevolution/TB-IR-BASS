import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { runWhenBackendActive } from '../netlify/functions/lib/backend-ownership.mjs';
import { createMemoryOwnershipStore } from '../netlify/functions/lib/ownership-controller.mjs';
import { bootstrapOwnership } from '../tools/failover-ctl.mjs';
import { peekDeliveryWake } from '../netlify/functions/lib/delivery-wake-gate.mjs';
import { createOracleRpcClient } from '../netlify/functions/lib/oracle-rpc-client.mjs';
import { appendJournalEntry, createBlobJournalStore } from '../netlify/functions/lib/encrypted-journal.mjs';

test('P1-1: idle wake gate skips CAS acquire/release PUTs (1 GET total)', async () => {
  const baseStore = createMemoryOwnershipStore();
  await bootstrapOwnership({ store: baseStore, backend: 'oracle-local', epoch: 2 });
  let gets = 0;
  let sets = 0;
  const countedStore = {
    key: baseStore.key,
    async getWithMetadata(...args) { gets += 1; return baseStore.getWithMetadata(...args); },
    async setJSON(...args) { sets += 1; return baseStore.setJSON(...args); }
  };
  const nowMs = Date.now();
  const wakeStore = {
    async getWithMetadata() {
      return {
        data: { version: 1, nextDueAt: null, lastScanAt: nowMs - 10_000, armedAt: null, epoch: 2 },
        etag: 'w1'
      };
    }
  };
  let ran = false;
  const res = await runWhenBackendActive({
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    store: countedStore,
    selectActiveBackend: true,
    shouldAcquire: async ({ epoch, backend }) => (
      await peekDeliveryWake('brl', { store: wakeStore, nowMs, backend, epoch })
    ).shouldWake,
    run: async () => { ran = true; return { ok: true, claimed: 0 }; }
  });
  assert.equal(res.ok, true);
  assert.equal(res.skipped, 'idle');
  assert.equal(ran, false);
  assert.equal(gets, 1);
  assert.equal(sets, 0);
});

test('P1-1: due or epoch-changed wake gate acquires CAS and runs normally', async () => {
  const baseStore = createMemoryOwnershipStore();
  await bootstrapOwnership({ store: baseStore, backend: 'oracle-local', epoch: 2 });
  let sets = 0;
  const countedStore = {
    key: baseStore.key,
    async getWithMetadata(...args) { return baseStore.getWithMetadata(...args); },
    async setJSON(...args) { sets += 1; return baseStore.setJSON(...args); }
  };
  const nowMs = Date.now();
  const staleEpochWakeStore = {
    async getWithMetadata() {
      return {
        data: { version: 1, nextDueAt: null, lastScanAt: nowMs - 10_000, armedAt: null, epoch: 1 },
        etag: 'w1'
      };
    }
  };
  let ran = false;
  const res = await runWhenBackendActive({
    mode: 'managed',
    backend: 'oracle-local',
    market: 'brl',
    store: countedStore,
    selectActiveBackend: true,
    shouldAcquire: async ({ epoch, backend }) => (
      await peekDeliveryWake('brl', { store: staleEpochWakeStore, nowMs, backend, epoch })
    ).shouldWake,
    run: async () => { ran = true; return { ok: true, claimed: 1 }; }
  });
  assert.equal(res.ok, true);
  assert.equal(ran, true);
  assert.equal(sets, 2); // acquire + release
});

test('P1-2: 503 ownership_epoch_unavailable is noSideEffect=true while generic 503 stays uncertain=true', async () => {
  const secret = crypto.randomBytes(32).toString('hex');
  const makeClient = (bodyObj) => createOracleRpcClient({
    baseUrl: 'https://rpc.example.invalid',
    keyId: 'k1',
    secret,
    fetchFn: async (_url, init) => {
      const req = JSON.parse(init.body);
      return new Response(JSON.stringify({ ...bodyObj, requestId: req.requestId }), {
        status: 503,
        headers: { 'content-type': 'application/json' }
      });
    }
  });

  const fencedClient = makeClient({ ok: false, error: 'ownership_epoch_unavailable' });
  await assert.rejects(
    () => fencedClient.call({ op: 'cart.find', epoch: 1, market: 'brl', params: { cartKey: 'k', priceCents: 100 } }),
    (err) => err.status === 503 && err.noSideEffect === true && err.uncertain === false && err.message === 'rpc_ownership_epoch_unavailable'
  );

  const proxy503Client = makeClient({ ok: false, error: 'upstream_timeout' });
  await assert.rejects(
    () => proxy503Client.call({ op: 'cart.find', epoch: 1, market: 'brl', params: { cartKey: 'k', priceCents: 100 } }),
    (err) => err.status === 503 && err.noSideEffect === false && err.uncertain === true
  );
});

test('P1-3: concurrent appendJournalEntry calls serialize cleanly with sequential seq and CAS retry', async () => {
  const data = new Map();
  let etagCounter = 0;
  let injectedCasFailure = false;
  const blobStore = {
    async getWithMetadata(k) {
      const item = data.get(k);
      return item ? { data: structuredClone(item.data), etag: item.etag } : null;
    },
    async get(k) {
      const item = data.get(k);
      return item ? structuredClone(item.data) : null;
    },
    async setJSON(k, v, opts = {}) {
      if (k.endsWith('head.json') && !injectedCasFailure && data.has(k)) {
        injectedCasFailure = true;
        // Simulate a real competing writer advancing head.json to seq+1 before our CAS lands
        const curHead = data.get(k).data;
        etagCounter += 1;
        data.set(k, {
          data: { ...curHead, seq: curHead.seq + 1, hash: 'f'.repeat(64) },
          etag: `e${etagCounter}`
        });
        return { modified: false };
      }
      const cur = data.get(k);
      if (opts.onlyIfNew && cur) return { modified: false };
      if (opts.onlyIfMatch && (!cur || cur.etag !== opts.onlyIfMatch)) return { modified: false };
      etagCounter += 1;
      const etag = `e${etagCounter}`;
      data.set(k, { data: structuredClone(v), etag });
      return { modified: true, etag };
    },
    async list({ prefix = '' } = {}) {
      return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })), cursor: null };
    }
  };
  const store = createBlobJournalStore({ blobStore });
  const key = crypto.randomBytes(32).toString('base64');
  const [r1, r2, r3] = await Promise.all([
    appendJournalEntry({ store, key, keyId: 'k1', epoch: 2, market: 'brl', opType: 'checkpoint_marker', idempotencyKey: 'm:1', payload: { n: 1 } }),
    appendJournalEntry({ store, key, keyId: 'k1', epoch: 2, market: 'brl', opType: 'checkpoint_marker', idempotencyKey: 'm:2', payload: { n: 2 } }),
    appendJournalEntry({ store, key, keyId: 'k1', epoch: 2, market: 'usd', opType: 'checkpoint_marker', idempotencyKey: 'm:3', payload: { n: 3 } })
  ]);
  assert.deepEqual([r1.seq, r2.seq, r3.seq], [1, 3, 4]);
  assert.equal(injectedCasFailure, true);
  assert.equal(r2.entry.prevHash, 'f'.repeat(64));
  assert.equal(r3.entry.prevHash, r2.entryHash);
});
