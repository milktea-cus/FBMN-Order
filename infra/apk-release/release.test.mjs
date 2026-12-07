import test from 'node:test';
import assert from 'node:assert/strict';
import { handler, parseRange, validateManifest } from './worker.mjs';
import { authorize, claimsAllowed, claimsFailure, AUDIENCE, ADMIN_ISSUE_AUDIENCE, JWKS_URI, JWKS_SNAPSHOT_KEY, JWKS_MAX_AGE } from './oidc.mjs';

// Node test double: enforce the fixed byte count, as the Workers runtime does.
const fixedLengths=[];
globalThis.FixedLengthStream=class {
  constructor(length){
    fixedLengths.push(length);
    let size=0;
    const stream=new TransformStream({
      transform(chunk,controller){
        size+=chunk.byteLength;
        if(size>length)throw Error('oversize stream');
        controller.enqueue(chunk);
      },
      flush(){if(size!==length)throw Error('truncated stream');}
    });
    this.readable=stream.readable;this.writable=stream.writable;
  }
};
const enc=new TextEncoder();
const hex=buffer=>Buffer.from(buffer).toString('hex');
const digest=async bytes=>hex(await crypto.subtle.digest('SHA-256',bytes));
const b64url=bytes=>Buffer.from(bytes).toString('base64url');
const claims=()=>{const now=Math.floor(Date.now()/1000);return {
  iss:'https://token.actions.githubusercontent.com',aud:AUDIENCE,
  sub:'repo:doduytan750-arch@362975011/tando@1477542537:environment:apk-production',
  repository:'doduytan750-arch/tando',repository_id:'1477542537',repository_owner_id:'362975011',
  actor_id:'362975011',ref:'refs/heads/main',event_name:'workflow_dispatch',
  workflow_ref:'doduytan750-arch/tando/.github/workflows/apk-release.yml@refs/heads/main',
  environment:'apk-production',sha:'a'.repeat(40),workflow_sha:'a'.repeat(40),run_attempt:'1',runner_environment:'github-hosted',ref_type:'branch',run_id:'1234',iat:now,nbf:now,exp:now+300
};};
test('OIDC trust boundaries and real RS256 signature verification',async()=>{
  const c=claims();
  assert.ok(claimsAllowed(c));
  assert.equal(claimsFailure({...c,aud:'wrong'}),'aud');
  assert.equal(claimsFailure({...c,workflow_sha:'b'.repeat(40)}),'workflow_sha');
  assert.ok(claimsAllowed({...c,actor_id:'42'}));
  assert.ok(claimsAllowed({...c,event_name:'issue_comment'}));
  assert.ok(claimsAllowed({...c,event_name:'issue_comment',aud:ADMIN_ISSUE_AUDIENCE}));
  assert.equal(claimsAllowed({...c,event_name:'issue_comment',aud:'tando-apk-admin-auth-pilot-v1'}),false);
  assert.equal(claimsAllowed({...c,aud:ADMIN_ISSUE_AUDIENCE}),false);
  assert.equal(claimsAllowed({...c,event_name:'issue_comment',aud:ADMIN_ISSUE_AUDIENCE,actor_id:'42'}),false);
  assert.equal(claimsAllowed({...c,event_name:'issue_comment',aud:ADMIN_ISSUE_AUDIENCE,run_attempt:'2'}),false);
  assert.equal(claimsAllowed({...c,event_name:'issue_comment',actor_id:'42'}),false);
  assert.equal(claimsAllowed({...c,event_name:'issue_comment',run_attempt:'2'}),false);
  assert.ok(claimsAllowed({...c,sub:'repo:doduytan750-arch/tando:environment:apk-production'}));
  for(const [name,value] of Object.entries({iss:'evil',aud:'other',sub:'other',repository_id:'2',
    repository_owner_id:'3',repository:'fork/tando',actor_id:'0',run_attempt:'2',runner_environment:'self-hosted',ref_type:'tag',workflow_sha:'b'.repeat(40),ref:'refs/heads/pr',
    event_name:'pull_request',workflow_ref:'other.yml',job_workflow_ref:'other.yml',
    environment:'preview',exp:c.iat-1,nbf:c.iat+1000,iat:c.iat-1000,sha:'oops'})){
    assert.equal(claimsAllowed({...c,[name]:value}),false,name);
  }
  const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
  const jwks=async (url, init)=>{
    assert.equal(url,'https://token.actions.githubusercontent.com/.well-known/jwks');
    assert.equal(init.method,'GET');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Accept,'application/json');
    assert.equal(init.headers['User-Agent'],'tando-apk-release/1 (+https://github.com/doduytan750-arch/tando)');
    assert.equal(init.headers.Authorization,undefined);
    return Response.json({keys:[jwk]});
  };
  const h=b64url(JSON.stringify({alg:'RS256',kid:'test-key'}));
  const p=b64url(JSON.stringify(c));
  const sig=b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,enc.encode(h+'.'+p)));
  const req=t=>new Request('https://release.test/internal',{headers:{authorization:'Bearer '+t}});
  assert.deepEqual(await authorize(req(h+'.'+p+'.'+sig),jwks),c);
  assert.equal(await authorize(req(h+'.'+p+'.'+b64url(new Uint8Array(256))),jwks),null);
  assert.equal(await authorize(req(h+'.'+b64url(JSON.stringify({...c,run_id:'1235'}))+'.'+sig),jwks),null);
  assert.equal(await authorize(req(h+'.'+p+'.'+sig),async()=>Response.json({keys:[]})),null);

  // Real signature verification from a fresh operator-provisioned JWKS snapshot
  // is only possible during primary fetch failure, never after an authoritative 200.
  const jwt=h+'.'+p+'.'+sig, now=Math.floor(Date.now()/1000);
  const snapshot={schema:1,issuer:'https://token.actions.githubusercontent.com',
    jwksUri:JWKS_URI,fetchedAt:now,keys:[jwk]};
  let failure, source, calls=0;
  const networkDown=async()=>{calls++;throw Error('network down');};
  const opts={loadSnapshot:async()=>snapshot,reportSource:s=>{source=s;}};
  const report=s=>{failure=s;};
  assert.deepEqual(await authorize(req(jwt),networkDown,report,opts),c);
  assert.equal(source,'snapshot');assert.equal(calls,2);
  assert.deepEqual(await authorize(req(jwt),async()=>new Response(null,{status:503}),report,opts),c);
  assert.equal(await authorize(req(jwt),async()=>Response.json({keys:[]}),report,opts),null);
  assert.equal(failure,'jwks_key');
  assert.equal(await authorize(req(jwt),async()=>new Response('not JSON'),report,opts),null);
  assert.equal(failure,'jwks_parse');
  assert.equal(await authorize(req(h+'.'+p+'.'+b64url(new Uint8Array(256))),networkDown,report,opts),null);
  assert.equal(failure,'signature');
  for(const [candidate,reason] of [
    [null,'jwks_snapshot_missing'],
    [{...snapshot,fetchedAt:now-JWKS_MAX_AGE},'jwks_snapshot_expired'],
    [{...snapshot,fetchedAt:now+100},'jwks_snapshot_expired'],
    [{...snapshot,jwksUri:'https://evil.example/jwks'},'jwks_snapshot_invalid'],
    [{...snapshot,keys:[jwk,jwk]},'jwks_snapshot_invalid'],
    [{...snapshot,keys:[{...jwk,kid:'other-key'}]},'jwks_key']
  ]){
    assert.equal(await authorize(req(jwt),networkDown,report,{loadSnapshot:async()=>candidate}),null);
    assert.equal(failure,reason);
  }
  let loaded=false;
  assert.deepEqual(await authorize(req(jwt),jwks,report,{loadSnapshot:async()=>{loaded=true;return snapshot;},reportSource:s=>{source=s;}}),c);
  assert.equal(loaded,false);assert.equal(source,'live');
  // Simulate an edge that rejects a missing User-Agent as HTTP 403. A fresh
  // signed JWT must verify against the live HTTPS source without requiring
  // any snapshot, rather than accepting an expired public-key cache.
  let sourceCalls=0;
  const edge=async (url, init)=>{
    sourceCalls++;
    if(init.headers['User-Agent']!=='tando-apk-release/1 (+https://github.com/doduytan750-arch/tando)')
      return new Response(null,{status:403});
    return Response.json({keys:[jwk]});
  };
  source='unknown';
  loaded=false;
  assert.deepEqual(await authorize(req(jwt),edge,report,{
    loadSnapshot:async()=>{loaded=true;return {...snapshot,fetchedAt:now-JWKS_MAX_AGE};},
    reportSource:s=>{source=s;}
  }),c);
  assert.equal(loaded,false);
  assert.equal(source,'live');
  assert.equal(sourceCalls,1);

  // Current Workers compatibility dates may throw before network I/O when
  // redirect:'error' is used. Manual mode works and still never follows redirects.
  const compatibleFetch=async (url,init)=>{
    if(init.redirect==='error')throw new TypeError('fetch_redirect_error flag required');
    assert.equal(url,JWKS_URI);
    assert.equal(init.redirect,'manual');
    return Response.json({keys:[jwk]});
  };
  assert.deepEqual(await authorize(req(jwt),compatibleFetch,report,{
    loadSnapshot:async()=>null,reportSource:s=>{source=s;}
  }),c);
  assert.equal(source,'live');
  let redirectCalls=0;
  assert.equal(await authorize(req(jwt),async (url,init)=>{
    redirectCalls++;
    assert.equal(url,JWKS_URI);
    assert.equal(init.redirect,'manual');
    // Even a redirect response containing the correct key is not authoritative.
    return Response.json({keys:[jwk]},{status:302,headers:{Location:'https://other.invalid/jwks'}});
  },report,{loadSnapshot:async()=>null}),null);
  assert.equal(redirectCalls,1);
  assert.equal(failure,'jwks_snapshot_missing');
  const followed=Response.json({keys:[jwk]});
  Object.defineProperty(followed,'redirected',{value:true});
  assert.equal(await authorize(req(jwt),async()=>followed,report,{loadSnapshot:async()=>null}),null);
  assert.equal(failure,'jwks_snapshot_missing');
});
class Bucket {
  objects=new Map();
  serial=0;
  async head(k){return this.objects.get(k)||null;}
  async get(k,opt={}){
    const o=await this.head(k);
    if(!o)return null;
    if(opt.onlyIf?.etagMatches&&opt.onlyIf.etagMatches!==o.etag)return {...o,body:undefined};
    const range=opt.range;
    const bytes=range?o.bytes.slice(range.offset,range.offset+range.length):o.bytes;
    return {...o,body:new Response(bytes).body,json:async()=>JSON.parse(new TextDecoder().decode(bytes))};
  }
  async put(k,value,opt={}){
    const bytes=new Uint8Array(await new Response(value).arrayBuffer());
    const sha=await digest(bytes);
    if(opt.sha256&&opt.sha256!==sha)throw Error('bad checksum');
    const old=this.objects.get(k);
    if(opt.onlyIf?.etagDoesNotMatch==='*'&&old)return null;
    if(opt.onlyIf?.etagMatches&&old?.etag!==opt.onlyIf.etagMatches)return null;
    const etag=String(++this.serial);
    const o={key:k,bytes,size:bytes.length,etag,httpEtag:'"'+etag+'"',
      checksums:opt.sha256?{sha256:Buffer.from(sha,'hex')}:{}};
    this.objects.set(k,o);return o;
  }
}
const APK=enc.encode('test-apk-content');
const signer='a'.repeat(64);
const fakeSigning={p12:'dGVzdA==',password:'a'.repeat(48),signerSha256:signer};
const manifest=async(ch='admin',v=1,overrides={})=>({
  schema:1,app:ch,channel:ch,packageName:ch==='admin'?'vn.tando.sales':'vn.tando.order',
  versionCode:v,versionName:'1.0.0',minSupportedVersionCode:1,size:APK.length,
  sha256:await digest(APK),signerSha256:signer,objectKey:ch+'/releases/'+v+'/tando-'+ch+'.apk',
  notes:'test',releasedAt:'2026-11-30T00:00:00.000Z',...overrides
});
function setup(eventName='workflow_dispatch',aud=AUDIENCE,existingEnv=null){
  const env=existingEnv??{RELEASES:new Bucket(),ADMIN_WRAP_KEY:'1'.repeat(64),CUSTOMER_WRAP_KEY:'2'.repeat(64),
    SIGNING_BOOTSTRAP_ENABLED:'true',PUBLISH_ENABLED:'false'};
  const app=handler(async req=>req.headers.get('authorization')==='Bearer test'?{...claims(),event_name:eventName,aud}:null);
  const call=(path,method='GET',body=null,headers={},auth=true)=>{
    if(body!==null&&!(body instanceof Uint8Array))body=enc.encode(JSON.stringify(body));
    if(body!==null)headers={...headers,'content-length':String(body.length)};
    return app(new Request('https://release.test'+path,{method,headers:{...headers,...(auth?{authorization:'Bearer test'}:{})},body}),env);
  };
  const stage=async(v=1,ch='admin',bytes=APK)=>call('/internal/v1/'+ch+'/releases/'+v+'/apk','PUT',bytes,{'x-apk-sha256':await digest(bytes)});
  const promote=async(v=1,overrides={})=>call('/internal/v1/admin/releases/'+v+'/promote','POST',await manifest('admin',v,overrides));
  return {env,call,stage,promote};
}
test('manifest validation and Range parsing',async()=>{
  const m=await manifest();
  assert.ok(validateManifest(m,'admin',1));
  for(const change of [{packageName:'vn.tando.order'},{objectKey:'_private/signing/admin.json'},
    {minSupportedVersionCode:2},{sha256:'wrong'},{size:0},{versionCode:0},{releasedAt:'yesterday'}]){
    assert.ok(!validateManifest({...m,...change},'admin',1));
  }
  assert.deepEqual(parseRange('bytes=2-4',10),{offset:2,length:3});
  assert.deepEqual(parseRange('bytes=8-',10),{offset:8,length:2});
  assert.deepEqual(parseRange('bytes=-4',10),{offset:6,length:4});
  for(const r of ['bytes=10-','bytes=4-3','bytes=-0','bytes=0-1,4-5','items=0-1'])assert.equal(parseRange(r,10),false);
});
test('private immutable signer, distinct channels, disabled gates',async()=>{
  const {env,call,stage}=setup();
  assert.equal((await call('/internal/v1/admin/signing','GET',null,{},false)).status,401);
  env.SIGNING_BOOTSTRAP_ENABLED='false';
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,403);
  env.SIGNING_BOOTSTRAP_ENABLED='true';
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,201);
  assert.deepEqual(await (await call('/internal/v1/admin/signing')).json(),fakeSigning);
  const stored=await env.RELEASES.get('_private/signing/admin.json');
  assert.equal((await stored.json()).password,undefined);
  assert.ok(!(new TextDecoder().decode(stored.bytes)).includes(fakeSigning.p12));
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,409);
  assert.equal((await call('/internal/v1/customer/signing','PUT',fakeSigning)).status,409);
  assert.equal((await call('/internal/v1/customer/signing','PUT',{...fakeSigning,signerSha256:'b'.repeat(64)})).status,201);
  assert.equal((await call('/_private/signing/admin.json','GET',null,{},false)).status,404);
  env.PUBLISH_ENABLED='false';
  assert.equal((await stage()).status,403);
});
test('no public staged object, immutable upload, verified promotion, independent channels, range',async()=>{
  const {env,call,stage,promote}=setup();
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,201);
  env.SIGNING_BOOTSTRAP_ENABLED='false';env.PUBLISH_ENABLED='true';
  assert.equal((await call('/v1/apps/admin/latest')).status,404);
  assert.equal((await promote()).status,409);
  assert.equal((await stage()).status,201);
  assert.equal((await stage()).status,200);
  assert.equal((await stage(1,'admin',enc.encode('changed'))).status,409);
  assert.equal((await call('/v1/apps/admin/download/1.apk')).status,404);
  const privateRead=await call('/internal/v1/admin/releases/1/apk');
  assert.equal(await digest(await privateRead.arrayBuffer()),await digest(APK));
  assert.equal((await promote(1,{sha256:'b'.repeat(64)})).status,409);
  assert.equal((await promote(1,{signerSha256:'b'.repeat(64)})).status,409);
  assert.equal((await promote()).status,200);
  const latest=await call('/v1/apps/admin/latest','GET',null,{},false);
  assert.equal(latest.headers.get('cache-control'),'no-store');
  assert.equal((await latest.json()).downloadUrl,'/v1/apps/admin/download/1.apk');
  assert.equal((await call('/v1/apps/customer/latest')).status,404);
  assert.equal((await promote()).status,409);
  assert.equal((await stage()).status,409);
  const partial=await call('/v1/apps/admin/download/1.apk','GET',null,{range:'bytes=1-3'},false);
  assert.equal(partial.status,206);
  assert.equal(fixedLengths.at(-1),3);
  assert.equal(partial.headers.get('content-length'),'3');
  assert.equal(partial.headers.get('content-range'),'bytes 1-3/'+APK.length);
  assert.equal(await partial.text(),new TextDecoder().decode(APK.slice(1,4)));
  assert.equal((await call('/v1/apps/admin/install.apk','HEAD')).headers.get('content-length'),String(APK.length));
  assert.equal((await call('/v1/apps/admin/install.apk','GET',null,{range:'bytes=999-'})).status,416);
  const full=await call('/v1/apps/admin/install.apk','GET',null,{range:'bytes=1-3','if-range':'"other"'});
  assert.equal(full.status,200);
  assert.equal(fixedLengths.at(-1),APK.length);
  assert.equal(full.headers.get('content-length'),String(APK.length));
  assert.equal(await digest(await full.arrayBuffer()),await digest(APK));
  assert.equal((await stage(2)).status,201);
  assert.equal((await promote(2,{minSupportedVersionCode:2})).status,200);
  assert.equal((await call('/v1/apps/admin/download/1.apk')).status,404);
  assert.equal((await stage(3)).status,201);
  assert.equal((await promote(3)).status,409);
});
test('parallel promotions cannot overwrite a newer pointer',async()=>{
  const {env,call,stage,promote}=setup();
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,201);
  env.SIGNING_BOOTSTRAP_ENABLED='false';env.PUBLISH_ENABLED='true';
  await stage(1);assert.equal((await promote()).status,200);
  await stage(2);await stage(3);
  const results=await Promise.all([promote(2),promote(3)]);
  assert.ok(results.some(r=>r.status===200));
  const latest=await (await call('/v1/apps/admin/latest')).json();
  assert.ok([2,3].includes(latest.versionCode));
  assert.equal((await promote(1)).status,409);
  assert.ok(await env.RELEASES.head('admin/releases/1/manifest.json'));
});

test('read-only verify reports safe readiness and never returns signing material',async()=>{
  const {env,call}=setup();
  env.SIGNING_BOOTSTRAP_ENABLED='false';
  env.PUBLISH_ENABLED='false';
  const denied=await call('/internal/v1/verify','GET',null,{},false);
  assert.equal(denied.status,401);
  assert.deepEqual(await denied.json(),{error:'unauthorized',stage:'unauthorized'});
  const result=await call('/internal/v1/verify');
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{ok:true,wrapKeysReady:true,oidcKeySource:'unknown',bootstrapEnabled:false,publishEnabled:false,publishChannels:{admin:false,customer:false},gatesValid:true,signingInitialized:{admin:false,customer:false}});
  assert.equal(env.RELEASES.objects.size,0);
  env.CUSTOMER_WRAP_KEY=env.ADMIN_WRAP_KEY;
  assert.equal((await (await call('/internal/v1/verify')).json()).wrapKeysReady,false);
  assert.equal((await call('/internal/v1/verify','POST',{})).status,404);
  const app=handler();
  const malformed=await app(new Request('https://release.test/internal/v1/verify',{headers:{authorization:'Bearer not-a-jwt'}}),env);
  assert.deepEqual(await malformed.json(),{error:'unauthorized',stage:'token_format'});
});

test('mutually exclusive production gates fail closed, including malformed or missing values',async()=>{
  const {env,call,stage,promote}=setup();
  assert.equal((await call('/internal/v1/admin/signing','PUT',fakeSigning)).status,201);
  for(const invalid of ['true','invalid',undefined]){
    env.SIGNING_BOOTSTRAP_ENABLED=invalid;env.PUBLISH_ENABLED='true';
    assert.equal((await stage()).status,403);
    assert.equal((await promote()).status,403);
    assert.equal((await call('/internal/v1/admin/releases/1/apk')).status,403);
    assert.equal((await (await call('/internal/v1/verify')).json()).gatesValid,false);
    env.SIGNING_BOOTSTRAP_ENABLED='true';env.PUBLISH_ENABLED=invalid;
    assert.equal((await call('/internal/v1/customer/signing','PUT',{...fakeSigning,signerSha256:'b'.repeat(64)})).status,403);
    assert.equal((await (await call('/internal/v1/verify')).json()).gatesValid,false);
  }
  assert.equal(env.RELEASES.objects.size,1);
  env.SIGNING_BOOTSTRAP_ENABLED='false';env.PUBLISH_ENABLED='true';
  assert.equal((await stage()).status,201);
});

test('snapshot object is not writable or readable through release API',async()=>{
  const {env,call}=setup();
  await env.RELEASES.put(JWKS_SNAPSHOT_KEY, JSON.stringify({schema:1}));
  assert.equal((await call('/'+JWKS_SNAPSHOT_KEY)).status,404);
  assert.equal((await call('/'+JWKS_SNAPSHOT_KEY,'PUT',{})).status,404);
  assert.equal((await call('/internal/v1/oidc/github-jwks.json','PUT',{})).status,404);
  assert.deepEqual(await (await env.RELEASES.get(JWKS_SNAPSHOT_KEY)).json(),{schema:1});
});


test('shared publish gate applies equally to Admin and Customer',async()=>{
  const {env,call,stage}=setup();
  env.SIGNING_BOOTSTRAP_ENABLED='false';
  for(const value of ['false',undefined,'invalid','TRUE']){
    env.PUBLISH_ENABLED=value;
    for(const ch of ['admin','customer']){
      assert.equal((await stage(1,ch)).status,403);
      assert.equal((await call('/internal/v1/'+ch+'/signing')).status,403);
      assert.equal((await call('/internal/v1/'+ch+'/releases/1/apk')).status,403);
      assert.equal((await call('/internal/v1/'+ch+'/releases/1/promote','POST',await manifest(ch))).status,403);
    }
    assert.deepEqual((await (await call('/internal/v1/verify')).json()).publishChannels,
      {admin:false,customer:false});
  }
  env.PUBLISH_ENABLED='true';
  assert.deepEqual((await (await call('/internal/v1/verify')).json()).publishChannels,
    {admin:true,customer:true});
  assert.equal((await stage(1,'admin')).status,201);
  assert.equal((await stage(1,'customer')).status,201);
});

test('owner issue command never grants Admin or key bootstrap access',async()=>{
  const {env,call}=setup('issue_comment');
  for(const ch of ['admin','customer']) {
    assert.equal((await call('/internal/v1/'+ch+'/signing','PUT',fakeSigning)).status,403);
  }
  assert.equal((await call('/internal/v1/admin/signing')).status,403);
  env.SIGNING_BOOTSTRAP_ENABLED='false';env.PUBLISH_ENABLED='true';
  assert.equal((await call('/internal/v1/admin/releases/1/apk')).status,403);
  assert.equal((await call('/internal/v1/admin/releases/1/apk','PUT',APK,{'x-apk-sha256':await digest(APK)})).status,403);
  assert.equal((await call('/internal/v1/admin/releases/1/promote','POST',await manifest('admin'))).status,403);
  assert.equal((await call('/internal/v1/customer/signing')).status,404);
  assert.equal((await call('/internal/v1/customer/releases/1/apk','PUT',APK,{'x-apk-sha256':await digest(APK)})).status,201);
});


test('owner Admin command publishes successive versions with the existing signer',async()=>{
  const {env,call:manual}=setup();
  assert.equal((await manual('/internal/v1/admin/signing','PUT',fakeSigning)).status,201);
  assert.equal((await manual('/internal/v1/customer/signing','PUT',{...fakeSigning,signerSha256:'b'.repeat(64)})).status,201);
  const adminKey=(await env.RELEASES.head('_private/signing/admin.json')).etag;
  const customerKey=(await env.RELEASES.head('_private/signing/customer.json')).etag;
  env.SIGNING_BOOTSTRAP_ENABLED='false';env.PUBLISH_ENABLED='true';
  const {call,stage,promote}=setup('issue_comment',ADMIN_ISSUE_AUDIENCE,env);
  const customer=setup('issue_comment',AUDIENCE,env);
  const readiness=async()=>(await (await call('/internal/v1/verify')).json()).publishChannels;
  assert.deepEqual(await readiness(),{admin:true,customer:false});
  assert.deepEqual((await (await customer.call('/internal/v1/verify')).json()).publishChannels,{admin:false,customer:true});
  assert.deepEqual((await (await manual('/internal/v1/verify')).json()).publishChannels,{admin:true,customer:true});
  assert.equal((await customer.call('/internal/v1/admin/signing')).status,403);
  assert.equal((await call('/internal/v1/customer/signing')).status,403);
  for(const ch of ['admin','customer']){
    assert.equal((await call('/internal/v1/'+ch+'/signing','PUT',fakeSigning)).status,403);
  }
  assert.equal((await stage(1,'customer')).status,403);
  assert.equal((await call('/internal/v1/customer/releases/1/apk')).status,403);
  assert.equal((await call('/internal/v1/customer/releases/1/promote','POST',await manifest('customer'))).status,403);
  assert.deepEqual(await (await call('/internal/v1/admin/signing')).json(),fakeSigning);
  assert.equal((await stage(1)).status,201);
  assert.equal((await call('/v1/apps/admin/latest','GET',null,{},false)).status,404);
  assert.equal((await promote(1,{versionName:'0.1.0'})).status,200);
  assert.deepEqual(await readiness(),{admin:true,customer:false});
  assert.equal((await stage(2)).status,201);
  const privateRead=await call('/internal/v1/admin/releases/2/apk');
  assert.equal(await digest(await privateRead.arrayBuffer()),await digest(APK));
  assert.equal((await promote(2,{versionName:'0.1.1',signerSha256:'b'.repeat(64)})).status,409);
  assert.equal((await promote(2,{versionName:'0.1.1'})).status,200);
  assert.equal((await promote(1,{versionName:'0.1.0'})).status,409);
  assert.equal((await stage(1)).status,409);
  assert.equal((await (await call('/v1/apps/admin/latest','GET',null,{},false)).json()).versionCode,2);
  assert.equal((await env.RELEASES.head('_private/signing/admin.json')).etag,adminKey);
  assert.equal((await env.RELEASES.head('_private/signing/customer.json')).etag,customerKey);
  assert.ok(await env.RELEASES.head('admin/releases/1/manifest.json'));
  assert.equal(await env.RELEASES.head('customer/latest.json'),null);
  const published=await call('/v1/apps/admin/install.apk','GET',null,{},false);
  assert.equal(await digest(await published.arrayBuffer()),await digest(APK));
  assert.equal((await customer.stage(1,'customer')).status,201);
  env.PUBLISH_ENABLED='false';
  assert.equal((await stage(3)).status,403);
  assert.deepEqual(await readiness(),{admin:false,customer:false});
});

test('public entrypoint remains locked until independent production bindings are verified',async()=>{
  const {default:worker}=await import('./worker.mjs');
  const env=new Proxy({},{get(){throw Error('must not access provider bindings')}});
  const result=await worker.fetch(new Request('https://worker.example.invalid/health'),env);
  assert.equal(result.status,503);
});
