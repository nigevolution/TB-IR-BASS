import test from 'node:test';
import assert from 'node:assert/strict';
import {runGatedReconciliation,markDeliveryWake,SAFETY_INTERVAL_MS} from '../netlify/functions/lib/delivery-wake-gate.mjs';
const t=1_800_000_000_000;
function memory(initial=null){let data=initial,etag=initial?'a':null;let n=0;return {async getWithMetadata(){return data===null?null:{data:structuredClone(data),etag}},async setJSON(k,v,opts={}){if(opts.onlyIfMatch&&opts.onlyIfMatch!==etag||opts.onlyIfNew&&data!==null)return{modified:false}; data=structuredClone(v);etag=String(++n);return{modified:true,etag}},get data(){return data}}}
function setup(store,over={}) {let calls=0;let dueCalls=0;return {params:{market:'usd',store,nowMs:t,run:async()=>{calls++;return{ok:true,claimed:0}},nextDue:async()=>{dueCalls++;return null},...over},counts:()=>[calls,dueCalls]}}
const record=(nextDueAt=null,lastScanAt=t-1000)=>({version:1,nextDueAt,lastScanAt,armedAt:null,nonce:'n'});
test('idle queue skips postgres',async()=>{let a=setup(memory(record()));let r=await runGatedReconciliation(a.params);assert.equal(r.skipped,'idle');assert.deepEqual(a.counts(),[0,0])});
test('future due skips postgres',async()=>{let a=setup(memory(record(t+10000)));assert.equal((await runGatedReconciliation(a.params)).skipped,'not_due');assert.deepEqual(a.counts(),[0,0])});
test('first run reconciles and records idle',async()=>{let s=memory();let a=setup(s);await runGatedReconciliation(a.params);assert.deepEqual(a.counts(),[1,1]);assert.equal(s.data.nextDueAt,null);assert.equal(s.data.lastScanAt,t)});
test('safety fallback recovers forgotten marker',async()=>{let a=setup(memory(record(null,t-SAFETY_INTERVAL_MS)));await runGatedReconciliation(a.params);assert.deepEqual(a.counts(),[1,1])});
test('due job executes and records upcoming retry',async()=>{let s=memory(record(t));let a=setup(s,{nextDue:async()=>t+600000});await runGatedReconciliation(a.params);assert.equal(s.data.nextDueAt,t+600000);assert.equal(a.counts()[0],1)});
test('new authorized webhook wakes idle queue; recent mutation cannot be settled',async()=>{let s=memory(record());await markDeliveryWake('usd',{store:s,nowMs:t});let a=setup(s);await runGatedReconciliation(a.params);assert.equal(s.data.nextDueAt,t);assert.equal(s.data.armedAt,t);assert.equal(a.counts()[0],1)});
test('webhook concurrent with reconciliation never loses its wake',async()=>{let s=memory(record(t));await runGatedReconciliation(setup(s,{run:async()=>{await markDeliveryWake('usd',{store:s,nowMs:t+100});return{ok:true,claimed:0}}}).params);assert.equal(s.data.armedAt,t+100);assert.equal(s.data.nextDueAt,t+100)});
test('storage unavailable fails open',async()=>{let a=setup({async getWithMetadata(){throw Error('offline')}});await runGatedReconciliation(a.params);assert.deepEqual(a.counts(),[1,0])});
test('failed reconciliation does not clear pending marker',async()=>{let s=memory(record(t));let a=setup(s,{run:async()=>({ok:false})});await runGatedReconciliation(a.params);assert.equal(s.data.nextDueAt,t)});
test('storage write error does not interrupt an authenticated purchase',async()=>{assert.equal(await markDeliveryWake('brl',{store:{async setJSON(){throw Error('offline')}},nowMs:t}),false)});

import {databaseScope,resolveWakeTarget} from '../netlify/functions/lib/delivery-wake-gate.mjs';
import {nextUsdDeliveryDue,nextBrlDeliveryDue} from '../netlify/functions/lib/delivery-next-due.mjs';
import {processCaktoWebhookEvent} from '../netlify/functions/lib/cakto-webhook-processor.mjs';
import {processUsdWebhookRequest} from '../netlify/functions/cakto-webhook-usd.js';
import {createHmac} from 'node:crypto';
test('database namespaces separate production and preview without password',()=>{
  assert.equal(databaseScope('postgres://user:secret@prod.db/neondb'),databaseScope('postgres://user:other@prod.db/neondb'));
  assert.notEqual(databaseScope('postgres://user:secret@prod.db/neondb'),databaseScope('postgres://user:secret@preview.db/neondb'));
  assert.notEqual(databaseScope('postgres://user:secret@127.0.0.1:5432/tb',{backend:'neon'}),databaseScope('postgres://user:secret@127.0.0.1:5432/tb',{backend:'oracle-local'}));
  assert.notEqual(databaseScope('postgres://user:secret@127.0.0.1:5432/tb',{backend:'oracle-local'}),databaseScope('postgres://user:secret@127.0.0.1:5433/tb',{backend:'oracle-local'}));
  assert.equal(databaseScope('postgres://user:secret@127.0.0.1/tb',{backend:'oracle-local'}),databaseScope('postgres://user:secret@127.0.0.1:5432/tb',{backend:'oracle-local'}));
  assert.ok(databaseScope('https://oracle.internal:8443/api',{backend:'oracle-local'}).length === 20);
  assert.ok(databaseScope('http://127.0.0.1:3001/api',{backend:'oracle-local'}).length === 20);
  assert.throws(()=>databaseScope('https://neon.example/db',{backend:'neon'}),/scope/i);
  assert.throws(()=>databaseScope(''),/scope/i);
  // Porta padrão por protocolo e inclusão do protocolo no scopeInput (P1-7)
  assert.equal(
    databaseScope('http://127.0.0.1/api',{backend:'oracle-local'}),
    databaseScope('http://127.0.0.1:80/api',{backend:'oracle-local'})
  );
  assert.equal(
    databaseScope('https://oracle.internal/api',{backend:'oracle-local'}),
    databaseScope('https://oracle.internal:443/api',{backend:'oracle-local'})
  );
  assert.notEqual(
    databaseScope('http://127.0.0.1:5432/api',{backend:'oracle-local'}),
    databaseScope('https://127.0.0.1:5432/api',{backend:'oracle-local'})
  );
  assert.notEqual(
    databaseScope('postgres://127.0.0.1:5432/api',{backend:'oracle-local'}),
    databaseScope('postgresql://127.0.0.1:5432/api',{backend:'oracle-local'})
  );
});

test('P1-7: normalizeEpoch estrito, epochChanged com safeEpoch null, armedAt futuro e sem unhandledRejection em bounded',async()=>{
  // normalizeEpoch rejeita 0, negativo e MAX_SAFE_INTEGER
  for(const badEpoch of [0,-1,Number.MAX_SAFE_INTEGER]){
    const s=memory();
    await markDeliveryWake('brl',{store:s,nowMs:t,epoch:badEpoch});
    assert.equal(s.data.epoch,null,`epoch inválido ${badEpoch} deve virar null`);
  }
  // safeEpoch === null não confia em marker de outra epoch (fail-open)
  const otherEpochStore=memory({...record(null,t-1000),epoch:4});
  const nullCaller=setup(otherEpochStore,{epoch:null});
  const nullRes=await runGatedReconciliation(nullCaller.params);
  assert.equal(nullRes.skipped,undefined);
  assert.deepEqual(nullCaller.counts(),[1,1]);
  assert.equal(otherEpochStore.data.epoch,null);

  // armedAt no futuro (clock skew) não trava atualização do marker
  const futureArmed=memory({version:1,nextDueAt:t,lastScanAt:t-1000,armedAt:t+60_000,epoch:null,nonce:'n'});
  const futureRun=setup(futureArmed,{nextDue:async()=>t+5000});
  await runGatedReconciliation(futureRun.params);
  assert.equal(futureArmed.data.armedAt,null);
  assert.equal(futureArmed.data.nextDueAt,t+5000);

  // bounded não deixa unhandledRejection quando operação rejeita após timeout
  const unhandled=[];
  const onUnhandled=(err)=>unhandled.push(err);
  process.on('unhandledRejection',onUnhandled);
  const origWarn=console.warn;
  console.warn=()=>{};
  try{
    const s=memory(record(t));
    await runGatedReconciliation(setup(s,{
      nextDue:()=>new Promise((_,reject)=>setTimeout(()=>reject(Error('late boom')),2050))
    }).params);
    await new Promise(r=>setTimeout(r,150));
    assert.equal(unhandled.length,0,`unhandledRejection inesperado: ${unhandled.map(String).join(', ')}`);
  } finally {
    process.off('unhandledRejection',onUnhandled);
    console.warn=origWarn;
  }
});
test('resolveWakeTarget isola oracle-local de NETLIFY_DB_URL e NETLIFY_DATABASE_URL',()=>{
  const saved={
    TB_SQL_BACKEND:process.env.TB_SQL_BACKEND,
    TB_ORACLE_PG_URL:process.env.TB_ORACLE_PG_URL,
    TB_ORACLE_SERVICE_URL:process.env.TB_ORACLE_SERVICE_URL,
    NETLIFY_DB_URL:process.env.NETLIFY_DB_URL,
    NETLIFY_DATABASE_URL:process.env.NETLIFY_DATABASE_URL
  };
  try{
    process.env.TB_SQL_BACKEND='oracle-local';
    delete process.env.TB_ORACLE_PG_URL;
    delete process.env.TB_ORACLE_SERVICE_URL;
    process.env.NETLIFY_DB_URL='postgres://u:p@neon.db/prod';
    process.env.NETLIFY_DATABASE_URL='postgres://u:p@neon-legacy.db/prod';
    assert.throws(()=>resolveWakeTarget(),/scope/i);

    process.env.TB_ORACLE_SERVICE_URL='https://oracle-svc.example/v1';
    const svcTarget=resolveWakeTarget();
    assert.equal(svcTarget.backend,'oracle-local');
    assert.equal(svcTarget.url,'https://oracle-svc.example/v1');
    assert.equal(svcTarget.scope,databaseScope('https://oracle-svc.example/v1',{backend:'oracle-local'}));

    process.env.TB_ORACLE_PG_URL='postgresql://u:p@127.0.0.1:5432/tb';
    const pgTarget=resolveWakeTarget();
    assert.equal(pgTarget.url,'postgresql://u:p@127.0.0.1:5432/tb');

    const neonTarget=resolveWakeTarget({backend:'neon'});
    assert.equal(neonTarget.backend,'neon');
    assert.equal(neonTarget.url,'postgres://u:p@neon.db/prod');
  } finally {
    for(const [k,v] of Object.entries(saved)){
      if(v===undefined)delete process.env[k];else process.env[k]=v;
    }
  }
});
test('epoch grava no wake, força varredura após failover/failback e avisa conflito CAS',async()=>{
  let s=memory(record(null,t-1000));
  await markDeliveryWake('brl',{store:s,nowMs:t,epoch:4});
  assert.equal(s.data.epoch,4);

  let idleStore=memory({...record(null,t-1000),epoch:4});
  let aSame=setup(idleStore,{epoch:4});
  assert.equal((await runGatedReconciliation(aSame.params)).skipped,'idle');
  assert.deepEqual(aSame.counts(),[0,0]);

  let aFailover=setup(idleStore,{epoch:5});
  let r=await runGatedReconciliation(aFailover.params);
  assert.equal(r.skipped,undefined);
  assert.deepEqual(aFailover.counts(),[1,1]);
  assert.equal(idleStore.data.epoch,5);

  let warnings=[];
  const origWarn=console.warn;
  console.warn=(...args)=>warnings.push(args.join(' '));
  try{
    let casStore={
      async getWithMetadata(){return {data:record(t),etag:'e1'};},
      async setJSON(){return {modified:false};}
    };
    await runGatedReconciliation(setup(casStore,{epoch:2}).params);
    assert.ok(warnings.some(w=>/conflict|modified|newer marker/i.test(w)));
  } finally {
    console.warn=origWarn;
  }
});
test('nextDue travado sofre timeout limitado em runGatedReconciliation',async()=>{
  let s=memory(record(t));
  let warnings=[];
  const origWarn=console.warn;
  console.warn=(...args)=>warnings.push(args.join(' '));
  try{
    const started=Date.now();
    const res=await runGatedReconciliation(setup(s,{
      nextDue:()=>new Promise(()=>{})
    }).params);
    const elapsed=Date.now()-started;
    assert.equal(res.ok,true);
    assert.ok(elapsed<2800,`esperava timeout ~2s, levou ${elapsed}ms`);
    assert.ok(warnings.some(w=>/could not refresh next due/i.test(w)));
  } finally {
    console.warn=origWarn;
  }
});
test('next due queries use correct market and include BRL unresolved side effects only',async()=>{let q=[];let sql=async(strings)=>{q.push(strings.join(''));return [{next_due_ms:'1800000000000'}]};assert.equal(await nextUsdDeliveryDue(sql),t);assert.equal(await nextBrlDeliveryDue(sql),t);assert.match(q[0],/FROM usd_delivery_jobs/);assert.match(q[1],/FROM brl_delivery_jobs/);assert.match(q[1],/side_effects_next_retry_at/);assert.doesNotMatch(q[0],/side_effects_next_retry_at/);assert.equal(await nextBrlDeliveryDue(async()=>[{next_due_ms:null}]),null)});
test('authenticated BRL and USD events wake before accessing database; unauthenticated cannot wake',async()=>{const secret='test-key-only';const stamp=1798000000;const payload=JSON.stringify({event:'purchase_approved',data:{id:'test_order'}});const sig='v1='+createHmac('sha256',secret).update(stamp+'.'+payload).digest('hex');const headers={'content-type':'application/json','x-cakto-timestamp':String(stamp),'x-cakto-signature':sig};for(const market of ['brl','usd']){let calls=[];const deps={secret,nowSeconds:stamp,markWake:async()=>{calls.push('wake')},getSql:()=>{calls.push('db');throw Error('mock db')}};const call=h=>market==='brl'?processCaktoWebhookEvent({httpMethod:'POST',body:payload,headers:h},deps):processUsdWebhookRequest(new Request('https://example.test',{method:'POST',body:payload,headers:h}),deps);await call({...headers,'x-cakto-signature':'invalid'});assert.deepEqual(calls,[]);await call(headers);assert.deepEqual(calls,['wake','db'])}});

