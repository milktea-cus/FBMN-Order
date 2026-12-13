import {createRequire} from 'node:module';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {initializeFresh,inspectFresh} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
const dir=mkdtempSync(join(tmpdir(),'fbmn-api-smoke-'));
const url='file:'+join(dir,'fixture.db');
const local=createClient({url});
let db,server;
try{
 await initializeFresh(local,plan);
 const {createDb}=require('./dist/src/db.js');
 const {commissioningServer}=require('./dist/src/commissioning.js');
 db=createDb(plan.instance==='fbmn-control'?url:{port:8080,url});
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false};
 const running=commissioningServer(db,proof);
 server=running.server;
 await running.check();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+server.address().port;
 const get=async path=>fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
 assert.deepEqual(await (await get('/api/v1/commissioning')).json(),proof);
 assert.equal((await get('/readyz')).status,200);
 for(const path of ['/admin/v1/create','/admin/v1/sign-in','/v1/connector/enroll','/internal/v1/resolve','/api/v1/auth/sign-up']){
  const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(r.status,503);
  assert.equal(r.headers.get('set-cookie'),null);
 }
 assert.equal(await inspectFresh(local,plan),'INITIALIZED');
 console.log('FBMN actual Bun/Prisma HTTP artifact: local readiness and locked routes PASS');
 if(plan.instance==='fbmn-control'){
  await new Promise(resolve=>server.close(resolve));server=undefined;
  const {AdminAuth}=require('./dist/src/admin-auth.js');
  const user={id:'01234567-89ab-4def-8123-456789abcdef',email:'fixture@example.com',emailVerified:true};
  const admin=new AdminAuth('https://ep-fixture.neonauth.us-east-1.aws.neon.tech/neondb/auth','https://control.example.com',[{subject:user.id,email:user.email}],async path=>{
    if(path.endsWith('/sign-in/email'))return Response.json({},{headers:{'set-cookie':'__Secure-neon-auth.session_token=fixture-session; Secure; HttpOnly'}});
    if(path.includes('/get-session'))return Response.json({user,session:{userId:user.id,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}});
    return Response.json({success:true});
  });
  const authProof={...proof,authEnabled:true};
  const running=commissioningServer(db,authProof,admin);server=running.server;await running.check();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const endpoint='http://127.0.0.1:'+server.address().port;
  const post=(path,body,token)=>fetch(endpoint+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  assert.deepEqual(await (await fetch(endpoint+'/api/v1/commissioning')).json(),authProof);
  for(const [path,body,status] of [
    ['/admin/v1/sign-in',{},400],['/admin/v1/request-verification',{},400],
    ['/admin/v1/list',{query:'',offset:0},401],['/admin/v1/create',{},503],
    ['/v1/connector/enroll',{},503],['/internal/v1/resolve',{},503],['/api/v1/auth/sign-up',{},503]
  ]){
    const r=await post(path,body);assert.equal(r.status,status);assert.equal(r.headers.get('set-cookie'),null);await r.arrayBuffer();
  }
  const setup=await post('/admin/v1/request-verification',{email:user.email});assert.deepEqual(await setup.json(),{ok:true});
  const login=await post('/admin/v1/sign-in',{email:user.email,password:'fixture-password'});assert.equal(login.status,200);
  const session=await login.json();assert.equal(session.sessionToken,'fixture-session');
  assert.deepEqual(await (await post('/admin/v1/list',{query:'',offset:0},session.sessionToken)).json(),{instances:[],total:0});
  for(const path of ['/admin/v1/create','/admin/v1/pair','/admin/v1/route','/admin/v1/command']){
   const denied=await post(path,{},session.sessionToken);assert.equal(denied.status,503);await denied.arrayBuffer();
  }
  assert.equal(await inspectFresh(local,plan),'INITIALIZED');
  console.log('FBMN actual Bun/Prisma auth commissioning: setup, verified login, read-only registry, locked writes PASS');
 }
}finally{
 if(server?.listening)await new Promise(resolve=>server.close(resolve));
 await db?.$disconnect();local.close();rmSync(dir,{recursive:true,force:true});
}
