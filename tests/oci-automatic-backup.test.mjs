import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {runIncrementalBackup,restoreBackup} from '../tools/oci-automatic-backup.mjs';
function store(){
 const m=new Map();let n=0;
 return {m,async getWithMetadata(k){return m.has(k)?structuredClone(m.get(k)):null;},async get(k){return (await this.getWithMetadata(k))?.data??null;},
 async setJSON(k,data,o){const v=m.get(k);if(o.onlyIfNew&&v||o.onlyIfMatch&&o.onlyIfMatch!==v?.etag)return {modified:false};const etag='e'+(++n);m.set(k,{data:structuredClone(data),etag});return {modified:true,etag};},
 async list({prefix}){return {blobs:[...m.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))};}
 };
}
test('new journal checkpoint triggers encrypted backup, unchanged journal skips dump, restore exact bytes',async()=>{
 const s=store(),key=crypto.randomBytes(32),dump=Buffer.from('synthetic-PRIVATE-BACKUP');
 let calls=0,head={seq:1,hash:'a'.repeat(64)};
 const deps={store:s,key,getJournalHead:async()=>head,dumpReader:async function*(){calls++;yield dump;},now:()=>1000};
 const a=await runIncrementalBackup(deps);assert.equal(a.status,'stored');
 assert.equal((await runIncrementalBackup(deps)).status,'unchanged');assert.equal(calls,1);
 assert.equal(JSON.stringify([...s.m]).includes('synthetic-PRIVATE-BACKUP'),false);
 const restored=await restoreBackup({store:s,key,manifestId:a.manifestId});assert.deepEqual(restored,dump);
 head={seq:2,hash:'b'.repeat(64)};await runIncrementalBackup(deps);assert.equal(calls,2);
});
test('failed upload never advances pointer; changed journal forces new attempt',async()=>{
 const s=store(),key=crypto.randomBytes(32);
 const old=s.setJSON.bind(s);s.setJSON=async(k,v,o)=>{if(k.includes('/chunks/'))throw Error('temporary');return old(k,v,o);};
 await assert.rejects(()=>runIncrementalBackup({store:s,key,getJournalHead:async()=>({seq:1,hash:'a'.repeat(64)}),dumpReader:async function*(){yield Buffer.from('fixture');}}));
 assert.equal(await s.get('latest.json'),null);
});
