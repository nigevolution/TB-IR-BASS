// Dedicated private OCI PAR; never include URLs or response bodies in errors/logs.
const HOST='objectstorage.sa-saopaulo-1.oraclecloud.com';
const BUCKET='tb-bass-ir-recovery-private';
function parseBase(raw) {
  let u;try{u=new URL(raw);}catch{throw new Error('Invalid OCI recovery credential');}
  if(u.protocol!=='https:'||u.hostname!==HOST||u.port||u.username||u.password||u.search||u.hash||
     !new RegExp('^/p/[A-Za-z0-9_-]+/n/[A-Za-z0-9_-]+/b/'+BUCKET+'/o/$').test(u.pathname))throw new Error('Invalid OCI recovery destination');
  return u;
}
function normKey(key,{prefix=false}={}) {
  if(typeof key!=='string'||key.length>512||(!prefix&&!key)||key.startsWith('/')||
     key.split('/').some((s,i,a)=>s==='.'||s==='..'||(!s&&i!==a.length-1))||
     !/^[A-Za-z0-9._/-]*$/.test(key)||(!prefix&&key.endsWith('/')))throw new Error('Invalid OCI recovery object key');
  return key;
}
export function createOciRecoveryStore({url,name,fetchFn=fetch,timeoutMs=5000}={}) {
  const base=parseBase(url);
  if(typeof name!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(name))throw new Error('Invalid OCI recovery store name');
  const root='runtime/'+name+'/';
  const objectUrl=key=>new URL(base.href+encodeURIComponent(root+normKey(key)));
  async function request(u,init) {
    try{return await fetchFn(u,{...init,redirect:'error',signal:AbortSignal.timeout(timeoutMs)});}
    catch{throw Object.assign(new Error('OCI recovery transport failed'),{code:'oci_recovery_transport'});}
  }
  const httpError=(res)=>Object.assign(new Error('OCI recovery HTTP '+res.status),{code:'oci_recovery_http',status:res.status});
  async function parseJson(res) {
    let txt;try{txt=await res.text();}catch{throw Error('OCI recovery unreadable response');}
    if(Buffer.byteLength(txt,'utf8')>2*1024*1024)throw Error('OCI recovery response too large');
    try{return JSON.parse(txt);}catch{throw Error('OCI recovery invalid response');}
  }
  async function getWithMetadata(key) {
    const r=await request(objectUrl(key),{method:'GET'});
    if(r.status===404) {
      const err=await parseJson(r); if(err?.code==='ObjectNotFound')return null;
      throw httpError(r);
    }
    if(!r.ok)throw httpError(r);
    const etag=r.headers.get('etag');
    if(!etag)throw Error('OCI recovery response missing ETag');
    return {data:await parseJson(r),etag};
  }
  async function setJSON(key,data,{onlyIfMatch,onlyIfNew}={}) {
    if(Boolean(onlyIfMatch)===Boolean(onlyIfNew))throw Error('OCI recovery requires exactly one conditional write');
    const headers={'Content-Type':'application/json'};
    if(onlyIfNew)headers['If-None-Match']='*';else headers['If-Match']=onlyIfMatch;
    const body=JSON.stringify(data);
    if(Buffer.byteLength(body,'utf8')>2*1024*1024)throw Error('OCI recovery request too large');
    const r=await request(objectUrl(key),{method:'PUT',headers,body});
    if(r.status===412)return {modified:false};
    if(!r.ok)throw httpError(r);
    const etag=r.headers.get('etag');if(!etag)throw Error('OCI recovery write missing ETag');
    return {modified:true,etag};
  }
  async function list({prefix='',cursor}={}) {
    const u=new URL(base.href);u.searchParams.set('prefix',root+normKey(prefix,{prefix:true}));u.searchParams.set('fields','name');
    if(cursor!==undefined){if(typeof cursor!=='string'||!cursor.startsWith(root))throw Error('Invalid OCI recovery cursor');u.searchParams.set('start',cursor);}
    const r=await request(u,{method:'GET'});if(!r.ok)throw httpError(r);
    const page=await parseJson(r);
    if(!Array.isArray(page.objects))throw Error('Invalid OCI recovery list');
    const blobs=page.objects.map(o=>{if(typeof o.name!=='string'||!o.name.startsWith(root))throw Error('OCI recovery list scope mismatch');return {key:o.name.slice(root.length)};});
    return {blobs,cursor:page.nextStartWith||null};
  }
  return {getWithMetadata,setJSON,list,get:async key=>(await getWithMetadata(key))?.data??null};
}
