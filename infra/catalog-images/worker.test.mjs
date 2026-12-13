import assert from 'node:assert/strict';
import {test} from 'node:test';
import {handler} from './worker.mjs';
const jpeg=Uint8Array.from([255,216,255,224,0,2,255,217]);
function setup(role='ADMIN',status=200,renewed,adminRole='OWNER',denial,reply){
 const objects=new Map();
 const bucket={
   async put(key,bytes,opts){
     assert.equal(opts.onlyIf.etagDoesNotMatch,'*');
     if(objects.has(key)) return null;
     const copy=Uint8Array.from(bytes);
     const o={size:copy.length,httpMetadata:opts.httpMetadata,httpEtag:'"fixture"',body:copy};
     objects.set(key,o);return o;
   },
   async get(key){return objects.get(key)??null;},
   async head(key){return objects.get(key)??null;},
 };
 const calls=[];
 const app=handler(async(url,init)=>{
   calls.push({url,init});
   assert.equal(url,'https://api.example.invalid/api/v1/admin/image-upload-session');
   assert.equal(init.redirect,'manual');
   if(reply)return reply(calls.length,init);
   assert.ok(['Bearer admin.signed',...(renewed?['Bearer '+renewed]:[])].includes(init.headers.Authorization));
   return Response.json(denial?{error:denial}:{user:{role,adminRole}},{status,headers:renewed===undefined?{}:{'x-tando-session':renewed}});
 });
 const call=(path,method='GET',body,headers={})=>app(new Request('https://images.invalid'+path,{method,headers,body}),{IMAGES:bucket,FBMN_API_ORIGIN:'https://api.example.invalid',FBMN_WEB_ORIGIN:'https://app.example.invalid'});
 const upload=(bytes=jpeg,overrides={})=>call('/v1/images','POST',bytes,{
   authorization:'Bearer admin.signed','content-type':'image/jpeg','content-length':String(bytes.length),...overrides,
 });
 return {call,upload,calls,objects};
}
test('admin-only bounded JPEG write, opaque immutable key, public read and no arbitrary R2 path',async()=>{
 const {call,upload,objects}=setup();
 assert.equal((await call('/v1/images','POST',jpeg)).status,401);
 assert.equal((await upload(jpeg,{'content-type':'image/svg+xml'})).status,415);
 assert.equal((await upload(jpeg,{'content-length':'2097153'})).status,413);
 assert.equal((await upload(jpeg,{'content-length':'4'})).status,400);
 assert.equal((await upload(Uint8Array.from([1,2,3,4,5]))).status,400);
 assert.equal(objects.size,0);
 const saved=await upload();assert.equal(saved.status,201);
 const {imageKey}=await saved.json();
 assert.match(imageKey,/^[0-9a-f-]{36}\.jpg$/);
 const path='/v1/images/'+imageKey;
 const read=await call(path);assert.equal(read.status,200);
 assert.equal(read.headers.get('content-type'),'image/jpeg');
 assert.deepEqual(new Uint8Array(await read.arrayBuffer()),jpeg);
 assert.equal((await call(path,'HEAD')).status,200);
 assert.equal((await call(path,'DELETE')).status,404);
 assert.equal((await call('/v1/images/_private/signing/admin.json')).status,404);
 assert.equal((await call('/v1/images/'+imageKey.toUpperCase())).status,404);
 assert.equal(objects.size,1);
});
test('non-admin, revoked or unavailable backend, redirect and cross-origin write fail closed',async()=>{
 for(const [role,status,want] of [['CUSTOMER',200,403],['ADMIN',401,401],['ADMIN',403,403],['ADMIN',302,503],['ADMIN',503,503]]){
   const {upload,objects}=setup(role,status);
   assert.equal((await upload()).status,want);assert.equal(objects.size,0);
 }
 const {upload,objects,calls}=setup();
 assert.equal((await upload(jpeg,{origin:'https://evil.invalid'})).status,403);
 assert.equal(calls.length,0);assert.equal(objects.size,0);
});

test('renewal is returned only after admin authorization, never on public reads',async()=>{
 const {upload,call}=setup('ADMIN',200,'renewed.signed');
 const bad=await upload(jpeg,{'content-type':'image/svg+xml'});
 assert.equal(bad.status,415);
 assert.equal(bad.headers.get('x-tando-session'),'renewed.signed');
 const saved=await upload();
 assert.equal(saved.status,201);
 assert.equal(saved.headers.get('x-tando-session'),'renewed.signed');
 const {imageKey}=await saved.json();
 assert.equal((await call('/v1/images/'+imageKey)).headers.get('x-tando-session'),null);
 for(const [role,status,token] of [['CUSTOMER',200,'bad.signed'],['ADMIN',401,'bad.signed'],['ADMIN',200,'invalid token']]){
   const fixture=setup(role,status,token);
   assert.equal((await fixture.upload()).headers.get('x-tando-session'),null);
   assert.equal(fixture.objects.size,0);
 }
});

test('paused upload preserves only validated session renewal without writing R2',async()=>{
 for(const [token,denial,code,expected] of [
  ['renewed.signed','npp_paused','npp_paused','renewed.signed'],
  [undefined,'npp_paused','npp_paused',null],
  ['invalid token','npp_paused','auth_unavailable',null],
  ['renewed.signed','other_error','auth_unavailable',null],
 ]){
  const {upload,objects}=setup('ADMIN',503,token,'OWNER',denial);
  const response=await upload();
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:code});
  assert.equal(response.headers.get('x-tando-session'),expected);
  assert.equal(objects.size,0);
 }
});
test('body completion rechecks live access with rotated session before R2 put',async()=>{
 for(const [status,code,replacement,expected] of [
  [403,'account_unavailable',undefined,null],
  [503,'npp_paused',undefined,'first.signed'],
  [503,'npp_paused','second.signed','second.signed'],
  [200,null,'second.signed','second.signed'],
 ]){
  const {upload,objects,calls}=setup('ADMIN',200,undefined,'OWNER',undefined,(number,init)=>{
   if(number===1){
    assert.equal(init.headers.Authorization,'Bearer admin.signed');
    return Response.json({user:{role:'ADMIN',adminRole:'OWNER'}},{headers:{'x-tando-session':'first.signed'}});
   }
   assert.equal(number,2);assert.equal(init.headers.Authorization,'Bearer first.signed');
   return Response.json(status===200?{user:{role:'ADMIN',adminRole:'OWNER'}}:{error:code},
    {status,headers:replacement?{'x-tando-session':replacement}:{}});
  });
  const response=await upload();
  assert.equal(response.status,status===200?201:status);
  assert.equal(response.headers.get('x-tando-session'),expected);
  assert.equal(calls.length,2);
  assert.equal(objects.size,status===200?1:0);
  if(code)assert.deepEqual(await response.json(),{error:code});
 }
});
test('production PWA can decode public JPEGs without granting browser uploads',async()=>{
 const {upload,call,calls,objects}=setup();
 const saved=await upload();
 const {imageKey}=await saved.json();
 const path='/v1/images/'+imageKey;
 const origin='https://app.example.invalid';
 for(const method of ['GET','HEAD']){
   const res=await call(path,method,undefined,{origin});
   assert.equal(res.status,200);
   assert.equal(res.headers.get('access-control-allow-origin'),origin);
   assert.equal(res.headers.get('access-control-allow-credentials'),null);
   assert.equal(res.headers.get('content-type'),'image/jpeg');
   assert.equal(res.headers.get('cache-control'),'public, max-age=31536000, immutable');
   if(method==='GET')assert.deepEqual(new Uint8Array(await res.arrayBuffer()),jpeg);
 }
 const other=await call(path,'GET',undefined,{origin:'https://other.invalid'});
 assert.notEqual(other.headers.get('access-control-allow-origin'),'https://other.invalid');
 const rejected=await upload(jpeg,{origin});
 assert.equal(rejected.status,403);
 assert.equal(rejected.headers.get('access-control-allow-origin'),null);
 assert.equal(calls.length,2);
 assert.equal(objects.size,1);
 const health=await call('/health','GET',undefined,{origin});
 assert.equal(health.headers.get('access-control-allow-origin'),null);
});

test('popup PNG upload preserves bytes and MIME on public GET and HEAD',async()=>{
 const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=','base64'));
 const {upload,call,objects}=setup();
 const headers={'content-type':'image/png'};
 assert.equal((await upload(jpeg,headers)).status,400);
 assert.equal((await upload(png)).status,400);
 assert.equal((await upload(png.slice(0,-1),headers)).status,400);
 const huge=png.slice();new DataView(huge.buffer).setUint32(16,2049);
 assert.equal((await upload(huge,headers)).status,400);
 assert.equal((await upload(png,{...headers,origin:'https://app.example.invalid'})).status,403);
 assert.equal(objects.size,0);
 const saved=await upload(png,headers);assert.equal(saved.status,201);
 const {imageKey}=await saved.json();assert.match(imageKey,/^[0-9a-f-]{36}\.png$/);
 const path='/v1/images/'+imageKey;
 for(const method of ['GET','HEAD']){
   const res=await call(path,method,undefined,{origin:'https://app.example.invalid'});
   assert.equal(res.status,200);
   assert.equal(res.headers.get('content-type'),'image/png');
   assert.equal(res.headers.get('access-control-allow-origin'),'https://app.example.invalid');
   assert.equal(res.headers.get('x-content-type-options'),'nosniff');
   if(method==='GET')assert.deepEqual(new Uint8Array(await res.arrayBuffer()),png);
 }
 assert.equal((await call(path.replace(/\.png$/,'.jpg'))).status,404);
 objects.get('catalog/'+imageKey).httpMetadata.contentType='image/jpeg';
 assert.equal((await call(path)).status,404);
 assert.equal((await call(path,'HEAD')).status,404);
});

test('missing or inherited target refuses requests without transport or bucket access',async()=>{
 let calls=0;const app=handler(()=>{calls++;throw Error('must not dispatch')});
 const request=new Request('https://images.invalid/v1/images',{method:'POST',headers:{authorization:'Bearer admin.signed'}});
 const bucket=new Proxy({},{get(){calls++;throw Error('must not access bucket')}});
 for(const env of [{IMAGES:bucket},{IMAGES:bucket,FBMN_API_ORIGIN:'https://ik5uf7pptx22qo81b0vzfr2e.sin.prisma.build',FBMN_WEB_ORIGIN:'https://app.example.invalid'},{IMAGES:bucket,FBMN_API_ORIGIN:'https://api.example.invalid',FBMN_WEB_ORIGIN:'https://tando-web-4kk.pages.dev'}])assert.equal((await app(request,env)).status,503);
 assert.equal(calls,0);
});

test('public entrypoint remains locked until independent production bindings are verified',async()=>{
  const {default:worker}=await import('./worker.mjs');
  const env=new Proxy({},{get(){throw Error('must not access provider bindings')}});
  const result=await worker.fetch(new Request('https://worker.example.invalid/health'),env);
  assert.equal(result.status,503);
});

test('public email logo reads exactly one fixed private R2 object',async()=>{
 const {call,objects,calls}=setup();
 const path='/branding/fbmn-transparent-logo.webp',bytes=Uint8Array.from([82,73,70,70,4,0,0,0,87,69,66,80]);
 assert.equal((await call(path)).status,404);
 objects.set(path.slice(1),{size:bytes.length,httpMetadata:{contentType:'image/webp'},body:bytes});
 const logo=await call(path);assert.equal(logo.status,200);
 assert.equal(logo.headers.get('content-type'),'image/webp');
 assert.deepEqual(new Uint8Array(await logo.arrayBuffer()),bytes);
 const head=await call(path,'HEAD');assert.equal(head.status,200);assert.equal((await head.arrayBuffer()).byteLength,0);
 assert.equal((await call(path,'PUT',bytes)).status,404);
 assert.equal((await call(path+'?other=1')).status,404);
 assert.equal((await call('/branding/secret.json')).status,404);
 assert.equal(calls.length,0);
 objects.get(path.slice(1)).httpMetadata.contentType='text/html';
 assert.equal((await call(path)).status,404);
});

test('STAFF and unclassified ADMIN cannot write to the catalog image bucket',async()=>{
 for(const role of ['STAFF',null]){
  const {upload,objects}=setup('ADMIN',200,'staff-rotated.signed',role);
  const response=await upload();assert.equal(response.status,403);
  assert.equal((await response.json()).error,role==='STAFF'?'catalog_owner_required':'forbidden');
  assert.equal(response.headers.get('x-tando-session'),role==='STAFF'?'staff-rotated.signed':null);
  assert.equal(objects.size,0);
 }
 const bad=setup('ADMIN',200,'invalid token','STAFF');
 const denied=await bad.upload();assert.equal(denied.status,503);
 assert.equal(denied.headers.get('x-tando-session'),null);assert.equal(bad.objects.size,0);
});
