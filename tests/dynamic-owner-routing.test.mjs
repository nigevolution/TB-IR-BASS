import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryOwnershipStore,withOwnedDeliveryOperation} from '../netlify/functions/lib/ownership-controller.mjs';
import {createDeliveryBackendAdapter} from '../netlify/functions/lib/delivery-backend-adapter.mjs';
import {getSqlClient} from '../netlify/functions/lib/db.mjs';
test('CAS owner selects Neon only after explicit transition, independent of default backend',async()=>{
 const store=createMemoryOwnershipStore({version:1,epoch:2,status:'active',backend:'neon',operations:{}});
 const result=await withOwnedDeliveryOperation({store,mode:'managed',backend:'oracle-local',selectActiveBackend:true,market:'brl',fn:async ctx=>({backend:ctx.backend,epoch:ctx.epoch,still:await ctx.assertStillOwner()})});
 assert.equal(result.admitted,true);
 assert.deepEqual(result.value,{backend:'neon',epoch:2,still:true});
});
test('switching state never calls either backend',async()=>{
 const store=createMemoryOwnershipStore({version:1,epoch:2,status:'switching',backend:'oracle-local',operations:{}});
 const result=await withOwnedDeliveryOperation({store,mode:'managed',backend:'oracle-local',selectActiveBackend:true,market:'usd',fn:()=>{throw Error('must not run')}});
 assert.equal(result.admitted,false);assert.equal(result.skipped,'switching');
});
test('Neon adapter explicitly selects SQL only after active backend selection',async()=>{
 let observed;
 const adapter=createDeliveryBackendAdapter({mode:'managed',backend:'neon',epoch:2,getSql:options=>{observed=options;return async()=>[];}});
 await adapter.ensureSchema();
 assert.equal(observed.backend,'neon');
});
