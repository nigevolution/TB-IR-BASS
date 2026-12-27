import { randomUUID, createHash } from 'node:crypto';

const STORE_NAME = 'delivery-reconciliation-wake-v1';
export const SAFETY_INTERVAL_MS = 60 * 60 * 1000;
const MUTATION_GUARD_MS = 120 * 1000;
function keyFor(market) {
  if (!['brl','usd'].includes(market)) throw new Error('Invalid delivery market');
  return market;
}
export function databaseScope(url) {
  const parsed = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname) throw Error('Missing DB scope');
  return createHash('sha256').update(parsed.hostname + parsed.pathname).digest('hex').slice(0,20);
}
async function getGateStore() {
  const { getStore } = await import('@netlify/blobs');
  const get = name => globalThis.Netlify?.env?.get?.(name) || process.env[name];
  const scope = databaseScope(get('NETLIFY_DB_URL') || get('NETLIFY_DATABASE_URL'));
  return getStore({ name: STORE_NAME + '-' + scope, consistency: 'strong' });
}
async function bounded(operation,ms=2000) {
  let timer;
  try {
    return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Wake storage timeout')),ms)})]);
  } finally { clearTimeout(timer); }
}
function validRecord(record) {
  return record?.version === 1 && Number.isFinite(record.lastScanAt) &&
    (record.nextDueAt === null || Number.isFinite(record.nextDueAt)) &&
    (record.armedAt === null || Number.isFinite(record.armedAt));
}
export async function markDeliveryWake(market, {store,nowMs=Date.now()}={}) {
  const key=keyFor(market);
  try {
    store ??= await bounded(getGateStore);
    await bounded(()=>store.setJSON(key,{version:1,nextDueAt:nowMs,lastScanAt:0,armedAt:nowMs,nonce:randomUUID()}));
    return true;
  } catch {
    console.warn('[delivery-wake] marker unavailable; periodic safety reconciliation retained');
    return false;
  }
}
// Only skip when a fresh, strongly consistent marker positively establishes that no retry is due.
// Missing, corrupt, or unavailable storage fails open. Compare-and-set prevents a concurrent
// authorized webhook from being overwritten by a reconciliation that observed an older snapshot.
export async function runGatedReconciliation({market,store,run,nextDue,nowMs=Date.now()}) {
  const key=keyFor(market);
  let snapshot;
  try {
    store ??= await bounded(getGateStore);
    snapshot=await bounded(()=>store.getWithMetadata(key,{type:'json',consistency:'strong'}));
  } catch {
    console.warn('[delivery-wake] read unavailable; reconciling');
    return run();
  }
  const record=snapshot?.data;
  const valid=validRecord(record);
  const safetyDue=!valid || nowMs-record.lastScanAt>=SAFETY_INTERVAL_MS || record.lastScanAt>nowMs;
  if(!safetyDue && (record.nextDueAt===null || record.nextDueAt>nowMs)) {
    return {ok:true,claimed:0,skipped:record.nextDueAt===null?'idle':'not_due'};
  }
  const report=await run();
  if(!report?.ok) return report;
  // A new webhook can arm the marker before its DB transactions are committed.
  // Do not clear a recently armed marker even if the DB currently has no pending rows.
  if(valid && record.armedAt!==null && nowMs-record.armedAt<MUTATION_GUARD_MS) return report;
  try {
    const due=await nextDue();
    if(due!==null && !Number.isFinite(due)) throw Error('Invalid next due');
    const opts=snapshot?{onlyIfMatch:snapshot.etag}:{onlyIfNew:true};
    if(snapshot&&!snapshot.etag) return report;
    await bounded(()=>store.setJSON(key,{version:1,nextDueAt:due,lastScanAt:nowMs,armedAt:null,nonce:randomUUID()},opts));
  } catch {
    console.warn('[delivery-wake] could not refresh next due; retaining current marker');
  }
  return report;
}

