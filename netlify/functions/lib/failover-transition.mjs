// Pure transition rules; production must persist changes with strong compare-and-set.
// Expired/uncertain operations remain unresolved until reconciled; never auto-retry.
const validOps = ops=>!!ops && typeof ops==='object' && !Array.isArray(ops) && [Object.prototype,null].includes(Object.getPrototypeOf(ops));
const validState = s=>s?.version===1 && Number.isSafeInteger(s.epoch) && s.epoch>0 && ['oracle-local','neon'].includes(s.backend) && validOps(s.operations);
const active = s=>validState(s) && s.status==='active';
const idOK=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !['__proto__','constructor','prototype'].includes(id);
export function acquireDeliveryOperation(s,{id,backend,market,now}){
 if(!active(s)||s.backend!==backend)throw Error('inactive backend');
 if(!idOK(id)||!['brl','usd'].includes(market)||!Number.isFinite(now)||Object.hasOwn(s.operations,id))throw Error('invalid operation');
 return {...s,operations:{...(s.operations||{}),[id]:{epoch:s.epoch,backend,market,startedAt:now}}};
}
export function releaseDeliveryOperation(s,{id,epoch,outcome}){
 const op=validState(s) && idOK(id) && Object.hasOwn(s.operations,id) ? s.operations[id]:null;
 if(!op || !Number.isSafeInteger(epoch) || epoch!==s.epoch || op.epoch!==epoch)throw Error('operation epoch mismatch');
 if(!['complete','reconciled'].includes(outcome))throw Error('uncertain outcome');
 const operations={...s.operations};delete operations[id];return {...s,operations};
}
export function beginNeonFailover(s,{checks,pending,now}){
 if(!active(s)||s.backend!=='oracle-local')throw Error('inactive source');
 if(pending!==true||!Number.isFinite(now)||!Array.isArray(checks)||checks.length<3||checks.some((x,i)=>!idOK(x?.id)||!Number.isFinite(x.at)||x.at>now||(i>0&&x.at<=checks[i-1].at)))throw Error('insufficient evidence');
 const last=checks.slice(-3);
 if(last.some(x=>!idOK(x.id)||x.status!=='unreachable'||!Number.isFinite(x.at)||x.at>now||now-x.at>120000)||
    new Set(last.map(x=>x.id)).size!==3||last[1].at-last[0].at<15000||last[2].at-last[1].at<15000||last[2].at-last[0].at<60000)throw Error('insufficient evidence');
 return {...s,status:'switching',target:'neon',switchStartedAt:now};
}
export function completeNeonFailover(s,p){
 if(!validState(s)||s.epoch>=Number.MAX_SAFE_INTEGER||s.status!=='switching'||s.backend!=='oracle-local'||s.target!=='neon'||!p||p.epoch!==s.epoch||p.sourceFenced!==true||p.restored!==true||p.reconciled!==true||typeof p.checkpointDigest!=='string'||!(/^[a-f0-9]{64}$/.test(p.checkpointDigest))||!Number.isFinite(p.now)||p.now<s.switchStartedAt)throw Error('recovery proof missing');
 if(Object.keys(s.operations||{}).length)throw Error('unresolved operations');
 const {target,switchStartedAt,...rest}=s;
 return {...rest,epoch:s.epoch+1,status:'active',backend:'neon',checkpointDigest:p.checkpointDigest,switchedAt:p.now};
}
