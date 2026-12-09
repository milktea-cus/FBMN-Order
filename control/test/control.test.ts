import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import type {Server} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createDb} from "../src/db";
import {Registry} from "../src/registry";
import {Connector} from "../src/connector";
import {AdminAuth} from "../src/admin-auth";
import {controlService,resolverService} from "../src/service";
import {Fault,newSecret} from "../src/validation";

const actor={subject:"platform-admin",email:"platform@example.com"};
function inventory(id:string){
  const a=id==="npp-a";
  return {repoId:a?1001:1002,repoOwnerId:100,releaseIssue:2,repoFullName:"test/"+id,displayName:id,
    apiOrigin:"https://api-"+id+".example.com",pagesOrigin:"https://"+id+".pages.dev",
    imageOrigin:"https://image-"+id+".example.com",releaseOrigin:"https://release-"+id+".example.com",
    tursoUrl:"libsql://"+id+".turso.io",neonAuthUrl:"https://ep-"+id+".neonauth.us-east-1.aws.neon.build/neondb/auth",
    adminApplicationId:"vn.fbmn."+id.replace("-",""),prismaProjectId:"prisma-"+id,prismaServiceId:"service-"+id,
    databaseProjectId:"db-project-"+id,databaseId:"db-"+id,cloudflareAccountId:"a".repeat(32),pagesProject:id,
    imageWorker:"img-"+id,imageBucket:"img-"+id,releaseWorker:"apk-"+id,releaseBucket:"apk-"+id,
    neonProjectId:"neon-"+id,firebaseAdminProjectId:"firebase-"+id,firebaseAdminAppId:"1:"+(a?"100":"200")+":android:abcdef",
    adminSignerSha256:(a?"a":"b").repeat(64)};
}
const create=(id:string)=>({instanceId:id,inventory:inventory(id),verificationRef:"manifest-"+id,logoKey:"branding/fbmn-transparent-logo.webp",contact:null});
const expect=(status:number)=>(e:unknown)=>e instanceof Fault&&e.status===status;
async function listen(s:Server){s.listen(0,"127.0.0.1");await once(s,"listening");const a=s.address();assert.ok(a&&typeof a!=="string");return "http://127.0.0.1:"+a.port;}
async function close(s:Server){s.close();await once(s,"close");}
test("Two independent NPPs: target binding, durable one-time enroll, owner ACK/heartbeat, resolve/revoke, rotation",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"fbmn-registry-")),url="file:"+join(dir,"control.db");
  const migration=spawnSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"],{env:{...process.env,DATABASE_URL:url},encoding:"utf8"});
  assert.equal(migration.status,0,migration.stderr);
  const db=createDb(url);
  let now=Date.now(),registry=new Registry(db,"https://links.example.com",()=>new Date(now)),connector=new Connector(db,()=>new Date(now));
  const aa={id:"npp-a",credentialId:randomUUID(),generation:1,secret:newSecret()},bb={id:"npp-b",credentialId:randomUUID(),generation:1,secret:newSecret()};
  const envelope=(n:typeof aa,extra:object={})=>({protocolVersion:1,instanceId:n.id,requestId:randomUUID(),credentialId:n.credentialId,generation:n.generation,...extra});
  const call=(n:typeof aa,endpoint:string,extra:object={},secret=n.secret)=>connector.call(endpoint,envelope(n,extra),secret);
  const hb=(n:typeof aa,cursor:number,paused:boolean,accessRevision:number,owner:object|null=null,pendingOwner:object|null=null)=>
    call(n,"heartbeat",{schemaVersion:1,inventory:inventory(n.id),buildSha:"a".repeat(40),apiVersion:1,cursor,paused,accessRevision,owner,pendingOwner});
  async function ack(n:typeof aa,c:{commandId:string;revision:number},status="APPLIED",errorCode:string|null=null){
    return call(n,"ack",{commandId:c.commandId,revision:c.revision,status,errorCode});
  }
  const route=async(id:string,action:string)=>{
    const last=await db.routeCode.findFirstOrThrow({where:{instanceId:id},orderBy:{revision:"desc"}});
    return registry.route(id,{action,expectedRevision:last.revision,expectedCode:last.code,expectedState:last.state},actor);
  };
  const resolve=(code:string)=>registry.resolve({code,protocolVersion:1});
  let control:Server|undefined,resolver:Server|undefined;
  try{
    const a=await registry.create(create(aa.id),actor),b=await registry.create(create(bb.id),actor);
    assert.notEqual(a.route.code,b.route.code);
    await assert.rejects(registry.create({...create("npp-c"),inventory:{...inventory("npp-a"),displayName:"duplicate"}},actor),expect(409));
    await assert.rejects(registry.create({...create("npp-c"),inventory:{...inventory("npp-b"),dbToken:newSecret()}},actor),expect(400));
    await assert.rejects(resolve(a.route.code),expect(404));
    const expired=await registry.pairing(aa.id,actor);now+=600001;
    const enroll=(n:typeof aa,pair:string,m=inventory(n.id))=>call(n,"enroll",{credential:n.secret,schemaVersion:1,inventory:m},pair);
    await assert.rejects(enroll(aa,expired.enrollmentSecret),expect(401));
    const pa=await registry.pairing(aa.id,actor),pb=await registry.pairing(bb.id,actor);
    await assert.rejects(enroll(bb,pa.enrollmentSecret),expect(401));
    await assert.rejects(enroll(aa,pa.enrollmentSecret,inventory(bb.id)),expect(409));
    await enroll(aa,pa.enrollmentSecret);await enroll(bb,pb.enrollmentSecret);
    await assert.rejects(enroll(aa,pa.enrollmentSecret),expect(401));
    await call(aa,"confirm");await call(bb,"confirm");
    await assert.rejects(call(bb,"confirm",{},aa.secret),expect(401));
    const saved=await db.instance.findUniqueOrThrow({where:{id:aa.id}});
    assert.notEqual(saved.credentialHash,aa.secret);assert.equal(saved.pairHash,null);
    await hb(aa,0,true,1);
    // B was already provisioned before pairing, but still paused. An
    // unverified first heartbeat cannot populate Owner or bypass activation.
    const existing={id:"owner-b",email:"owner-b@example.com",active:true};
    await assert.rejects(hb(bb,0,true,1,existing),expect(409));
    const proof={ownerId:existing.id,email:existing.email,active:existing.active,verificationRef:"verified-existing-owner-b"};
    await registry.attestInitialOwner(bb.id,proof,actor);
    now+=600001;
    await assert.rejects(hb(bb,0,true,1,existing),expect(409));
    await registry.attestInitialOwner(bb.id,proof,actor);
    await assert.rejects(hb(bb,0,false,1,existing),expect(409));
    await assert.rejects(hb(bb,0,true,1,null),expect(409));
    await assert.rejects(hb(bb,0,true,1,{...existing,id:"wrong-owner"}),expect(409));
    await assert.rejects(hb(bb,0,true,1,{...existing,active:false}),expect(409));
    await hb(bb,0,true,1,existing);
    assert.deepEqual((await registry.detail(bb.id)).owner,existing);
    assert.equal((await registry.detail(bb.id)).initialOwnerAttestation,null);
    await assert.rejects(registry.attestInitialOwner(bb.id,proof,actor),expect(409));
    await assert.rejects(route(bb.id,"ACTIVATE"),expect(409));
    const lockB=await registry.enqueue(bb.id,{type:"OWNER_LOCK",payload:{expectedOwnerId:existing.id}},actor);
    await ack(bb,lockB);await hb(bb,1,true,1,{...existing,active:false});
    await hb(aa,0,true,1);
    const createOwner=await registry.enqueue(aa.id,{type:"OWNER_INVITE",payload:{expectedOwnerId:null,email:"owner-a@example.com",subject:"neon-a-owner",verificationRef:"neon-proof-a"}},actor);
    const poll=await call(aa,"poll",{cursor:0}) as {command:{commandId:string;revision:number;payload:{claimUntil:string}}};
    assert.equal(poll.command.commandId,createOwner.commandId);
    await assert.rejects(ack(bb,poll.command),expect(409));
    await ack(aa,poll.command);await ack(aa,poll.command);
    await assert.rejects(registry.enqueue(aa.id,{type:"RESUME",payload:{expectedAccessRevision:1}},actor),expect(409));
    await hb(aa,1,true,1,null,{commandId:poll.command.commandId,expiresAt:poll.command.payload.claimUntil});
    await assert.rejects(route(aa.id,"ACTIVATE"),expect(409));
    const own={id:"owner-a",email:"owner-a@example.com",active:true};
    await assert.rejects(hb(aa,1,true,1,{...own,email:"wrong@example.com"}),expect(409));
    await hb(aa,1,true,1,own);
    const resume=await registry.enqueue(aa.id,{type:"RESUME",payload:{expectedAccessRevision:1}},actor);
    await ack(aa,resume);await assert.rejects(route(aa.id,"ACTIVATE"),expect(409));
    await hb(aa,2,false,2,own);await route(aa.id,"ACTIVATE");
    const publicRoute=(await resolve(a.route.code)).route;
    assert.equal(publicRoute.instanceId,aa.id);assert.equal(publicRoute.authIssuer,inventory(aa.id).neonAuthUrl);
    assert.deepEqual(Object.keys(publicRoute).sort(),["status","instanceId","code","name","apiOrigin","authOrigin","authIssuer","imageOrigin","logoKey","revision","expiresAt","protocolVersion","apiVersion"].sort());
    await assert.rejects(resolve(b.route.code),expect(404));
    const duplicate=envelope(aa,{cursor:2});await connector.call("poll",duplicate,aa.secret);
    await assert.rejects(connector.call("poll",duplicate,aa.secret),expect(409));
    const lookup=newSecret();
    const auth=new AdminAuth("https://ep-control.neonauth.us-east-1.aws.neon.tech/neondb/auth","https://control.example.com",[actor],async(_url,init)=>{
      if(String(_url).endsWith("/sign-in/email")){
        const input=JSON.parse(String(init?.body));
        if(input.password!=="local-test-password")return Response.json({error:"invalid"},{status:401});
        return Response.json({ok:true},{headers:{"set-cookie":"__Secure-neon-auth.session_token=fresh.signed; Path=/; Secure; HttpOnly"}});
      }
      if(String(_url).endsWith("/sign-out"))return Response.json({ok:true});
      const cookie=new Headers(init?.headers).get("cookie");
      const isWrong=cookie?.endsWith("wrong.signed"),isStale=cookie?.endsWith("stale.signed");
      const subject=isWrong?"wrong-subject":actor.subject;
      return Response.json({user:{id:subject,email:actor.email,emailVerified:true},session:{userId:subject,
        expiresAt:new Date(Date.now()+600000).toISOString(),createdAt:new Date(Date.now()-(isStale?400000:100)).toISOString()}});
    });
    await assert.rejects(auth.verify("wrong.signed",false),expect(401));
    await assert.rejects(auth.verify("stale.signed",true),expect(403));
    control=controlService(registry,connector,auth,lookup);
    const internal=await listen(control);
    resolver=resolverService("https://control.example.com",lookup,(input,init)=>fetch(String(input).replace("https://control.example.com",internal),init));
    const publicOrigin=await listen(resolver);
    const post=(origin:string,path:string,data:object,token?:string)=>fetch(origin+path,{method:"POST",headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(data)});
    // Return a fresh route using the real resolver contract and never expose admin endpoints.
    const login=await post(internal,"/admin/v1/sign-in",{email:actor.email,password:"local-test-password"});
    assert.equal(login.status,200);assert.equal((await login.json()).sessionToken,"fresh.signed");
    assert.equal((await post(internal,"/admin/v1/sign-in",{email:"stranger@example.com",password:"local-test-password"})).status,401);
    assert.equal((await post(internal,"/admin/v1/sign-in",{email:actor.email,password:"wrong"})).status,401);
    assert.equal((await post(internal,"/admin/v1/sign-out",{},"fresh.signed")).status,200);
    assert.equal((await post(publicOrigin,"/admin/v1/sign-in",{email:actor.email,password:"local-test-password"})).status,404);
    const listing=await post(internal,"/admin/v1/list",{query:a.route.code,offset:0,filter:"ONLINE"},"fresh.signed");
    assert.equal(listing.status,200);
    const matches=await listing.json();assert.equal(matches.total,1);assert.equal(matches.instances[0].id,aa.id);
    assert.equal((await post(internal,"/admin/v1/list",{query:"",offset:0,filter:"WRONG"},"fresh.signed")).status,400);
    const paused=await post(internal,"/admin/v1/list",{query:"",offset:0,filter:"PAUSED"},"fresh.signed");
    assert.equal(paused.status,200);assert.equal((await paused.json()).total,1);
    const response=await post(publicOrigin,"/api/v1/resolve",{code:a.route.code,protocolVersion:1});assert.equal(response.status,200);
    assert.equal((await response.json()).route.instanceId,aa.id);
    assert.equal((await post(publicOrigin,"/admin/v1/list",{query:"",offset:0})).status,404);
    const adopt={instanceId:bb.id,ownerId:existing.id,email:existing.email,active:false,verificationRef:"late-attestation"};
    assert.equal((await post(internal,"/admin/v1/attest-initial-owner",adopt,"stale.signed")).status,403);
    assert.equal((await post(internal,"/admin/v1/attest-initial-owner",adopt,"fresh.signed")).status,409);
    assert.equal((await post(internal,"/internal/v1/resolve",{code:a.route.code,protocolVersion:1},aa.secret)).status,401);
    const detail=await registry.detail(aa.id);const json=JSON.stringify(detail);
    for(const secret of [aa.secret,pa.enrollmentSecret,saved.credentialHash])assert.ok(secret&&!json.includes(secret));
    const nextId=randomUUID(),nextSecret=newSecret();
    await call(aa,"rotate",{nextCredentialId:nextId,nextGeneration:2,nextCredential:nextSecret});
    await assert.rejects(call(aa,"confirm"),expect(401));
    aa.credentialId=nextId;aa.generation=2;aa.secret=nextSecret;await call(aa,"confirm");
    await call(bb,"confirm");
    now+=100000;
    assert.equal((await registry.detail(aa.id)).connection,"OFFLINE");
    const pause=await registry.enqueue(aa.id,{type:"PAUSE",payload:{expectedAccessRevision:2}},actor);
    await assert.rejects(resolve(a.route.code),expect(404));await ack(aa,pause);
    await hb(aa,3,true,3,own);
    const beforeRotate=await db.routeCode.findUniqueOrThrow({where:{code:a.route.code}});
    const rotated=await route(aa.id,"ROTATE");assert.ok("code" in rotated&&rotated.code&&rotated.code!==a.route.code);
    await assert.rejects(registry.route(aa.id,{action:"REVOKE",expectedRevision:beforeRotate.revision,expectedCode:beforeRotate.code,expectedState:beforeRotate.state},actor),expect(409));
    await assert.rejects(resolve(a.route.code),expect(404));
    assert.equal((await registry.detail(bb.id)).actualPaused,true);
  }finally{
    if(resolver)await close(resolver);if(control)await close(control);
    await db.$disconnect();rmSync(dir,{recursive:true,force:true});
  }
});
