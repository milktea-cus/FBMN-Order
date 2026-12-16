import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {handler} from './signing/worker.mjs';
import {marker,validPolicy,audience,INSTANCE_MARKER,signerFingerprints} from './signing/instance-policy.mjs';
import {claimsAllowed} from './signing/oidc.mjs';
const c=JSON.parse(readFileSync(new URL('./signing-contract.json',import.meta.url),'utf8')),sha='a'.repeat(40);
const policy=channel=>({schemaVersion:1,channel,accountId:c.accountId,repository:c.repository,environment:c.environment,...c.targets[channel],mode:channel==='customer-app'?'publish':'bootstrap',sourceSha:sha,authorizedRunId:channel==='customer-app'?'456':channel==='admin'?'123':'234'});
function claims(p){const now=Math.floor(Date.now()/1000);return {iss:'https://token.actions.githubusercontent.com',aud:audience(p,'issue_comment'),sub:'repo:'+p.repository.fullName+':environment:'+p.environment,repository:p.repository.fullName,repository_id:String(p.repository.id),repository_owner_id:String(p.repository.ownerId),actor_id:String(p.repository.releaseActorId),run_attempt:'1',runner_environment:'github-hosted',ref_type:'branch',workflow_sha:sha,sha,ref:'refs/heads/main',event_name:'issue_comment',workflow_ref:p.repository.fullName+'/.github/workflows/apk-release.yml@refs/heads/main',environment:p.environment,run_id:p.authorizedRunId,iat:now,nbf:now-1,exp:now+300};}
class Bucket{
 rows=new Map();
 async head(k){return this.rows.get(k)??null;}
 async get(k){return this.head(k);}
 async put(k,v,o={}){if(o.onlyIf?.etagDoesNotMatch==='*'&&this.rows.has(k))return null;const bytes=typeof v==='string'?new TextEncoder().encode(v):new Uint8Array(await new Response(v).arrayBuffer());const b={size:bytes.length,etag:String(this.rows.size+1),checksums:{sha256:await crypto.subtle.digest('SHA-256',bytes)},customMetadata:o.customMetadata??{},text:async()=>new TextDecoder().decode(bytes),json:async()=>JSON.parse(new TextDecoder().decode(bytes))};this.rows.set(k,b);return b;}
}
async function env(p){const e={RELEASES:new Bucket(),SIGNING_BACKUP:new Bucket(),SIGNER_WRAP_KEY:{get:async()=>p.channel==='admin'?'d'.repeat(64):'e'.repeat(64)}};await e.RELEASES.put(INSTANCE_MARKER,JSON.stringify(marker(p,'release')));await e.SIGNING_BACKUP.put(INSTANCE_MARKER,JSON.stringify(marker(p,'backup')));return e;}
const req=(p,path,method='GET',value)=>{const body=value===undefined?undefined:JSON.stringify(value);return new Request(p.origin+path,{method,body,headers:body?{'content-length':String(new TextEncoder().encode(body).length)}:{}});};
test('both exact isolated signer policies: cross-audience, SHA, repo, binding and disabled rejection',async()=>{
 const a=policy('admin'),b=policy('customer-upload');
 assert.ok(validPolicy(a)&&validPolicy(b));assert.ok(claimsAllowed(claims(a),a));
 assert.equal(claimsAllowed(claims(a),b),false);
 assert.equal(claimsAllowed({...claims(a),sha:'f'.repeat(40),workflow_sha:'f'.repeat(40)},a),false);
 assert.equal(validPolicy({...a,bucket:b.bucket}),false);
 const e=await env(a);
 assert.equal((await handler(b,async()=>claims(b))(req(b,'/health'),e)).status,503);
 assert.equal((await handler({...a,mode:'disabled',authorizedRunId:null},async()=>claims(a))(req(a,'/internal/v1/admin/signing'),e)).status,403);
});
for(const ch of ['admin','customer-upload'])test(ch+' creates two encrypted immutable copies, recovers interruption and never publishes',async()=>{
 const p=policy(ch),e=await env(p),h=handler(p,async()=>claims(p)),path='/internal/v1/'+ch+'/signing',key='_private/signing/'+ch+'.json',fixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:'b'.repeat(64)};
 assert.equal((await handler(p,async()=>null)(req(p,path,'PUT',fixture),e)).status,401);
 assert.equal((await h(req(p,path),e)).status,404);
 assert.equal((await h(req(p,path,'PUT',fixture),e)).status,201);
 const primary=await (await e.RELEASES.get(key)).text(),backup=await (await e.SIGNING_BACKUP.get(key)).text();
 assert.equal(primary,backup);assert.ok(!primary.includes(fixture.password)&&!primary.includes(fixture.p12));
 assert.equal((await h(req(p,path,'PUT',fixture),e)).status,409);
 e.RELEASES.rows.delete(key);
 assert.deepEqual(await (await h(req(p,path),e)).json(),fixture);
 assert.equal(await (await e.RELEASES.get(key)).text(),backup);
 assert.equal((await h(req(p,'/'+key),e)).status,404);
 assert.equal((await h(req(p,'/v1/apps/admin/install.apk'),e)).status,404);
 assert.equal((await h(req(p,'/internal/v1/'+(ch==='admin'?'customer-upload':'admin')+'/signing'),e)).status,404);
 const other=await env(p);other.RELEASES.rows.set(key,e.RELEASES.rows.get(key));other.SIGNING_BACKUP.rows.set(key,{...e.SIGNING_BACKUP.rows.get(key),text:async()=>backup+' '});
 assert.equal((await h(req(p,path),other)).status,500);
});

test('Customer app signer is isolated from upload signer and uses its own publish scope',async()=>{
 const a=policy('customer-app'),b=policy('customer-upload');
 assert.ok(validPolicy(a));assert.notEqual(a.bucket,b.bucket);
 assert.notEqual(a.secretName,b.secretName);
 assert.equal(claimsAllowed(claims(b),a),false);
 assert.equal(claimsAllowed({...claims(b),aud:audience(a,'issue_comment')},a),false);
 assert.equal(claimsAllowed({...claims(a),aud:audience(b,'issue_comment')},b),false);
 assert.equal(validPolicy({...a,authorizedRunId:null}),false);
 assert.ok(validPolicy({...a,mode:'prepare'}));
 assert.equal(claimsAllowed(claims(a),{...a,mode:'prepare'}),false);
 assert.equal(validPolicy({...a,mode:'bootstrap'}),false);
 assert.ok(validPolicy({...a,mode:'publish'})&&validPolicy({...a,mode:'serve',authorizedRunId:null}));
 assert.notEqual(signerFingerprints['customer-app'],signerFingerprints['customer-upload']);
 assert.equal(signerFingerprints['customer-app'],JSON.parse(readFileSync(new URL('../../config/platform.json',import.meta.url),'utf8')).customer.signerSha256);
 const e=await env(a);assert.equal((await handler({...a,mode:'disabled',authorizedRunId:null},async()=>claims(a))(req(a,'/internal/v1/customer-app/signing'),e)).status,403);
});
test('prepared keys remain immutable and operation audiences cannot cross',async()=>{
 for(const ch of ['admin','customer-upload']){
  const boot=policy(ch),prep={...boot,mode:'prepare'},e=await env(boot),path='/internal/v1/'+ch+'/signing',fixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:signerFingerprints[ch]};
  assert.notEqual(audience(boot,'issue_comment'),audience(prep,'issue_comment'));
  assert.equal(claimsAllowed(claims(boot),prep),false);
  assert.equal((await handler(boot,async()=>claims(boot))(req(boot,path,'PUT',fixture),e)).status,201);
  const h=handler(prep,async()=>claims(prep));
  assert.deepEqual(await (await h(req(prep,path),e)).json(),fixture);
  assert.equal((await h(req(prep,path,'PUT',fixture),e)).status,403);
  assert.equal((await h(req(prep,'/v1/apps/admin/install.apk'),e)).status,404);
  if(ch==='admin'){
   const p={...boot,mode:'publish'},pub=handler(p,async()=>claims(p));
   const prefix='/internal/v1/admin/releases/24';
   const hash='a'.repeat(64),bytes=new TextEncoder().encode('signed fixture'),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   const headers={'content-length':String(bytes.length),'x-apk-sha256':digest,'x-candidate-sha256':hash};
   assert.equal((await pub(new Request(p.origin+prefix+'/apk',{method:'PUT',headers,body:bytes}),e)).status,201);
   const manifest={schema:1,app:'admin',channel:'admin',packageName:p.applicationId,versionCode:24,versionName:'0.1.18',minSupportedVersionCode:1,size:bytes.length,sha256:digest,signerSha256:signerFingerprints.admin,objectKey:'admin/releases/24/fbmn-admin.apk',notes:'FBMN Sales',releasedAt:'2026-12-11T00:00:00.000Z'};
   assert.equal((await pub(req(p,'/v1/apps/admin/latest'),e)).status,404);
   const raw=JSON.stringify(manifest);
   assert.equal((await pub(new Request(p.origin+prefix+'/promote',{method:'POST',headers:{'content-length':String(new TextEncoder().encode(raw).length),'x-candidate-sha256':hash},body:raw}),e)).status,200);
   const serve={...p,mode:'serve',authorizedRunId:null},publicOnly=handler(serve,async()=>null);
   assert.equal((await publicOnly(req(serve,'/v1/apps/admin/latest'),e)).status,200);
   assert.equal((await publicOnly(req(serve,path),e)).status,403);
   assert.equal((await publicOnly(req(serve,'/v1/apps/customer/latest'),e)).status,403);
  }else{
   assert.equal(validPolicy({...prep,mode:'publish'}),false);
   const prefix='/internal/v1/customer-upload/bundles/25';
   const bytes=new TextEncoder().encode('signed bundle'),hash='b'.repeat(64),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   assert.equal((await h(new Request(prep.origin+prefix+'/aab',{method:'PUT',headers:{'content-length':String(bytes.length),'x-apk-sha256':digest,'x-candidate-sha256':hash},body:bytes}),e)).status,201);
   assert.ok(e.RELEASES.rows.has('_private/play/25/fbmn-order.aab'));
   assert.equal((await h(req(prep,'/_private/play/25/fbmn-order.aab'),e)).status,404);
  }
 }
});

// Model the actual commissioned encrypted envelope from the previous Worker.
const customerKey='_private/signing/customer-app.json';
const customerFixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:signerFingerprints['customer-app']};
async function customerEnvelope(p,e,fixture=customerFixture){
 const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12));
 const raw=Uint8Array.from((await e.SIGNER_WRAP_KEY.get()).match(/../g),s=>parseInt(s,16));
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(p.instanceId+':'+p.repository.id+':'+customerKey)},key,enc.encode(JSON.stringify(fixture)));
 const b64=v=>btoa(String.fromCharCode(...v));
 return JSON.stringify({schema:1,instanceId:p.instanceId,iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))});
}
test('pinned Customer readiness repairs one missing replica but never generates another identity',async()=>{
 const p=policy('customer-app'),e=await env(p),h=handler(p,async()=>claims(p)),verify='/internal/v1/verify',path='/internal/v1/customer-app/signing';
 assert.equal((await h(req(p,verify),e)).status,503);
 assert.equal((await h(req(p,path,'PUT',customerFixture),e)).status,403);
 assert.equal((await handler({...p,mode:'bootstrap'},async()=>claims(p))(req(p,path,'PUT',customerFixture),e)).status,503);
 const envelope=await customerEnvelope(p,e);
 for(const [survivor,missing] of [[e.RELEASES,e.SIGNING_BACKUP],[e.SIGNING_BACKUP,e.RELEASES]]){
  survivor.rows.delete(customerKey);missing.rows.delete(customerKey);
  await survivor.put(customerKey,envelope);
  assert.equal((await handler(p,async()=>null)(req(p,verify),e)).status,401);
  assert.equal(await missing.head(customerKey),null);
  const res=await h(req(p,verify),e);
  assert.equal(res.status,200);
  const receipt=await res.json();
  assert.equal(receipt.signerSha256,customerFixture.signerSha256);
  assert.equal(receipt.signingInitialized,true);assert.equal(receipt.backupInitialized,true);
  assert.equal(receipt.p12,undefined);assert.equal(receipt.password,undefined);
  assert.equal(await (await missing.get(customerKey)).text(),envelope);
 }
 e.SIGNING_BACKUP.rows.delete(customerKey);
 const wrong=await customerEnvelope(p,e,{...customerFixture,signerSha256:signerFingerprints['customer-upload']});
 await e.RELEASES.put(customerKey,wrong);
 assert.equal((await h(req(p,verify),e)).status,500);
 assert.equal(await e.SIGNING_BACKUP.head(customerKey),null);
 await e.SIGNING_BACKUP.put(customerKey,envelope);
 assert.equal((await h(req(p,verify),e)).status,500);
});

test('direct Customer APK publishes only the pinned app signer, exact channel and even version',async()=>{
 const p=policy('customer-app'),e=await env(p);
 const path='/internal/v1/customer-app/signing',fixture=customerFixture;
 const envelope=await customerEnvelope(p,e);
 await e.RELEASES.put(customerKey,envelope);await e.SIGNING_BACKUP.put(customerKey,envelope);
 const h=handler(p,async()=>claims(p)),prefix='/internal/v1/customer-app/releases/28';
 assert.equal((await h(req(p,path,'PUT',fixture),e)).status,403);
 assert.equal((await h(req(p,'/internal/v1/customer-app/releases/29/state'),e)).status,400);
 assert.equal((await h(req(p,'/internal/v1/admin/releases/28/state'),e)).status,404);
 assert.equal((await h(req(p,'/v1/apps/admin/install.apk'),e)).status,404);
 const bytes=new TextEncoder().encode('signed Customer fixture'),candidate='a'.repeat(64),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 const headers={'content-length':String(bytes.length),'x-apk-sha256':digest,'x-candidate-sha256':candidate};
 assert.equal((await h(req(p,path),e)).status,403);
 assert.equal((await h(new Request(p.origin+prefix+'/apk',{method:'PUT',headers,body:bytes}),e)).status,403);
 assert.equal((await h(req(p,prefix+'/signing'),e)).status,400);
 const keyReq=(digest,version=28)=>new Request(p.origin+'/internal/v1/customer-app/releases/'+version+'/signing',{headers:{'x-candidate-sha256':digest}});
 assert.equal((await handler(p,async()=>({...claims(p),run_id:'123'}))(keyReq(candidate),e)).status,401);
 assert.deepEqual(await (await h(keyReq(candidate),e)).json(),fixture);
 assert.equal((await h(keyReq('b'.repeat(64)),e)).status,409);
 assert.equal((await h(keyReq(candidate,30),e)).status,409);
 assert.equal((await h(new Request(p.origin+prefix+'/apk',{method:'PUT',headers,body:bytes}),e)).status,201);
 assert.equal((await h(keyReq(candidate),e)).status,409);
 const manifest={schema:1,app:'customer-app',channel:'customer-app',packageName:p.applicationId,versionCode:28,versionName:'0.1.20',minSupportedVersionCode:1,size:bytes.length,sha256:digest,signerSha256:fixture.signerSha256,objectKey:'customer-app/releases/28/fbmn-customer-app.apk',notes:'FBMN Order',releasedAt:'2026-12-12T00:00:00.000Z'};
 const promote=async m=>{const raw=JSON.stringify(m);return h(new Request(p.origin+prefix+'/promote',{method:'POST',headers:{'content-length':String(new TextEncoder().encode(raw).length),'x-candidate-sha256':candidate},body:raw}),e);};
 assert.equal((await promote({...manifest,signerSha256:signerFingerprints['customer-upload']})).status,400);
 // Temporary Customer distribution has no forced minimum-version policy.
 // Reject a value that would strand all future supported release commands.
 assert.equal((await promote({...manifest,minSupportedVersionCode:28})).status,400);
 assert.equal(await e.RELEASES.head('customer-app/latest.json'),null);
 assert.equal((await promote(manifest)).status,200);
 const serve={...p,mode:'serve',authorizedRunId:null},pub=handler(serve,async()=>null);
 assert.equal((await pub(req(serve,path),e)).status,403);
 assert.equal((await pub(req(serve,'/v1/apps/admin/latest'),e)).status,403);
 const res=await pub(req(serve,'/v1/apps/customer-app/latest'),e);
 assert.equal(res.status,200);
 assert.equal((await res.json()).downloadUrl,'/v1/apps/customer-app/download/28.apk');
 const prep={...p,mode:'prepare',authorizedRunId:'789'};
 const oldPublic=handler(prep,async()=>null);
 assert.equal((await oldPublic(req(prep,'/v1/apps/customer-app/latest'),e)).status,200);
 assert.equal((await oldPublic(req(prep,'/v1/apps/customer-app/download/28.apk'),e)).status,200);
});

test('Customer prepare signs one exact candidate without any APK/manifest writes or public pointer change',async()=>{
 const pub=policy('customer-app'),p={...pub,mode:'prepare'},e=await env(p);
 const envelope=await customerEnvelope(p,e);
 await e.RELEASES.put(customerKey,envelope);await e.SIGNING_BACKUP.put(customerKey,envelope);
 const h=handler(p,async()=>claims(p)),prefix='/internal/v1/customer-app/releases/42',verify='/internal/v1/verify';
 const candidate='a'.repeat(64);
 const keyReq=(digest,version=42)=>new Request(p.origin+'/internal/v1/customer-app/releases/'+version+'/signing',{headers:{'x-candidate-sha256':digest}});
 // Distinct audience and exact run, pinned app signer, no generic key retrieval.
 assert.equal((await handler(p,async()=>claims(pub))(keyReq(candidate),e)).status,401);
 assert.equal((await handler(p,async()=>({...claims(p),run_id:'999'}))(keyReq(candidate),e)).status,401);
 assert.equal((await h(req(p,verify),e)).status,200);
 assert.equal((await h(req(p,'/internal/v1/customer-app/signing'),e)).status,403);
 assert.equal((await h(req(p,'/internal/v1/customer-app/signing','PUT',customerFixture),e)).status,403);
 assert.equal((await h(keyReq(candidate,43),e)).status,400);
 assert.deepEqual(await (await h(keyReq(candidate),e)).json(),customerFixture);
 assert.equal((await h(keyReq('b'.repeat(64)),e)).status,409);
 assert.equal((await h(keyReq(candidate,44),e)).status,409);
 for(const [method,suffix] of [['GET','state'],['GET','apk'],['PUT','apk'],['POST','promote']]){
  assert.equal((await h(req(p,prefix+'/'+suffix,method,method==='GET'?undefined:{}),e)).status,404);
 }
 assert.equal(await e.RELEASES.head('customer-app/latest.json'),null);
 assert.equal(await e.RELEASES.head('customer-app/releases/42/fbmn-customer-app.apk'),null);
 assert.equal(await e.RELEASES.head('customer-app/releases/42/manifest.json'),null);
 // Prepare refuses a missing replica; it does not regenerate or repair it.
 e.SIGNING_BACKUP.rows.delete(customerKey);
 assert.equal((await h(req(p,verify),e)).status,500);
 assert.equal(await e.SIGNING_BACKUP.head(customerKey),null);
});
