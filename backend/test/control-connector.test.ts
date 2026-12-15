import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes,randomUUID} from "node:crypto";
import {once} from "node:events";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {customerInviteRoutes} from "../src/customer-invite-routes";
import {NeonAuth} from "../src/neon-auth";
import {spawnSync} from "node:child_process";
import {createDb} from "../src/db";
import {readConnectorConfig,prepareConnector,runConnectorOnce,connectorSyncState,invitationWriter,inventoryDigest,getCustomerInvitation,customerLinkOrigin,type ConnectorConfig} from "../src/control-connector";
import {applyControlCommand,claimControlOwner} from "../src/control-commands";
import {persistInvitationSnapshot} from "../src/customer-invitation-store";

test("Invitation writer does not hold command polling or queue writes",async()=>{
  const errors:unknown[]=[];const writer=invitationWriter(error=>errors.push(error));
  let release!:()=>void;
  const stalled=new Promise<void>(resolve=>{release=resolve;});
  assert.equal(writer.submit(()=>stalled),true);
  assert.equal(writer.submit(async()=>{throw Error("not queued");}),false);
  // A command flight may complete while the independent projection stalls.
  let commandApplied=false;await Promise.resolve().then(()=>{commandApplied=true;});
  assert.equal(commandApplied,true);release();await writer.drain();
  assert.equal(writer.submit(async()=>{throw Error("projection failed");}),true);
  await writer.drain();assert.equal(errors.length,1);
  writer.stop();assert.equal(writer.submit(async()=>{}),false);
});
test("Invitation origin agrees with shared Customer build pin",()=>{
  const platform=JSON.parse(readFileSync(join(__dirname,"../../../config/platform.json"),"utf8"));
  assert.equal(customerLinkOrigin,platform.customer.resolverOrigin);
});
const token=()=>randomBytes(32).toString("base64url");
function fixture(id:string):ConnectorConfig{
  const env={NODE_ENV:"test",FBMN_INSTANCE_ID:id,FBMN_BUILD_SHA:"a".repeat(40),FBMN_CONTROL_ORIGIN:"https://control.example.com",
    FBMN_CONTROL_WRAP_KEY:token(),FBMN_CONTROL_ENROLLMENT_SECRET:token(),
    FBMN_CONTROL_INVENTORY_JSON:JSON.stringify({repoId:id==="npp-a"?1:2,repoOwnerId:1,releaseIssue:2,repoFullName:"test/"+id,displayName:id,
      apiOrigin:"https://"+id+".example.com",pagesOrigin:"https://"+id+".pages.dev",tursoUrl:"libsql://"+id+".turso.io",
      neonAuthUrl:"https://ep-"+id+".neonauth.us-east-1.aws.neon.tech/neondb/auth",adminApplicationId:"vn.fbmn."+id.replace("-","")})};
  return readConnectorConfig(env)!;
}
function migrate(file:string){
  const url="file:"+file;
  const result=spawnSync(process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"],
    {env:{...process.env,NODE_ENV:"test",DATABASE_URL:url,TURSO_DATABASE_URL:url},encoding:"utf8"});
  assert.equal(result.status,0,result.stderr||"local migration failed");
  return createDb({port:8080,url});
}
function cmd(instanceId:string,revision:number,type:string,payload:Record<string,unknown>,expired=false){
  const now=Date.now();
  return {commandId:instanceId+"-"+revision,instanceId,revision,type,payload,
    issuedAt:new Date(now-(expired?120000:1000)).toISOString(),expiresAt:new Date(now+(expired?-1000:600000)).toISOString()};
}

test("Connector rejects unknown metadata, secret-bearing URLs and absent production trust",()=>{
  assert.throws(()=>readConnectorConfig({NODE_ENV:"production"}));
  const c=fixture("npp-a");
  const base={NODE_ENV:"test",FBMN_INSTANCE_ID:c.instanceId,FBMN_BUILD_SHA:c.buildSha,FBMN_CONTROL_ORIGIN:c.origin,
    FBMN_CONTROL_WRAP_KEY:c.wrapKey.toString("base64url"),FBMN_CONTROL_ENROLLMENT_SECRET:c.enrollmentSecret};
  assert.throws(()=>readConnectorConfig({...base,FBMN_CONTROL_INVENTORY_JSON:JSON.stringify({...c.inventory,dbToken:token()})}));
  assert.throws(()=>readConnectorConfig({...base,FBMN_CONTROL_INVENTORY_JSON:JSON.stringify({...c.inventory,apiOrigin:"https://a.example.com?token=x"})}));
  assert.throws(()=>readConnectorConfig({...base,FBMN_CONTROL_ORIGIN:"http://control.example.com",FBMN_CONTROL_INVENTORY_JSON:JSON.stringify(c.inventory)}));
  const neonUrl="https://ep-npp-a.neonauth.us-east-1.aws.neon.build/neondb/auth/";
  const configWith=(neonAuthUrl:string)=>readConnectorConfig({...base,FBMN_CONTROL_INVENTORY_JSON:JSON.stringify({...c.inventory,neonAuthUrl})});
  assert.equal(configWith(neonUrl)?.inventory.neonAuthUrl,neonUrl);
  for(const url of [neonUrl+"?token=x",neonUrl+"#token",neonUrl.replace("https://","https://user:password@"),
    neonUrl.replace(".build/",".build.evil.example/"),neonUrl.replace(".build/",".build:8443/"),"https://npp-a.neon.tech/neondb/auth"])
    assert.throws(()=>configWith(url));
});
test("two independent NPPs: enrollment/rotation lost response, command ordering, ACK retry, verified owner and outage",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"fbmn-control-"));
  const a=migrate(join(dir,"a.db")),b=migrate(join(dir,"b.db"));
  const ca=fixture("npp-a"),cb=fixture("npp-b");
  type Credential={id:string;generation:number;secret:string};
  const credentials=new Map<string,Credential>();
  const pairing=new Map([[ca.instanceId,ca.enrollmentSecret],[cb.instanceId,cb.enrollmentSecret]]);
  const queued=new Map<string,ReturnType<typeof cmd>>();
  const receipts=new Map<string,string>();
  let dropEnroll=true,dropRotate=true,dropAck=false,outage=false;
  let oldControl=false,forceFull=false,invitationVersion=1,malformedProjection=false,omitProjection=false,failFullV2=false,failV2Body=false;
  const syncCalls:boolean[]=[];
  const endpoints:string[]=[];
  let invitation:unknown={code:"ABC-123",revision:1,link:customerLinkOrigin+"/npp/ABC-123"};
  const transport:typeof fetch=async(input,init)=>{
    if(outage)throw Error("offline");
    assert.equal(init?.redirect,"error");assert.equal(init?.method,"POST");
    const path=new URL(String(input));assert.equal(path.origin,ca.origin);
    const body=JSON.parse(String(init?.body));
    const {protocolVersion,instanceId,requestId,credentialId,generation}=body;
    const secret=new Headers(init?.headers).get("Authorization")?.slice(7);
    const current=credentials.get(instanceId);
    const json=(extra:Record<string,unknown>={})=>new Response(JSON.stringify({protocolVersion,instanceId,requestId,credentialId,generation,ok:true,...extra}),{headers:{"content-type":"application/json"}});
    const endpoint=path.pathname.split("/").pop();
    if(endpoint)endpoints.push(endpoint);
    if(endpoint==="enroll"){
      if(current||pairing.get(instanceId)!==secret||!pairing.has(instanceId))return new Response(null,{status:401});
      credentials.set(instanceId,{id:credentialId,generation,secret:body.credential});pairing.delete(instanceId);
      if(dropEnroll){dropEnroll=false;throw Error("response lost");}
      return json();
    }
    if(!current||current.id!==credentialId||current.secret!==secret||current.generation!==generation)return new Response(null,{status:401});
    if(endpoint==="rotate"){
      credentials.set(instanceId,{id:body.nextCredentialId,generation:body.nextGeneration,secret:body.nextCredential});
      if(dropRotate){dropRotate=false;throw Error("response lost");}
      return json({nextCredentialId:body.nextCredentialId});
    }
    if(endpoint==="sync"||endpoint==="sync-v2"){
      if(oldControl)return new Response(null,{status:400});
      assert.equal(body.inventory===null||body.inventory.repoId===(instanceId===ca.instanceId?1:2),true);
      const full=body.inventory!==null;syncCalls.push(full);
      assert.equal(body.inventoryDigest,inventoryDigest(instanceId===ca.instanceId?ca.inventory:cb.inventory));
      const v2=endpoint==="sync-v2";
      if(v2&&full&&failFullV2)return new Response(null,{status:503});
      if(v2&&failV2Body)return new Response(new ReadableStream<Uint8Array>({start(controller){controller.error(new TypeError("terminated"));}}),{headers:{"content-type":"application/json"}});
      if(!full&&forceFull){forceFull=false;return json({needsHeartbeat:true,command:null,...(v2?{invitationSnapshot:null}:{})});}
      const command=queued.get(instanceId)??null;
      return json({needsHeartbeat:false,command,...(v2&&!omitProjection?{invitationSnapshot:malformedProjection?{version:"invalid"}:{version:invitationVersion,ownerId:body.owner?.id??null,
        invite:body.owner?.active&&!body.paused&&!body.pendingOwner&&!command?invitation:null}}:{})});
    }
    if(endpoint==="heartbeat"){
      assert.equal(body.inventory.repoId,instanceId===ca.instanceId?1:2);
      assert.equal(body.inventory.dbToken,undefined);assert.equal(body.credential,undefined);
      return json();
    }
    if(endpoint==="confirm")return json();
    if(endpoint==="customer-invite")return json({invite:invitation});
    if(endpoint==="poll")return json({command:queued.get(instanceId)??null});
    if(endpoint==="ack"){
      const key=instanceId+":"+body.commandId,val=JSON.stringify([body.revision,body.status,body.errorCode]);
      assert.ok(!receipts.has(key)||receipts.get(key)===val);
      receipts.set(key,val);queued.delete(instanceId);
      if(dropAck){dropAck=false;throw Error("response lost");}
      return json();
    }
    throw Error("unexpected endpoint");
  };
  try{
    await prepareConnector(a,ca);await prepareConnector(b,cb);
    await assert.rejects(prepareConnector(a,cb));
    await assert.rejects(prepareConnector(a,{...ca,wrapKey:randomBytes(32)}));
    await assert.rejects(runConnectorOnce(a,ca,transport));
    assert.equal((await a.controlConnectorState.findUniqueOrThrow({where:{id:"local"}})).enrolled,false);
    await runConnectorOnce(a,{...ca,enrollmentSecret:undefined},transport);
    await runConnectorOnce(b,cb,transport);
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where:{id:"local"}})).paused,true);
    const raw=await a.controlConnectorState.findUniqueOrThrow({where:{id:"local"}});
    assert.ok(!raw.credentialBox.includes(credentials.get(ca.instanceId)!.secret));
    const send=async(c:ReturnType<typeof cmd>)=>{queued.set(c.instanceId,c);await runConnectorOnce(a,ca,transport);};
    const invite=cmd(ca.instanceId,1,"OWNER_INVITE",{expectedOwnerId:null,email:"owner@example.com",subject:"neon-owner-a",claimUntil:new Date(Date.now()+3600000).toISOString()});
    await assert.rejects(applyControlCommand(b,cb.instanceId,invite));
    await assert.rejects(applyControlCommand(a,ca.instanceId,{...invite,revision:2}));
    await send(invite);
    assert.equal(await a.adminGrant.count(),0);
    assert.equal(await claimControlOwner(a,{subject:"wrong-subject",email:"owner@example.com",name:"Owner",sessionCreatedAt:new Date()}),false);
    assert.equal(await claimControlOwner(b,{subject:"neon-owner-a",email:"owner@example.com",name:"Owner",sessionCreatedAt:new Date()}),false);
    assert.equal(await claimControlOwner(a,{subject:"neon-owner-a",email:"owner@example.com",name:"Owner",sessionCreatedAt:new Date()}),true);
    const owner=(await a.adminGrant.findUniqueOrThrow({where:{ownerSlot:"OWNER"}})).userId;
    const resume=cmd(ca.instanceId,2,"RESUME",{expectedAccessRevision:1});
    dropAck=true;queued.set(ca.instanceId,resume);
    await assert.rejects(runConnectorOnce(a,ca,transport));
    assert.equal((await a.nppAccessState.findUniqueOrThrow({where:{id:"local"}})).paused,false);
    assert.equal((await a.controlCommandReceipt.findUniqueOrThrow({where:{commandId:resume.commandId}})).acked,false);
    await runConnectorOnce(a,ca,transport);
    assert.deepEqual(await getCustomerInvitation(a,ca,owner,transport),invitation);
    const reordered=Object.fromEntries(Object.entries(ca.inventory).reverse());
    assert.equal(inventoryDigest({...reordered,neonAuthUrl:String(ca.inventory.neonAuthUrl).replace(/\/$/,"")+"/"}),inventoryDigest(ca.inventory));
    assert.notEqual(inventoryDigest({...ca.inventory,apiOrigin:"https://different-target.example.com"}),inventoryDigest(ca.inventory));
    const sync=connectorSyncState();
    await runConnectorOnce(a,ca,transport,undefined,sync);
    await runConnectorOnce(a,ca,transport,undefined,sync);
    assert.deepEqual(syncCalls,[true,false]);
    sync.lastFullAt-=300001;
    await runConnectorOnce(a,ca,transport,undefined,sync);
    forceFull=true;
    await runConnectorOnce(a,ca,transport,undefined,sync);
    assert.deepEqual(syncCalls,[true,false,true,false,true]);
    oldControl=true;const legacy=connectorSyncState();const beforeLegacy=endpoints.length;
    await runConnectorOnce(a,ca,transport,undefined,legacy);
    await runConnectorOnce(a,ca,transport,undefined,legacy);
    assert.deepEqual(endpoints.slice(beforeLegacy),["sync-v2","sync","heartbeat","poll","heartbeat","poll"]);
    oldControl=false;
    const fallback=connectorSyncState();
    await runConnectorOnce(a,ca,transport,undefined,fallback);
    const beforeFullFallback=endpoints.length;
    forceFull=true;failFullV2=true;
    await runConnectorOnce(a,ca,transport,undefined,fallback);
    assert.deepEqual(endpoints.slice(beforeFullFallback),["sync-v2","sync-v2","sync"]);
    assert.ok(fallback.v2LegacyUntil>Date.now());failFullV2=false;
    const bodyFallback=connectorSyncState();
    const beforeBodyFallback=endpoints.length;
    failV2Body=true;
    await runConnectorOnce(a,ca,transport,undefined,bodyFallback);
    assert.deepEqual(endpoints.slice(beforeBodyFallback),["sync-v2","sync"]);
    assert.ok(bodyFallback.v2LegacyUntil>Date.now());failV2Body=false;
    // The public invitation is shared by active local Owner and STAFF,
    // not by Customer, a locked employee, or a browser/foreign account.
    {
      const staff=await a.user.create({data:{authSubject:"invite-staff-a",email:"invite-staff@example.com",role:"ADMIN"}});
      const customer=await a.user.create({data:{authSubject:"invite-customer-a",email:"invite-customer@example.com",role:"CUSTOMER"}});
      await a.adminGrant.create({data:{userId:staff.id,role:"STAFF",sessionValidAfter:new Date(0)}});
      const ownerUser=await a.user.findUniqueOrThrow({where:{id:owner}});
      const sessions=new Map([["owner.signed",ownerUser],["staff.signed",staff],["customer.signed",customer]]);
      await new Promise(resolve=>setTimeout(resolve,5));
      const createdAt=new Date();
      const neon=new NeonAuth({baseUrl:String(ca.inventory.neonAuthUrl),origin:String(ca.inventory.pagesOrigin)},async(_input,init)=>{
        const session=new Headers(init?.headers).get("cookie")?.split("=")[1]??"";
        const user=sessions.get(session);
        if(!user)return Response.json(null);
        return Response.json({user:{id:user.authSubject,email:user.email,name:"Fixture",emailVerified:true},
          session:{userId:user.authSubject,createdAt:createdAt.toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}});
      });
      let calls=0;
      const invitationTransport:typeof fetch=async()=>{calls++;throw Error("Control offline");};
      const server=createApi(async()=>{},customerInviteRoutes(a,neon,ca,invitationTransport));
      server.listen(0,"127.0.0.1");await once(server,"listening");
      const addr=server.address();assert.ok(addr&&typeof addr!=="string");
      const request=async(token:string,client="android",suffix="")=>{
        const response=await fetch("http://127.0.0.1:"+addr.port+"/api/v1/admin/customer-invite"+suffix,
          {headers:{"X-Tando-Client":client,Authorization:"Bearer "+token}});
        return {status:response.status,data:await response.json()};
      };
      try{
        const expected={status:200,data:{invite:invitation,nppName:ca.inventory.displayName}};
        assert.deepEqual(await request("owner.signed"),expected);
        assert.deepEqual(await request("staff.signed"),expected);
        assert.deepEqual(await request("staff.signed"),expected);
        assert.equal((await request("customer.signed")).status,403);
        assert.equal((await request("staff.signed","web")).status,403);
        assert.equal((await request("staff.signed","android","?ownerId=other")).status,400);
        assert.equal(calls,0);
        outage=true;
        await assert.rejects(runConnectorOnce(a,ca,transport,undefined,sync));
        assert.ok(sync.v2LegacyUntil<=Date.now());
        assert.deepEqual(await request("staff.signed"),expected);
        const reopened=createDb({port:8080,url:"file:"+join(dir,"a.db")});
        try{assert.equal((await reopened.controlCustomerInvitation.findUniqueOrThrow({where:{id:"local"}})).code,"ABC-123");}
        finally{await reopened.$disconnect();}
        assert.equal(await b.controlCustomerInvitation.count(),0);
        outage=false;
        // Revocation wins over delayed snapshots even after a restart.
        const original=invitation;
        invitation=null;invitationVersion=2;
        await runConnectorOnce(a,ca,transport,undefined,sync);
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:null,nppName:ca.inventory.displayName}});
        invitation=original;invitationVersion=1;
        await runConnectorOnce(a,ca,transport,undefined,sync);
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:null,nppName:ca.inventory.displayName}});
        invitation={code:"DEF-456",revision:2,link:customerLinkOrigin+"/npp/DEF-456"};invitationVersion=3;
        await runConnectorOnce(a,ca,transport,undefined,sync);
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:invitation,nppName:ca.inventory.displayName}});
        // Cursor-only changes do not invalidate an authenticated denial.
        const state=await a.controlConnectorState.findUniqueOrThrow({where:{id:"local"}});
        const grant=await a.adminGrant.findUniqueOrThrow({where:{userId:owner}});
        const access=await a.nppAccessState.findUniqueOrThrow({where:{id:"local"}});
        const priorBinding={cursor:state.cursor-1,paused:access.paused,accessRevision:access.revision,
          owner:{id:owner,active:true},ownerLockRevision:grant.lockRevision,pendingOwner:null};
        await persistInvitationSnapshot(a,ca.instanceId,priorBinding,{version:4,ownerId:owner,invite:null});
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:null,nppName:ca.inventory.displayName}});
        // Restore a newer grant only from the current binding for subsequent checks.
        invitationVersion=5;
        await runConnectorOnce(a,ca,transport,undefined,sync);
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:invitation,nppName:ca.inventory.displayName}});
        await a.adminGrant.update({where:{userId:owner},data:{lockRevision:randomUUID()}});
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:null,nppName:ca.inventory.displayName}});
        await a.user.update({where:{id:owner},data:{active:false}});
        assert.deepEqual(await request("staff.signed"),{status:200,data:{invite:null,nppName:ca.inventory.displayName}});
        assert.equal(calls,0);
        await a.user.update({where:{id:owner},data:{active:true}});
        await a.nppAccessState.update({where:{id:"local"},data:{paused:true}});
        assert.equal((await request("staff.signed")).status,503);
        await a.nppAccessState.update({where:{id:"local"},data:{paused:false}});
        await a.user.update({where:{id:staff.id},data:{active:false}});
        assert.equal((await request("staff.signed")).status,403);
        assert.equal((await request("staff.signed")).status,403);
        assert.equal(calls,0);
      }finally{
        server.close();await once(server,"close");
        await a.adminGrant.delete({where:{userId:staff.id}});
        await a.user.deleteMany({where:{id:{in:[staff.id,customer.id]}}});
      }
    }
    invitation={code:"ABC-123",revision:1,link:"https://links.example.com/npp/ABC-123"};
    await assert.rejects(getCustomerInvitation(a,ca,owner,transport));
    invitation={code:"ABC-123",revision:1,link:customerLinkOrigin+"/npp/OTHER"};
    await assert.rejects(getCustomerInvitation(a,ca,owner,transport));
    invitation=null;assert.equal(await getCustomerInvitation(a,ca,owner,transport),null);
    outage=true;await assert.rejects(getCustomerInvitation(a,ca,owner,transport));outage=false;
    assert.equal((await applyControlCommand(a,ca.instanceId,resume)).status,"APPLIED");
    await assert.rejects(applyControlCommand(a,ca.instanceId,{...resume,type:"PAUSE"}));
    assert.equal((await b.nppAccessState.findUniqueOrThrow({where:{id:"local"}})).paused,true);
    // A live replacement reserves the exact incoming Owner email even against
    // the current Owner's customer activation / staff invitation writes.
    const incomingEmail="next-owner@example.com";
    queued.set(ca.instanceId,cmd(ca.instanceId,3,"OWNER_REPLACE",{expectedOwnerId:owner,email:incomingEmail,
      subject:"neon-owner-next",claimUntil:new Date(Date.now()+3600000).toISOString()}));
    const beforeCommand=endpoints.length;
    // A missing projection must not invalidate the authenticated command.
    omitProjection=true;
    await runConnectorOnce(a,ca,transport,undefined,sync);
    omitProjection=false;
    assert.deepEqual(endpoints.slice(beforeCommand),["sync-v2","ack","heartbeat"]);
    // Invalid projections never overwrite the cache, even on a command-free sync.
    malformedProjection=true;
    await assert.rejects(runConnectorOnce(a,ca,transport,undefined,sync),{phase:"invitation"});
    malformedProjection=false;
    assert.equal((await a.controlCommandReceipt.findUniqueOrThrow({where:{revision:3}})).acked,true);
    assert.equal(await a.controlOwnerInvite.count(),1);
    const customer=await a.customer.create({data:{name:"Manual customer"}});
    // Preserve the actual issuance time for each session and use a controllable
    // clock so the strict post-transfer session fence is deterministic.
    t.mock.timers.enable({apis:["Date"],now:Date.now()+100});
    const sessions=new Map<string,{next:boolean;createdAt:Date}>();
    const issue=(next:boolean,age=0)=>{
      const token=randomUUID()+".signed";
      sessions.set(token,{next,createdAt:new Date(Date.now()-age)});
      return token;
    };
    const oldSession=issue(false),customerSession=issue(true);
    let nextSignInAge=300001,issuedSession="";
    const neon=new NeonAuth({baseUrl:String(ca.inventory.neonAuthUrl),origin:"https://npp-a.pages.dev"},async(input,init)=>{
      if(new URL(String(input)).pathname.endsWith("/sign-in/email")){
        const email=JSON.parse(String(init?.body)).email;
        if(email!==incomingEmail)return Response.json({code:"INVALID_PASSWORD"},{status:401});
        issuedSession=issue(true,nextSignInAge);
        return Response.json({}, {headers:{"Set-Cookie":"__Secure-neon-auth.session_token="+issuedSession+"; Secure; HttpOnly"}});
      }
      if(new URL(String(input)).pathname.endsWith("/sign-out"))return Response.json({ok:true});
      const token=new Headers(init?.headers).get("cookie")?.split("=")[1]??"";
      const session=sessions.get(token);
      if(!session)return Response.json(null);
      const subject=session.next?"neon-owner-next":"neon-owner-a";
      return Response.json({user:{id:subject,email:session.next?incomingEmail:"owner@example.com",name:"Fixture",emailVerified:true},
        session:{userId:subject,createdAt:session.createdAt.toISOString(),expiresAt:new Date(session.createdAt.getTime()+86400000).toISOString()}});
    });
    const server=createApi(async()=>{},createAuthRoutes(a,neon));
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const addr=server.address();assert.ok(addr&&typeof addr!=="string");
    const call=async(path:string,session:string,body?:object)=>{
      const response=await fetch("http://127.0.0.1:"+addr.port+"/api/v1/"+path,{method:body?"POST":"GET",
        headers:{"X-Tando-Client":"android",Authorization:"Bearer "+session,...(body?{"Content-Type":"application/json"}:{})},
        ...(body?{body:JSON.stringify(body)}:{})});
      return {status:response.status,data:await response.json()};
    };
    let replacementId:string;
    try{
      const activation=await call("admin/customers/"+customer.id+"/activation",oldSession,{operationId:randomUUID(),email:incomingEmail});
      assert.equal(activation.status,409);assert.equal(activation.data.error,"email_in_use");
      assert.equal(await a.customerActivation.count({where:{email:incomingEmail}}),0);
      assert.equal((await call("admin/staff/invite",oldSession,{email:incomingEmail})).status,409);
      assert.equal((await call("me",customerSession)).status,403);
      const login={email:incomingEmail,password:"fixture-password"};
      const stale=await call("auth/admin-login",customerSession,login);
      assert.equal(stale.status,403);assert.equal(stale.data.error,"account_unavailable");
      assert.equal(await a.controlOwnerInvite.count(),1);
      assert.equal((await a.adminGrant.findUniqueOrThrow({where:{ownerSlot:"OWNER"}})).userId,owner);
      nextSignInAge=0;
      const first=await call("auth/admin-login",customerSession,login);
      const claimingSession=issuedSession;
      assert.equal(first.status,409);assert.equal(first.data.error,"owner_relogin_required");
      assert.equal(await a.controlOwnerInvite.count(),0);
      assert.equal(await a.adminGrant.count(),1);
      replacementId=(await a.adminGrant.findUniqueOrThrow({where:{ownerSlot:"OWNER"}})).userId;
      assert.notEqual(replacementId,owner);
      assert.equal((await a.user.findUniqueOrThrow({where:{id:owner}})).active,false);
      // Even a provider response for the claiming session cannot cross the
      // new Owner grant's sessionValidAfter fence.
      assert.equal((await call("admin/session",claimingSession)).status,403);
      assert.equal((await call("admin/session",oldSession)).status,403);
      t.mock.timers.tick(1);
      assert.equal((await call("auth/admin-login",customerSession,login)).status,200);
      assert.notEqual(issuedSession,claimingSession);
    }finally{t.mock.timers.reset();server.close();await once(server,"close");}
    await send(cmd(ca.instanceId,4,"OWNER_LOCK",{expectedOwnerId:replacementId}));
    assert.equal((await a.user.findUniqueOrThrow({where:{id:owner}})).active,false);
    await send(cmd(ca.instanceId,5,"PAUSE",{expectedAccessRevision:2}));
    await send(cmd(ca.instanceId,6,"RESUME",{expectedAccessRevision:3},true));
    assert.equal((await a.controlCommandReceipt.findUniqueOrThrow({where:{revision:6}})).errorCode,"expired");
    const restarted=createDb({port:8080,url:"file:"+join(dir,"a.db")});
    try{
      await prepareConnector(restarted,{...ca,enrollmentSecret:undefined});
      outage=true;
      await assert.rejects(runConnectorOnce(restarted,ca,transport));
      assert.equal((await restarted.nppAccessState.findUniqueOrThrow({where:{id:"local"}})).paused,true);
      assert.equal((await restarted.user.findUniqueOrThrow({where:{id:replacementId}})).active,false);
      outage=false;
      await restarted.controlConnectorState.update({where:{id:"local"},data:{rotatedAt:new Date(0)}});
      const previous=credentials.get(ca.instanceId)!;
      await assert.rejects(runConnectorOnce(restarted,ca,transport));
      assert.notEqual(credentials.get(ca.instanceId)!.id,previous.id);
      await runConnectorOnce(restarted,ca,transport);
      const rotated=await restarted.controlConnectorState.findUniqueOrThrow({where:{id:"local"}});
      assert.equal(rotated.generation,2);assert.equal(rotated.nextCredentialId,null);
      assert.equal(credentials.get(cb.instanceId)!.generation,1);
      assert.equal(await restarted.controlCommandReceipt.count(),6);
      assert.equal(await b.controlCommandReceipt.count(),0);
    }finally{await restarted.$disconnect();}
  }finally{await a.$disconnect();await b.$disconnect();rmSync(dir,{recursive:true,force:true});}
});
