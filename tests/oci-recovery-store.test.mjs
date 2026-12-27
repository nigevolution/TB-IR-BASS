import test from 'node:test';
import assert from 'node:assert/strict';
import {createOciRecoveryStore} from '../netlify/functions/lib/oci-recovery-store.mjs';
import {buildDaemonConfig} from '../tools/oracle-rpc-daemon.mjs';
import crypto from 'node:crypto';
const url='https://objectstorage.sa-saopaulo-1.oraclecloud.com/p/fake-secret/n/fake/b/tb-bass-ir-recovery-private/o/';
test('restricts the destination, namespace and object key',()=>{
  assert.throws(()=>createOciRecoveryStore({url:'https://example.com/p/secret/n/x/b/tb-bass-ir-recovery-private/o/',name:'journal'}));
  assert.throws(()=>createOciRecoveryStore({url,name:'../x'}));
});
test('conditional writes, read metadata, missing vs unauthorized and listing',async()=>{
  const map=new Map();let seq=0;let mode='ok';
  const fetchFn=async(target,init)=>{
    const u=new URL(target);
    assert.equal(u.host,'objectstorage.sa-saopaulo-1.oraclecloud.com');
    assert.equal(init.redirect,'error');
    const key=decodeURIComponent(u.pathname.split('/o/')[1]);
    if(mode==='unauthorized')return new Response(JSON.stringify({code:'NotAuthenticated'}),{status:401});
    if(mode==='not-authorized-or-not-found')return new Response(JSON.stringify({code:'NotAuthorizedOrNotFound'}),{status:404});
    if(u.searchParams.has('prefix'))return new Response(JSON.stringify({objects:[...map.keys()].filter(k=>k.startsWith(u.searchParams.get('prefix'))).map(name=>({name}))}),{status:200});
    if(init.method==='PUT'){
      const h=new Headers(init.headers), prev=map.get(key);
      if((h.get('if-none-match')==='*'&&prev)||(h.has('if-match')&&h.get('if-match')!==prev?.etag))return new Response('',{status:412});
      const etag='"e'+(++seq)+'"';map.set(key,{etag,data:JSON.parse(init.body)});return new Response('',{status:200,headers:{etag}});
    }
    const rec=map.get(key);return rec?new Response(JSON.stringify(rec.data),{status:200,headers:{etag:rec.etag}}):new Response(JSON.stringify({code:'ObjectNotFound'}),{status:404});
  };
  const st=createOciRecoveryStore({url,name:'journal',fetchFn});
  assert.equal(await st.getWithMetadata('head.json'),null);
  const a=await st.setJSON('head.json',{count:1},{onlyIfNew:true});assert.equal(a.modified,true);
  assert.equal((await st.setJSON('head.json',{count:2},{onlyIfNew:true})).modified,false);
  const h=await st.getWithMetadata('head.json');assert.deepEqual(h.data,{count:1});
  assert.equal((await st.setJSON('head.json',{count:2},{onlyIfMatch:h.etag})).modified,true);
  assert.equal((await st.setJSON('head.json',{count:9},{onlyIfMatch:h.etag})).modified,false);
  assert.deepEqual(await st.get('head.json'),{count:2});
  assert.deepEqual((await st.list({prefix:'head'})).blobs,[{key:'head.json'}]);
  await assert.rejects(()=>st.get('../outside'));
  mode='unauthorized';await assert.rejects(()=>st.get('head.json'),e=>!String(e).includes('fake-secret'));
  mode='not-authorized-or-not-found';await assert.rejects(()=>st.get('head.json'));
});
test('daemon selects OCI external journal and ownership together without administrative token',()=>{
 const env={TB_ORACLE_PG_URL:'postgresql://lab:lab@127.0.0.1:15434/lab',TB_ORACLE_RPC_KEYS_JSON:JSON.stringify({lab:'x'.repeat(32)}),TB_JOURNAL_KEY_B64:crypto.randomBytes(32).toString('base64'),TB_STATE_DIR:'/tmp/tb-lab',TB_ORACLE_EPOCH_SOURCE:'oci',TB_OCI_RECOVERY_URL:url};
 const cfg=buildDaemonConfig(env);assert.equal(cfg.journalSource,'oci');assert.equal(cfg.epochSource,'oci');
 assert.throws(()=>buildDaemonConfig({...env,TB_ORACLE_JOURNAL_SOURCE:'file'}),/external|oci/i);
 assert.throws(()=>buildDaemonConfig({...env,TB_OCI_RECOVERY_URL:''}));
});
