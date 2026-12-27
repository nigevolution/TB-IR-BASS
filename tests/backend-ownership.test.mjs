import test from 'node:test';
import assert from 'node:assert/strict';
import { runWhenBackendActive } from '../netlify/functions/lib/backend-ownership.mjs';
import {
  createMemoryOwnershipStore,
  readOwnershipState,
} from '../netlify/functions/lib/ownership-controller.mjs';

const state = backend => ({version:1,epoch:3,status:'active',backend,operations:{}});
const fullState = backend => ({version:1,epoch:3,status:'active',backend,operations:{}});
for(const market of ['brl','usd']){
 test(market+' reserva dorme enquanto Oracle é titular',async()=>{
  let runs=0;
  let r=await runWhenBackendActive({mode:'managed',backend:'neon',readOwnership:async()=>state('oracle-local'),run:async()=>{runs++;}});
  assert.equal(r.skipped,'standby'); assert.equal(runs,0);
 });
 test(market+' reserva só executa quando é titular',async()=>{
  const r=await runWhenBackendActive({mode:'managed',backend:'neon',readOwnership:async()=>state('neon'),run:async()=>({ok:true,claimed:2})});
  assert.equal(r.claimed,2);
 });
}
test('erro, transição ou registro inválido jamais acordam reserva',async()=>{
 let runs=0;
 for(const readOwnership of [
   async()=>{throw Error('offline')},
   async()=>null,
   async()=>({...state('neon'),status:'switching'}),
   async()=>({...state('neon'),epoch:0}),
   async()=>({...state('neon'),epoch:Number.MAX_SAFE_INTEGER}),
   async()=>({...state('neon'),operations:[]}),
   async()=>({...state('neon'),operations:null})
 ]){
   const r=await runWhenBackendActive({mode:'managed',backend:'neon',readOwnership,run:async()=>{runs++;}});
   assert.equal(r.ok,false);
 }
 assert.equal(runs,0);
});
test('legado explícito mantém funcionamento atual até o corte e passa contexto',async()=>{
 const r=await runWhenBackendActive({
   mode:'legacy',
   backend:'neon',
   readOwnership:async()=>{throw Error('should not read')},
   run:async(ctx)=>{
     assert.equal(ctx.epoch,null);
     assert.equal(ctx.backend,'neon');
     assert.equal(ctx.mode,'legacy');
     assert.equal(await ctx.assertStillOwner(),true);
     return {ok:true,claimed:1};
   }
 });
 assert.equal(r.claimed,1);
});
test('oracle-local fora do modo managed é bloqueado (P1-4)',async()=>{
 let runs=0;
 const r=await runWhenBackendActive({
   mode:'legacy',
   backend:'oracle-local',
   readOwnership:async()=>{throw Error('should not read')},
   run:async()=>{runs++; return {ok:true,claimed:1};}
 });
 assert.equal(r.ok,false);
 assert.equal(r.claimed,0);
 assert.equal(r.skipped,'managed_mode_required');
 assert.equal(r.failureKind,'ownership_blocked');
 assert.equal(runs,0);
});
test('readOwnership em managed passa epoch e assertStillOwner com revalidação',async()=>{
 let current=fullState('oracle-local');
 const r=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   readOwnership:async()=>current,
   run:async(ctx)=>{
     assert.equal(ctx.epoch,3);
     assert.equal(ctx.backend,'oracle-local');
     assert.equal(ctx.mode,'managed');
     assert.equal(await ctx.assertStillOwner(),true);
     current={...current,epoch:4,backend:'neon'};
     assert.equal(await ctx.assertStillOwner(),false);
     return {ok:true,claimed:3};
   }
 });
 assert.equal(r.claimed,3);
});
test('com store em managed registra operação em voo via CAS e retém erro ambíguo',async()=>{
 const store=createMemoryOwnershipStore(fullState('oracle-local'));
 let observedDuring=null;
 const ok=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   market:'brl',
   opId:'cron_brl_1',
   now:1000,
   store,
   run:async(ctx)=>{
     assert.equal(ctx.epoch,3);
     assert.equal(ctx.backend,'oracle-local');
     assert.equal(ctx.mode,'managed');
     assert.equal(await ctx.assertStillOwner(),true);
     observedDuring=await readOwnershipState(store);
     return {ok:true,claimed:2};
   }
 });
 assert.deepEqual(ok,{ok:true,claimed:2});
 assert.equal(Object.hasOwn(observedDuring.state.operations,'cron_brl_1'),true);
 assert.deepEqual((await readOwnershipState(store)).state.operations,{});

 const amb=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   market:'usd',
   opId:'cron_usd_amb',
   now:2000,
   store,
   run:async()=>{throw Error('timeout mid delivery');}
 });
 assert.equal(amb.ok,false);
 assert.equal(amb.uncertain,true);
 assert.equal(amb.opId,'cron_usd_amb');
 const after=await readOwnershipState(store);
 assert.equal(after.state.operations.cron_usd_amb.state,'uncertain');

 // Sem market com store em managed -> fail-closed
 let runs=0;
 const missingMarket=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   store,
   run:async()=>{runs++;}
 });
 assert.equal(missingMarket.ok,false);
 assert.equal(missingMarket.skipped,'ownership_invalid');
 assert.equal(runs,0);

 // Standby com store retorna ok:true e skipped:'standby' sem executar
 const standby=await runWhenBackendActive({
   mode:'managed',
   backend:'neon',
   market:'brl',
   store,
   run:async()=>{runs++;}
 });
 assert.equal(standby.ok,true);
 assert.equal(standby.claimed,0);
 assert.equal(standby.skipped,'standby');
 assert.equal(runs,0);
});

test('P0-1: managed sem store e sem readOwnership usa CAS store, readOwnership exige operations e retorna switching',async()=>{
 // Sem store e sem readOwnership, market ausente deve falhar no caminho CAS (ownership_invalid), não em readCurrentOwnership (ownership_unavailable)
 let runs=0;
 const noStoreNoReader=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   run:async()=>{runs++;}
 });
 assert.equal(noStoreNoReader.ok,false);
 assert.equal(noStoreNoReader.skipped,'ownership_invalid');
 assert.equal(noStoreNoReader.failureKind,'ownership_blocked');
 assert.equal(runs,0);

 // readOwnership explicitamente injetado exige operations plain object
 const missingOps=await runWhenBackendActive({
   mode:'managed',
   backend:'neon',
   readOwnership:async()=>({version:1,epoch:3,status:'active',backend:'neon'}),
   run:async()=>{runs++; return {ok:true,claimed:1};}
 });
 assert.equal(missingOps.ok,false);
 assert.equal(missingOps.skipped,'ownership_invalid');
 assert.equal(runs,0);

 // readOwnership retornando switching devolve skipped:'switching'
 const switching=await runWhenBackendActive({
   mode:'managed',
   backend:'neon',
   readOwnership:async()=>({...fullState('neon'),status:'switching'}),
   run:async()=>{runs++;}
 });
 assert.equal(switching.ok,false);
 assert.equal(switching.skipped,'switching');
 assert.equal(switching.failureKind,'ownership_blocked');
 assert.equal(runs,0);
});

test('P0-1: preserva markPersisted:false, releasePending:true e libera erro noSideEffect',async()=>{
 // Força falha no CAS de markOperationUncertain após erro na run
 let writes=0;
 const baseStore=createMemoryOwnershipStore(fullState('oracle-local'));
 const failMarkStore={
   key:baseStore.key,
   getWithMetadata:(...args)=>baseStore.getWithMetadata(...args),
   setJSON:async(...args)=>{
     writes+=1;
     if(writes===2) throw Error('blob down on mark');
     return baseStore.setJSON(...args);
   }
 };
 const amb=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   market:'brl',
   opId:'cron_mark_fail',
   now:1000,
   store:failMarkStore,
   run:async()=>{throw Error('boom mid effect');}
 });
 assert.equal(amb.uncertain,true);
 assert.equal(amb.markPersisted,false);

 // Força falha no release com retorno não-objeto da run
 let writes2=0;
 const baseStore2=createMemoryOwnershipStore(fullState('oracle-local'));
 const failReleaseStore={
   key:baseStore2.key,
   getWithMetadata:(...args)=>baseStore2.getWithMetadata(...args),
   setJSON:async(...args)=>{
     writes2+=1;
     if(writes2===2) throw Error('blob down on release');
     return baseStore2.setJSON(...args);
   }
 };
 const relNonObj=await runWhenBackendActive({
   mode:'managed',
   backend:'oracle-local',
   market:'usd',
   opId:'cron_rel_fail',
   now:1000,
   store:failReleaseStore,
   run:async()=>undefined
 });
 assert.equal(relNonObj.releasePending,true);
 assert.equal(typeof relNonObj.releaseError,'string');

 // Erro com noSideEffect:true libera via CAS e propaga o erro
 const cleanStore=createMemoryOwnershipStore(fullState('oracle-local'));
 const noSideErr=Object.assign(Error('pre-effect failure'),{noSideEffect:true});
 await assert.rejects(
   ()=>runWhenBackendActive({
     mode:'managed',
     backend:'oracle-local',
     market:'brl',
     opId:'cron_no_side',
     now:1000,
     store:cleanStore,
     run:async()=>{throw noSideErr;}
   }),
   (e)=>e===noSideErr
 );
 assert.deepEqual((await readOwnershipState(cleanStore)).state.operations,{});
});

test('P0-1: readBounded não deixa unhandledRejection quando readOwnership rejeita após timeout',async()=>{
 const unhandled=[];
 const onUnhandled=(err)=>unhandled.push(err);
 process.on('unhandledRejection',onUnhandled);
 try{
   const res=await runWhenBackendActive({
     mode:'managed',
     backend:'neon',
     readOwnership:()=>new Promise((_,reject)=>setTimeout(()=>reject(Error('late owner reject')),2050)),
     run:async()=>({ok:true,claimed:1})
   });
   assert.equal(res.ok,false);
   assert.equal(res.skipped,'ownership_unavailable');
   await new Promise(r=>setTimeout(r,150));
   assert.equal(unhandled.length,0,`unhandledRejection inesperado: ${unhandled.map(String).join(', ')}`);
 } finally {
   process.off('unhandledRejection',onUnhandled);
 }
});
