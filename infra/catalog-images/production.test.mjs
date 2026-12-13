import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import worker,{target,productionHandler} from './production.mjs';
const contract=JSON.parse(readFileSync(new URL('./production-contract.json',import.meta.url),'utf8'));
test('first NPP image deployment pins the verified independent account, bucket and origins',async()=>{
 assert.equal(contract.accountId,'e29ec156139b3750d875a9c45ed477ec');
 assert.equal(contract.worker,'fbmn-order-images');
 assert.equal(contract.bucket,'fbmn-order-images');
 assert.equal(contract.origin,target.origin);
 assert.equal(contract.apiOrigin,target.apiOrigin);
 assert.equal(contract.pagesOrigin,target.pagesOrigin);
 assert.equal(contract.preview,false);assert.equal(contract.publicBucket,false);
 assert.deepEqual(contract.modules,['production.mjs','worker.mjs']);
 assert.equal(contract.mainModule,'production.mjs');
 let reads=0;
 const bytes=new Uint8Array([82,73,70,70,4,0,0,0,87,69,66,80]);
 const object={size:bytes.length,httpMetadata:{contentType:'image/webp'},body:bytes};
 const bucket={async get(key){reads++;return key==='branding/fbmn-transparent-logo.webp'?object:null;},async head(key){reads++;return key==='branding/fbmn-transparent-logo.webp'?object:null;},async put(){assert.fail('unexpected write');}};
 const call=(path,method='GET',origin=target.origin,env={IMAGES:bucket})=>worker.fetch(new Request(origin+path,{method}),env);
 assert.equal((await call('/health','GET',target.origin,{})).status,503);
 assert.equal((await call('/health','GET','https://other.example',{})).status,503);
 assert.equal((await call('/health')).status,200);
 const logo=await call('/branding/fbmn-transparent-logo.webp');
 assert.equal(logo.status,200);assert.equal(logo.headers.get('access-control-allow-origin'),target.pagesOrigin);
 assert.deepEqual(new Uint8Array(await logo.arrayBuffer()),bytes);
 assert.equal((await call('/branding/fbmn-transparent-logo.webp','HEAD')).status,200);
 assert.equal((await call('/_private/signing/admin.json')).status,404);
 assert.equal((await call('/branding/fbmn-transparent-logo.webp?other=1')).status,404);
 assert.equal((await call('/v1/images','POST')).status,401);
 assert.equal((await call('/v1/images/12345678-1234-4123-8123-123456789abc.png')).status,404);
 assert.equal((await call('/v1/images/12345678-1234-4123-8123-123456789abc.jpg','HEAD')).status,404);
 assert.equal((await call('/v1/images?x=1','POST')).status,404);
 assert.equal(reads,4);
});

test('pinned production entrypoint authorizes only Owner writes, verifies and serves immutable images to PWA',async()=>{
 const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=','base64'));
 const objects=new Map();
 let role='OWNER',status=200,calls=0;
 const app=productionHandler(async(url,init)=>{
  calls++;assert.equal(url,target.apiOrigin+'/api/v1/admin/image-upload-session');
  assert.equal(init.headers.Authorization,'Bearer fixture.signed');assert.equal(init.redirect,'manual');
  return Response.json(status===503?{error:'npp_paused'}:{user:{role:role==='CUSTOMER'?'CUSTOMER':'ADMIN',adminRole:role}},{status});
 });
 const env={IMAGES:{async put(key,bytes,opts){
  assert.match(key,/^catalog\/[a-f0-9-]+\.png$/);assert.equal(opts.onlyIf.etagDoesNotMatch,'*');
  assert.ok(!objects.has(key));const obj={size:bytes.length,body:bytes,httpMetadata:opts.httpMetadata,httpEtag:'"fixture"'};
  objects.set(key,obj);return obj;
 },async head(key){return objects.get(key)??null;},async get(key){return objects.get(key)??null;}}};
 const call=(path,method='GET',headers={},body)=>app.fetch(new Request(target.origin+path,{method,headers,body}),env);
 const upload=(extra={})=>call('/v1/images','POST',{Authorization:'Bearer fixture.signed','Content-Type':'image/png','Content-Length':String(png.length),...extra},png);
 for(const denied of ['STAFF','CUSTOMER','UNKNOWN']){
  role=denied;assert.equal((await upload()).status,403);
 }
 role='OWNER';status=503;
 const paused=await upload();assert.equal(paused.status,503);assert.deepEqual(await paused.json(),{error:'npp_paused'});
 assert.equal(objects.size,0);
 status=200;assert.equal((await upload({origin:target.pagesOrigin})).status,403);
 assert.equal(objects.size,0);assert.equal(calls,4);
 const saved=await upload();assert.equal(saved.status,201);assert.equal(calls,6);
 const {imageKey}=await saved.json();const path='/v1/images/'+imageKey;
 for(const method of ['HEAD','GET']){
  const read=await call(path,method,{origin:target.pagesOrigin});assert.equal(read.status,200);
  assert.equal(read.headers.get('content-type'),'image/png');
  assert.equal(read.headers.get('access-control-allow-origin'),target.pagesOrigin);
  assert.equal(read.headers.get('cache-control'),'public, max-age=31536000, immutable');
  if(method==='GET')assert.deepEqual(new Uint8Array(await read.arrayBuffer()),png);
 }
 for(const [deniedPath,method] of [['/v1/images','GET'],['/v1/images/_private/signing/admin.json','GET'],[path,'DELETE'],[path+'?x=1','GET'],['/branding/private.png','GET']]){
  assert.equal((await call(deniedPath,method)).status,404);
 }
 assert.equal(objects.size,1);
});
