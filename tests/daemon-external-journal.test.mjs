import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildDaemonConfig,createDaemonRuntime} from '../tools/oracle-rpc-daemon.mjs';
import {createMemoryJournalStore} from '../netlify/functions/lib/encrypted-journal.mjs';

const env={TB_ORACLE_PG_URL:'postgresql://lab:lab@127.0.0.1:15434/lab',TB_ORACLE_RPC_KEYS_JSON:JSON.stringify({lab:'x'.repeat(32)}),TB_JOURNAL_KEY_B64:crypto.randomBytes(32).toString('base64'),TB_STATE_DIR:os.tmpdir(),TB_ORACLE_EPOCH_SOURCE:'blobs',TB_NETLIFY_SITE_ID:'fake-site',TB_NETLIFY_BLOBS_TOKEN:'fake-token'};
test('production ownership requires external journal mode',()=>{
  const cfg=buildDaemonConfig(env);
  assert.equal(cfg.journalSource,'blobs');
});
test('production cannot silently select local-only journal',()=>{
  assert.throws(()=>buildDaemonConfig({...env,TB_ORACLE_JOURNAL_SOURCE:'file'}),/external|blobs/i);
});
test('external journal fails closed without credentials',()=>{
  assert.throws(()=>buildDaemonConfig({...env,TB_NETLIFY_BLOBS_TOKEN:''}),/credentials|token/i);
});
test('daemon uses configured external store, not server-local journal',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tb-external-journal-'));
  const cfg=buildDaemonConfig({...env,TB_STATE_DIR:tmp});
  const journal=createMemoryJournalStore();
  let used=false;
  let runtime;
  try {
    runtime=await createDaemonRuntime(cfg,{
      getSqlClientFn:()=>()=>{},closeSqlClientFn:async()=>{},
      ensureCartSchemaFn:async()=>{},ensureBrlDeliverySchemaFn:async()=>{},ensureUsdDeliverySchemaFn:async()=>{},
      createBlobJournalStoreFn:()=>{used=true;return journal;},
      getExternalBlobStoreFn:async()=>({}),
      createBlobOwnershipStoreFn:()=>({}),readOwnershipStateFn:async()=>({state:null}),
      createOracleRpcHandlersFn:({journalStore})=>{assert.equal(journalStore,journal);return {};},
      createOracleRpcServerFn:()=>({listening:false}),
    });
    assert.equal(used,true);
    assert.equal(runtime.journalStore,journal);
    assert.equal(fs.existsSync(path.join(tmp,'journal.ndjson')),false);
  } finally {await runtime?.stop();fs.rmSync(tmp,{recursive:true,force:true});}
});
