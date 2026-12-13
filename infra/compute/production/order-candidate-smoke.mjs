import assert from 'node:assert/strict';
import {readOnlyCandidateServer} from './order-candidate-guard.mjs';
const revision='a'.repeat(40),origin='https://example.test',edgeKey='b'.repeat(64);
let paused=false,reads=0;
const server=readOnlyCandidateServer(async()=>{reads++;return {paused,revision:1};},{revision,origin,edgeKey,webPushReady:true});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
try{
 const base='http://127.0.0.1:'+server.address().port;
 async function get(path,options={}){const r=await fetch(base+path,options);return {status:r.status,headers:r.headers,body:await r.json()};}
 assert.equal((await get('/readyz')).status,200);
 assert.equal((await get('/healthz')).headers.get('x-tando-revision'),revision);
 const release=await get('/api/v1/release-check',{headers:{Origin:origin,'X-Tando-Client':'web','X-Tando-Push-Edge':edgeKey}});
 assert.deepEqual(release.body,{revision,webPush:'ready'});
 assert.equal((await get('/api/v1/release-check')).status,403);
 assert.equal((await get('/api/v1/me')).status,401);
 paused=true;assert.equal((await get('/api/v1/me')).status,503);
 const before=reads;
 for(const [path,options] of [['/maintenance/tick',{}],['/maintenance/tick',{method:'POST'}],
  ['/api/v1/admin/settings/npp-branding',{method:'POST'}],['/api/v1/me',{headers:{Authorization:'Bearer fixture'}}]])
  assert.equal((await get(path,options)).status,404);
 assert.equal(reads,before);
}finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});}
console.log('FBMN read-only candidate HTTP smoke passed');
