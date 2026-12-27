import { randomUUID, createHash } from 'node:crypto';
import { getEnv } from './env.mjs';
import { resolveDatabaseBackend } from './oracle-local-sql.mjs';

const STORE_NAME = 'delivery-reconciliation-wake-v1';
export const SAFETY_INTERVAL_MS = 60 * 60 * 1000;
const MUTATION_GUARD_MS = 120 * 1000;

function keyFor(market) {
  if (!['brl','usd'].includes(market)) throw new Error('Invalid delivery market');
  return market;
}

function normalizeEpoch(epoch) {
  return Number.isSafeInteger(epoch) && epoch > 0 && epoch < Number.MAX_SAFE_INTEGER
    ? epoch
    : null;
}

export function databaseScope(url, { backend = 'neon' } = {}) {
  const resolvedBackend = resolveDatabaseBackend(backend);
  if (typeof url !== 'string' || !url.trim()) throw Error('Missing DB scope');
  let parsed;
  try { parsed = new URL(url); } catch { throw Error('Missing DB scope'); }
  const allowedProtocols = resolvedBackend === 'oracle-local'
    ? ['postgres:', 'postgresql:', 'http:', 'https:']
    : ['postgres:', 'postgresql:'];
  if (!allowedProtocols.includes(parsed.protocol) || !parsed.hostname) throw Error('Missing DB scope');
  const defaultPort = parsed.protocol === 'http:' ? '80' : parsed.protocol === 'https:' ? '443' : '5432';
  const scopeInput = `${resolvedBackend}|${parsed.protocol}|${parsed.hostname}|${parsed.port || defaultPort}|${parsed.pathname}`;
  return createHash('sha256').update(scopeInput).digest('hex').slice(0,20);
}

export function resolveWakeTarget({ backend, url } = {}) {
  const resolvedBackend = resolveDatabaseBackend(backend || getEnv('TB_SQL_BACKEND'));
  const resolvedUrl = url !== undefined
    ? url
    : (resolvedBackend === 'oracle-local'
      ? (getEnv('TB_ORACLE_PG_URL') || getEnv('TB_ORACLE_SERVICE_URL'))
      : (getEnv('NETLIFY_DB_URL') || getEnv('NETLIFY_DATABASE_URL')));
  return {
    backend: resolvedBackend,
    url: resolvedUrl,
    scope: databaseScope(resolvedUrl, { backend: resolvedBackend })
  };
}

async function getGateStore({ backend, url } = {}) {
  const { getStore } = await import('@netlify/blobs');
  const { scope } = resolveWakeTarget({ backend, url });
  return getStore({ name: STORE_NAME + '-' + scope, consistency: 'strong' });
}

async function bounded(operation,ms=2000) {
  let timer;
  const work=Promise.resolve().then(operation);
  work.catch(()=>{});
  try {
    return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Wake storage timeout')),ms)})]);
  } finally { clearTimeout(timer); }
}

function validRecord(record) {
  return record?.version === 1 && Number.isFinite(record.lastScanAt) &&
    (record.nextDueAt === null || Number.isFinite(record.nextDueAt)) &&
    (record.armedAt === null || Number.isFinite(record.armedAt));
}

export async function peekDeliveryWake(market, { store, nowMs = Date.now(), backend, epoch = null, url } = {}) {
  const key = keyFor(market);
  const safeEpoch = normalizeEpoch(epoch);
  try {
    store ??= await bounded(() => getGateStore({ backend, url }));
    const snapshot = await bounded(() => store.getWithMetadata(key, { type: 'json', consistency: 'strong' }));
    const record = snapshot?.data;
    const valid = validRecord(record);
    const epochChanged = (record?.epoch ?? null) !== safeEpoch;
    const safetyDue = !valid || epochChanged || nowMs - record.lastScanAt >= SAFETY_INTERVAL_MS || record.lastScanAt > nowMs;
    if (!safetyDue && (record.nextDueAt === null || record.nextDueAt > nowMs)) {
      return { shouldWake: false, reason: 'idle', epoch: safeEpoch };
    }
    return { shouldWake: true, reason: safetyDue ? 'safety_due' : 'due', epoch: safeEpoch };
  } catch {
    return { shouldWake: true, reason: 'read_unavailable', epoch: safeEpoch };
  }
}

export async function markDeliveryWake(market, {store,nowMs=Date.now(),backend,epoch=null,url}={}) {
  const key=keyFor(market);
  const safeEpoch=normalizeEpoch(epoch);
  try {
    store ??= await bounded(()=>getGateStore({backend,url}));
    await bounded(()=>store.setJSON(key,{version:1,nextDueAt:nowMs,lastScanAt:0,armedAt:nowMs,epoch:safeEpoch,nonce:randomUUID()}));
    return true;
  } catch {
    console.warn('[delivery-wake] marker unavailable; periodic safety reconciliation retained');
    return false;
  }
}

// Only skip when a fresh, strongly consistent marker positively establishes that no retry is due.
// Missing, corrupt, epoch-changed, or unavailable storage fails open. Compare-and-set prevents a
// concurrent authorized webhook from being overwritten by a reconciliation that observed an older snapshot.
export async function runGatedReconciliation({market,store,run,nextDue,nowMs=Date.now(),backend,epoch=null,url}) {
  const key=keyFor(market);
  const safeEpoch=normalizeEpoch(epoch);
  let snapshot;
  try {
    store ??= await bounded(()=>getGateStore({backend,url}));
    snapshot=await bounded(()=>store.getWithMetadata(key,{type:'json',consistency:'strong'}));
  } catch {
    console.warn('[delivery-wake] read unavailable; reconciling');
    return run();
  }
  const record=snapshot?.data;
  const valid=validRecord(record);
  const epochChanged=(record?.epoch ?? null)!==safeEpoch;
  const safetyDue=!valid || epochChanged || nowMs-record.lastScanAt>=SAFETY_INTERVAL_MS || record.lastScanAt>nowMs;
  if(!safetyDue && (record.nextDueAt===null || record.nextDueAt>nowMs)) {
    return {ok:true,claimed:0,skipped:record.nextDueAt===null?'idle':'not_due'};
  }
  const report=await run();
  if(!report?.ok) return report;
  // A new webhook can arm the marker before its DB transactions are committed.
  // Do not clear a recently armed marker even if the DB currently has no pending rows.
  if(valid && record.armedAt!==null && record.armedAt<=nowMs && nowMs-record.armedAt<MUTATION_GUARD_MS) return report;
  try {
    const due=await bounded(()=>nextDue(),2000);
    if(due!==null && !Number.isFinite(due)) throw Error('Invalid next due');
    const opts=snapshot?{onlyIfMatch:snapshot.etag}:{onlyIfNew:true};
    if(snapshot&&!snapshot.etag) return report;
    const res=await bounded(()=>store.setJSON(key,{version:1,nextDueAt:due,lastScanAt:nowMs,armedAt:null,epoch:safeEpoch,nonce:randomUUID()},opts));
    if(res?.modified===false) {
      console.warn('[delivery-wake] marker CAS conflict; keeping newer marker');
    }
  } catch {
    console.warn('[delivery-wake] could not refresh next due; retaining current marker');
  }
  return report;
}

