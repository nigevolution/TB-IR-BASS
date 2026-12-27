import test from 'node:test';
import assert from 'node:assert/strict';
import { beginNeonFailover, completeNeonFailover, acquireDeliveryOperation, releaseDeliveryOperation } from '../netlify/functions/lib/failover-transition.mjs';
const start=1000000, initial=()=>({version:1,epoch:1,status:'active',backend:'oracle-local',operations:{}});
const checks=[{id:'a',at:start-65000,status:'unreachable'},{id:'b',at:start-32000,status:'unreachable'},{id:'c',at:start,status:'unreachable'}];
const evidence={checks,pending:true,now:start};
test('sem pendência, queda isolada ou falha Cakto não abre a reserva',()=>{
 for(const e of [{...evidence,pending:false},{...evidence,checks:checks.slice(-1)},{...evidence,checks:checks.map(x=>({...x,status:'cakto_error'}))},{...evidence,checks:checks.map(x=>({...x,id:'same'}))}]){
  assert.throws(()=>beginNeonFailover(initial(),e),/evidence/);
 }
});
test('queda confirmada bloqueia novas operações mas não ativa Neon',()=>{
 const s=beginNeonFailover(initial(),evidence);
 assert.equal(s.status,'switching'); assert.equal(s.backend,'oracle-local'); assert.equal(s.target,'neon');
 assert.throws(()=>acquireDeliveryOperation(s,{id:'new',backend:'neon',market:'brl',now:start}),/inactive/);
 assert.throws(()=>acquireDeliveryOperation(s,{id:'new',backend:'oracle-local',market:'usd',now:start}),/inactive/);
});
test('processamento anterior impede virada; timeout não é prova de conclusão',()=>{
 const active=acquireDeliveryOperation(initial(),{id:'op1',backend:'oracle-local',market:'brl',now:start-1});
 const s=beginNeonFailover(active,evidence);
 const p={epoch:s.epoch,sourceFenced:true,restored:true,checkpointDigest:'a'.repeat(64),reconciled:true,now:start+180000};
 assert.throws(()=>completeNeonFailover(s,p),/unresolved/);
 assert.throws(()=>releaseDeliveryOperation(s,{id:'op1',epoch:2,outcome:'complete'}),/epoch/);
 assert.throws(()=>releaseDeliveryOperation(s,{id:'op1',epoch:1,outcome:'uncertain'}),/outcome/);
});
test('apenas checkpoint restaurado, reconciliado e fonte cercada permite ativar',()=>{
 let s=acquireDeliveryOperation(initial(),{id:'op1',backend:'oracle-local',market:'usd',now:start-1});
 s=beginNeonFailover(s,evidence);s=releaseDeliveryOperation(s,{id:'op1',epoch:1,outcome:'complete'});
 const p={epoch:s.epoch,sourceFenced:true,restored:true,checkpointDigest:'a'.repeat(64),reconciled:true,now:start+180000};
 for(const x of [{...p,sourceFenced:false},{...p,restored:false},{...p,reconciled:false},{...p,checkpointDigest:'invalid'},{...p,epoch:0}])assert.throws(()=>completeNeonFailover(s,x),/proof/);
 const n=completeNeonFailover(s,p);
 assert.equal(n.backend,'neon');assert.equal(n.status,'active');assert.equal(n.epoch,2);
 assert.throws(()=>acquireDeliveryOperation(n,{id:'op2',backend:'oracle-local',market:'brl',now:start+180000}),/inactive/);
 assert.equal(acquireDeliveryOperation(n,{id:'op2',backend:'neon',market:'usd',now:start+180000}).operations.op2.epoch,2);
});
