// Ownership admission guard. In managed mode, executions use a CAS store by
// default (or an explicitly injected readOwnership reader) so ownership is
// fenced and timeouts never change ownership.
import { getEnv } from './env.mjs';
import { resolveDatabaseBackend } from './oracle-local-sql.mjs';
import {
  createBlobOwnershipStore,
  isPlainOperationsObject,
  withOwnedDeliveryOperation,
} from './ownership-controller.mjs';

const OWNER_READ_TIMEOUT_MS = 2000;

async function readBounded(readOwnership) {
  let timer;
  const work = Promise.resolve().then(() => readOwnership());
  work.catch(() => {});
  try {
    return await Promise.race([
      work,
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('owner timeout')),OWNER_READ_TIMEOUT_MS)}),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function isValidOwnerRecord(owner) {
  return (
    owner?.version === 1 &&
    Number.isSafeInteger(owner.epoch) &&
    owner.epoch >= 1 &&
    owner.epoch < Number.MAX_SAFE_INTEGER &&
    ['oracle-local','neon'].includes(owner.backend) &&
    isPlainOperationsObject(owner.operations)
  );
}
export async function runWhenBackendActive({
  mode=getEnv('TB_ROUTING_MODE') || 'legacy',
  backend,
  readOwnership,
  store,
  opId,
  market,
  now,
  shouldAcquire,
  selectActiveBackend=getEnv('TB_OWNER_SELECT') === 'cas',
  run
}) {
  let resolvedBackend = backend;
  if(resolvedBackend===undefined) {
    try {
      resolvedBackend=resolveDatabaseBackend(getEnv('TB_SQL_BACKEND'));
    } catch {
      return {ok:false,claimed:0,skipped:'ownership_invalid',failureKind:'ownership_blocked'};
    }
  }
  if(mode==='legacy' && resolvedBackend==='neon') {
    return run({epoch:null,backend:'neon',mode:'legacy',assertStillOwner:async()=>true});
  }
  if(resolvedBackend==='oracle-local' && mode!=='managed') {
    return {ok:false,claimed:0,skipped:'managed_mode_required',failureKind:'ownership_blocked'};
  }
  if(mode!=='managed' || !['oracle-local','neon'].includes(resolvedBackend)) {
    return {ok:false,claimed:0,skipped:'ownership_invalid'};
  }
  const effectiveStore = store || (!readOwnership ? createBlobOwnershipStore() : null);
  if(effectiveStore) {
    const res=await withOwnedDeliveryOperation({
      store:effectiveStore,
      mode,
      backend:resolvedBackend,
      market,
      opId,
      now,
      shouldAcquire,
      selectActiveBackend,
      fn:(ctx)=>run(ctx),
    });
    if(!res.admitted) {
      return {
        ok:res.skipped==='standby',
        claimed:0,
        skipped:res.skipped,
        failureKind:res.failureKind || 'ownership_blocked',
      };
    }
    if(res.uncertain) {
      return {
        ok:false,
        claimed:0,
        uncertain:true,
        skipped:'operation_uncertain',
        epoch:res.epoch,
        opId:res.opId,
        error:res.error,
        failureKind:'operation_uncertain',
        ...(res.markPersisted===false?{markPersisted:false}:{}),
      };
    }
    if(res.releasePending) {
      if(res.value && typeof res.value==='object') {
        return {...res.value,releasePending:true,releaseError:res.releaseError};
      }
      return {ok:false,value:res.value,releasePending:true,releaseError:res.releaseError};
    }
    return res.value;
  }
  let owner;
  try {
    owner=await readBounded(readOwnership);
  } catch {return {ok:false,claimed:0,skipped:'ownership_unavailable'};}
  if(!isValidOwnerRecord(owner)) {
    return {ok:false,claimed:0,skipped:'ownership_invalid'};
  }
  if(owner.status==='switching') {
    return {ok:false,claimed:0,skipped:'switching',failureKind:'ownership_blocked'};
  }
  if(owner.status!=='active') {
    return {ok:false,claimed:0,skipped:'ownership_invalid'};
  }
  if(selectActiveBackend!==true && owner.backend!==backend) return {ok:true,claimed:0,skipped:'standby'};
  if(typeof shouldAcquire==='function') {
    let wake=true;
    try { wake=await shouldAcquire({epoch:owner.epoch,backend:owner.backend}); } catch { wake=true; }
    if(wake===false) return {ok:true,claimed:0,skipped:'idle'};
  }
  const assertStillOwner=async()=>{
    try {
      const current=await readBounded(readOwnership);
      return (
        isValidOwnerRecord(current) &&
        current.status==='active' &&
        current.backend===owner.backend &&
        current.epoch===owner.epoch
      );
    } catch {
      return false;
    }
  };
  return run({epoch:owner.epoch,backend:owner.backend,mode:'managed',assertStillOwner});
}
