import test from 'node:test';
import assert from 'node:assert/strict';
import {beginNeonFailover,completeNeonFailover,releaseDeliveryOperation,acquireDeliveryOperation} from '../netlify/functions/lib/failover-transition.mjs';
const now=1000000, state=()=>({version:1,epoch:1,status:'active',backend:'oracle-local',operations:{}});
const checks=[{id:'a',at:now-65000,status:'unreachable'},{id:'b',at:now-32000,status:'unreachable'},{id:'c',at:now,status:'unreachable'}];
test('ignora pendência textual, rejeita amostras fora de ordem e saúde recuperada',()=>{
 assert.throws(()=>beginNeonFailover(state(),{pending:'false',checks,now}));
 assert.throws(()=>beginNeonFailover(state(),{pending:true,checks:[{id:'ok',status:'reachable',at:now},...checks],now}));
 assert.throws(()=>beginNeonFailover(state(),{pending:true,checks:[...checks.slice(0,2),{id:'ok',status:'reachable',at:now-5},checks[2]],now}));
 assert.throws(()=>beginNeonFailover({...state(),operations:undefined},{pending:true,checks,now}));
});
test('operação herdada/inexistente nunca é liberada',()=>{
 assert.throws(()=>releaseDeliveryOperation(state(),{id:'toString',epoch:undefined,outcome:'complete'}));
 assert.throws(()=>acquireDeliveryOperation({...state(),operations:undefined},{id:'op',backend:'oracle-local',market:'brl',now}));
});
test('provas exigem tipos estritos, versão e epoch seguro',()=>{
 const s=beginNeonFailover(state(),{pending:true,checks,now});
 const p={epoch:1,sourceFenced:true,restored:true,reconciled:true,checkpointDigest:'a'.repeat(64),now:now+60000};
 for(const x of [{...p,sourceFenced:'false'},{...p,restored:1},{...p,reconciled:{}},{...p,checkpointDigest:['a'.repeat(64)]}])assert.throws(()=>completeNeonFailover(s,x));
 assert.throws(()=>completeNeonFailover({...s,operations:undefined},p));
 assert.throws(()=>completeNeonFailover({...s,version:2},p));
 const max={...s,epoch:Number.MAX_SAFE_INTEGER};
 assert.throws(()=>completeNeonFailover(max,{...p,epoch:Number.MAX_SAFE_INTEGER}));
});
