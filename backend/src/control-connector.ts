import {createHash,createCipheriv,createDecipheriv,randomBytes,randomUUID} from "node:crypto";
import type {PrismaClient,ControlConnectorState} from "@prisma/client";
import {parseImageOrigin,readDatabaseUrl} from "./config";
import {applyControlCommand,exact,integer,object,identifier} from "./control-commands";
import {customerLinkOrigin,invitationStoreReady,persistInvitationSnapshot} from "./customer-invitation-store";
export {customerLinkOrigin} from "./customer-invitation-store";

const local="local";
const prefix="/v1/connector/";
// Public shared Customer link pin, not a per-NPP code or credential.
// Keep aligned with config/platform.json and the canonical Play release.
const rotationAge=30*86400000;
const invalid=()=>new Error("Invalid Control Connector configuration or response");
export type Metadata=Record<string,string|number>;
export type ConnectorConfig={instanceId:string;origin:string;inventory:Metadata;buildSha:string;wrapKey:Buffer;enrollmentSecret?:string};
function isSecret(v:unknown):v is string {
  return typeof v==="string"&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,"base64url").toString("base64url")===v;
}
const id=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const slug=/^[a-z][a-z0-9-]{1,62}$/;
function checkedOrigin(v:unknown):string {
  if(typeof v!=="string"||!parseImageOrigin(v))throw invalid();
  return v;
}
export function inventoryFor(v:unknown):Metadata {
  const raw=object(v);
  const out:Metadata={};
  const numbers=["repoId","repoOwnerId","releaseIssue","releaseActorId"];
  const origins=["apiOrigin","pagesOrigin","imageOrigin","releaseOrigin"];
  const ids=["prismaWorkspaceId","prismaProjectId","prismaServiceId","pagesProject","imageWorker","imageBucket","releaseWorker","releaseBucket",
    "neonProjectId","firebaseAdminProjectId","databaseProjectId","databaseId","backupReference"];
  const allowed=new Set([...numbers,...origins,...ids,"repoFullName","repoOwnerType","displayName","tursoUrl","neonAuthUrl",
    "cloudflareAccountId","adminApplicationId","adminSignerSha256","firebaseAdminAppId","adminVersion","backupStatus","backupAt"]);
  for(const [k,x] of Object.entries(raw)){
    if(!allowed.has(k))throw invalid();
    if(numbers.includes(k)){
      if(typeof x!=="number"||!Number.isSafeInteger(x)||x<1)throw invalid();
      out[k]=x;continue;
    }
    if(origins.includes(k)){out[k]=checkedOrigin(x);continue;}
    if(typeof x!=="string"||!x||x.length>256||/[\x00-\x1f\x7f]/.test(x))throw invalid();
    let ok=false;
    if(ids.includes(k))ok=id.test(x);
    else if(k==="repoFullName")ok=/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(x);
    else if(k==="repoOwnerType")ok=x==="User"||x==="Organization";
    else if(k==="displayName")ok=x.length<=100&&x===x.trim();
    else if(k==="tursoUrl")ok=/^libsql:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.turso\.io$/.test(x);
    // Match readNeonConfig's supported provider host/path forms, retaining
    // canonical HTTPS syntax (no userinfo, port, query or fragment).
    else if(k==="neonAuthUrl")ok=/^https:\/\/[a-z0-9-]+\.neonauth\.[a-z0-9.-]+\.neon\.(tech|build)\/[a-zA-Z0-9_-]+\/auth\/?$/.test(x);
    else if(k==="cloudflareAccountId")ok=/^[a-f0-9]{32}$/.test(x);
    else if(k==="adminApplicationId")ok=/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(x)&&!["vn.fbmn.order","vn.fbmn.control"].includes(x);
    else if(k==="adminSignerSha256")ok=/^[a-f0-9]{64}$/.test(x);
    else if(k==="firebaseAdminAppId")ok=/^1:\d+:android:[a-f0-9]+$/.test(x);
    else if(k==="adminVersion")ok=/^\d+(?:\.\d+){0,3}(?:\+\d+)?$/.test(x);
    else if(k==="backupStatus")ok=["verified","unverified","failed"].includes(x);
    else if(k==="backupAt")ok=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x));
    if(!ok||/tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(x))throw invalid();
    out[k]=x;
  }
  for(const k of ["repoId","repoOwnerId","releaseIssue","repoFullName","displayName","apiOrigin","pagesOrigin","tursoUrl","neonAuthUrl","adminApplicationId"])
    if(!Object.hasOwn(out,k))throw invalid();
  if(out.repoOwnerType!==undefined&&out.releaseActorId!==undefined&&
    ((out.repoOwnerType==="User")!==(out.repoOwnerId===out.releaseActorId)))throw invalid();
  return out;
}
export function readConnectorConfig(env:NodeJS.ProcessEnv):ConnectorConfig|undefined{
  const production=env.NODE_ENV==="production";
  if(!production&&!env.FBMN_CONTROL_ORIGIN)return undefined;
  const instanceId=env.FBMN_INSTANCE_ID,buildSha=env.FBMN_BUILD_SHA;
  const wrap=env.FBMN_CONTROL_WRAP_KEY,enrollmentSecret=env.FBMN_CONTROL_ENROLLMENT_SECRET;
  if(!instanceId||!slug.test(instanceId)||!buildSha||!/^[a-f0-9]{40}$/.test(buildSha)||!isSecret(wrap)||
     (enrollmentSecret!==undefined&&!isSecret(enrollmentSecret)))throw invalid();
  const origin=checkedOrigin(env.FBMN_CONTROL_ORIGIN);
  let inventory:Metadata;
  try{
    if(!env.FBMN_CONTROL_INVENTORY_JSON||env.FBMN_CONTROL_INVENTORY_JSON.length>16384)throw invalid();
    inventory=inventoryFor(JSON.parse(env.FBMN_CONTROL_INVENTORY_JSON));
  }catch{throw invalid();}
  // Inventory comes only from reviewed deployment configuration. Never accept it
  // from customers, Control commands, HTTP headers or environment enumeration.
  if(origin===inventory.apiOrigin||origin===inventory.pagesOrigin)throw invalid();
  if(production&&(inventory.tursoUrl!==readDatabaseUrl(env)||
      inventory.neonAuthUrl!==env.NEON_AUTH_BASE_URL||
      inventory.pagesOrigin!==env.FBMN_AUTH_ORIGIN||
      inventory.imageOrigin!==env.FBMN_IMAGE_ORIGIN||
      inventory.firebaseAdminProjectId!==env.FBMN_ADMIN_FIREBASE_PROJECT_ID||
      !inventory.adminSignerSha256||!inventory.prismaServiceId||!inventory.releaseOrigin||
      !inventory.firebaseAdminAppId))throw invalid();
  return {instanceId,origin,inventory,buildSha,wrapKey:Buffer.from(wrap,"base64url"),enrollmentSecret};
}

function aad(c:ConnectorConfig,credentialId:string):Buffer{
  // A copied database or different Control origin cannot decrypt the credential.
  return Buffer.from(JSON.stringify(["fbmn-control-v1",c.instanceId,c.origin,c.inventory.repoId,c.inventory.tursoUrl,credentialId]));
}
function generate(c:ConnectorConfig){
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url"),iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",c.wrapKey,iv);cipher.setAAD(aad(c,credentialId));
  const ciphertext=Buffer.concat([cipher.update(secret,"utf8"),cipher.final()]);
  const box=Buffer.concat([iv,cipher.getAuthTag(),ciphertext]);
  return {credentialId,credentialBox:box.toString("base64url")};
}
function unbox(c:ConnectorConfig,credentialId:string,box:string):string{
  try{
    const b=Buffer.from(box,"base64url");
    if(b.length!==71)throw invalid();
    const decipher=createDecipheriv("aes-256-gcm",c.wrapKey,b.subarray(0,12));
    decipher.setAAD(aad(c,credentialId));decipher.setAuthTag(b.subarray(12,28));
    const secret=Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString("utf8");
    if(!isSecret(secret))throw invalid();
    return secret;
  }catch{throw invalid();}
}

export async function prepareConnector(db:PrismaClient,c:ConnectorConfig){
  await db.$transaction(async tx=>{
    const access=await tx.nppAccessState.findUniqueOrThrow({where:{id:local}});
    const state=await tx.controlConnectorState.findUnique({where:{id:local}});
    if(!state){
      if(!access.paused||!c.enrollmentSecret)throw invalid();
      await tx.controlConnectorState.create({data:{id:local,instanceId:c.instanceId,...generate(c),rotatedAt:new Date()}});
      return;
    }
    if(state.instanceId!==c.instanceId||(!state.enrolled&&!access.paused))throw invalid();
    unbox(c,state.credentialId,state.credentialBox);
    if(state.nextCredentialId&&state.nextCredentialBox)unbox(c,state.nextCredentialId,state.nextCredentialBox);
  });
}
class Unauthorized extends Error{}
class ControlHttpFailure extends Error{
  constructor(readonly status:number){super("Control Connector HTTP failure");}
}
class ControlTransportFailure extends Error{}
export class ConnectorCycleFailure extends Error{
  constructor(readonly phase:string,readonly kind:string,readonly status?:number,readonly code?:string){
    super("Control Connector cycle failed");
  }
}
const dbCodes=new Set(["P1000","P1001","P1002","P1008","P1010","P1017","P2021","P2022","P2024","P2028","P2034",
  "SQLITE_AUTH","SQLITE_BUSY","SQLITE_LOCKED","SQLITE_ERROR","LIBSQL_AUTH","HRANA_PROTO_ERROR","FETCH_FAILED","ECONNRESET","ECONNREFUSED","ETIMEDOUT"]);
function cycleFailure(phase:string,error:unknown){
  if(error instanceof Unauthorized)return new ConnectorCycleFailure(phase,"unauthorized",401);
  if(error instanceof ControlHttpFailure)return new ConnectorCycleFailure(phase,"http",error.status);
  if(error instanceof ControlTransportFailure)return new ConnectorCycleFailure(phase,"transport");
  const code=error&&typeof error==="object"&&"code" in error&&typeof error.code==="string"&&dbCodes.has(error.code)?error.code:undefined;
  return new ConnectorCycleFailure(phase,code?"database":"operation",undefined,code);
}
type Auth={credentialId:string;generation:number;secret:string};
function auth(c:ConnectorConfig,s:ControlConnectorState):Auth{
  return {credentialId:s.credentialId,generation:s.generation,secret:unbox(c,s.credentialId,s.credentialBox)};
}
async function responseObject(response:Response):Promise<Record<string,unknown>>{
  if(response.status===401){await response.body?.cancel();throw new Unauthorized();}
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw new ControlHttpFailure(response.status);}
  if(!response.body||response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"){
    await response.body?.cancel();throw invalid();
  }
  const reader=response.body.getReader();const chunks:Buffer[]=[];let size=0;
  try{
    for(;;){
      let chunk:ReadableStreamReadResult<Uint8Array>;
      try{chunk=await reader.read();}catch{throw new ControlTransportFailure();}
      const {done,value}=chunk;if(done)break;
      size+=value.byteLength;
      if(size>65536){await reader.cancel();throw invalid();}
      chunks.push(Buffer.from(value));
    }
    return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  }finally{reader.releaseLock();}
}
type Endpoint="confirm"|"enroll"|"rotate"|"heartbeat"|"poll"|"sync"|"sync-v2"|"ack"|"customer-invite";
async function call(c:ConnectorConfig,endpoint:Endpoint,a:Auth,payload:Record<string,unknown>,transport:typeof fetch,signal?:AbortSignal){
  const requestId=randomUUID();
  const header={protocolVersion:1,instanceId:c.instanceId,requestId,credentialId:a.credentialId,generation:a.generation};
  const timeout=AbortSignal.timeout(8000);
  let response:Response;
  try{
    response=await transport(c.origin+prefix+endpoint,{
      method:"POST",headers:{Authorization:"Bearer "+a.secret,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify({...header,...payload}),redirect:"error",cache:"no-store",
      signal:signal?AbortSignal.any([signal,timeout]):timeout
    });
  }catch{throw new ControlTransportFailure();}
  const result=await responseObject(response);
  exact(result,[...Object.keys(header),"ok",...(endpoint==="poll"?["command"]:endpoint==="sync-v2"?["needsHeartbeat","command",...(Object.hasOwn(result,"invitationSnapshot")?["invitationSnapshot"]:[])]:endpoint==="sync"?["needsHeartbeat","command"]:endpoint==="rotate"?["nextCredentialId"]:endpoint==="customer-invite"?["invite"]:[])]);
  if(result.ok!==true||Object.entries(header).some(([k,v])=>result[k]!==v))throw invalid();
  if(endpoint==="rotate"&&result.nextCredentialId!==payload.nextCredentialId)throw invalid();
  if((endpoint==="sync"||endpoint==="sync-v2")&&(typeof result.needsHeartbeat!=="boolean"||result.needsHeartbeat&&result.command!==null))throw invalid();
  // The optional projection is not part of management-command authority.
  // Never consume it on a needsHeartbeat response; the full sync supplies its own.
  return result;
}
// Compatibility only, for the exact pre-invitation database schema.
export async function getCustomerInvitation(db:PrismaClient,c:ConnectorConfig,ownerId:string,transport:typeof fetch=fetch){
  const state=await db.controlConnectorState.findUnique({where:{id:local}});
  if(!state?.enrolled||state.instanceId!==c.instanceId)throw invalid();
  const result=await call(c,"customer-invite",auth(c,state),{ownerId:identifier(ownerId)},transport);
  if(result.invite===null)return null;
  const invite=object(result.invite);exact(invite,["code","revision","link"]);
  const {code,link}=invite;
  if(typeof code!=="string"||!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(code)||
     typeof link!=="string"||link.length>320)throw invalid();
  const url=new URL(link);
  if(url.origin!==customerLinkOrigin||link!==customerLinkOrigin+"/npp/"+code)throw invalid();
  return {code,link,revision:integer(invite.revision)};
}
async function enroll(db:PrismaClient,c:ConnectorConfig,s:ControlConnectorState,transport:typeof fetch,signal?:AbortSignal){
  const candidate=auth(c,s);
  // Recover a committed enrollment without consuming a second pairing code.
  try{await call(c,"confirm",candidate,{},transport,signal);}
  catch(e){
    if(!(e instanceof Unauthorized)||!c.enrollmentSecret)throw e;
    await call(c,"enroll",{...candidate,secret:c.enrollmentSecret},{
      credential:candidate.secret,schemaVersion:1,inventory:c.inventory
    },transport,signal);
  }
  await db.$transaction(async tx=>{
    const changed=await tx.controlConnectorState.updateMany({where:{id:local,instanceId:c.instanceId,credentialId:s.credentialId,enrolled:false},
      data:{enrolled:true,rotatedAt:new Date()}});
    if(changed.count)await tx.accessAudit.create({data:{kind:"CONTROL_ENROLLED",actorId:"control",targetId:c.instanceId,detailsJson:"{}"}});
  });
}
async function rotate(db:PrismaClient,c:ConnectorConfig,s:ControlConnectorState,transport:typeof fetch,signal?:AbortSignal){
  if(!s.nextCredentialId||!s.nextCredentialBox){
    if(Date.now()-s.rotatedAt.getTime()<rotationAge)return;
    const next=generate(c);
    await db.controlConnectorState.updateMany({where:{id:local,credentialId:s.credentialId,generation:s.generation,nextCredentialId:null},
      data:{nextCredentialId:next.credentialId,nextCredentialBox:next.credentialBox}});
    s=await db.controlConnectorState.findUniqueOrThrow({where:{id:local}});
    if(!s.nextCredentialId||!s.nextCredentialBox)return;
  }
  const nextId=s.nextCredentialId,nextBox=s.nextCredentialBox;
  const next={credentialId:nextId,generation:integer(s.generation+1),secret:unbox(c,nextId,nextBox)};
  try{await call(c,"confirm",next,{},transport,signal);}
  catch(e){
    if(!(e instanceof Unauthorized))throw e;
    // Control atomically swaps the credential; confirm recovers a lost response.
    await call(c,"rotate",auth(c,s),{nextCredentialId:nextId,nextCredential:next.secret,nextGeneration:next.generation},transport,signal);
  }
  await db.$transaction(async tx=>{
    const changed=await tx.controlConnectorState.updateMany({where:{id:local,credentialId:s.credentialId,generation:s.generation,nextCredentialId:nextId},
      data:{credentialId:nextId,credentialBox:nextBox,generation:next.generation,rotatedAt:new Date(),nextCredentialId:null,nextCredentialBox:null}});
    if(changed.count)await tx.accessAudit.create({data:{kind:"CONTROL_CREDENTIAL_ROTATED",actorId:"control",targetId:c.instanceId,
      detailsJson:JSON.stringify({generation:next.generation})}});
  });
}
async function ack(db:PrismaClient,c:ConnectorConfig,a:Auth,transport:typeof fetch,signal?:AbortSignal){
  const pending=await db.controlCommandReceipt.findFirst({where:{acked:false},orderBy:{revision:"asc"}});
  if(!pending)return;
  await call(c,"ack",a,{commandId:pending.commandId,revision:pending.revision,status:pending.status,errorCode:pending.errorCode},transport,signal);
  await db.controlCommandReceipt.updateMany({where:{commandId:pending.commandId,fingerprint:pending.fingerprint,acked:false},data:{acked:true}});
}
// Match the Control inventoryFor canonicalization before attesting to
// the full validated snapshot on every sync, including lightweight polls.
export function inventoryDigest(inventory:Metadata){
  return createHash("sha256").update(JSON.stringify(Object.keys(inventory).sort().map(key=>[
    key,key==="neonAuthUrl"?String(inventory[key]).replace(/\/$/,""):inventory[key]
  ]))).digest("hex");
}
// Per-process scheduling metadata only. Restart always sends a full heartbeat.
export type ConnectorSyncState={lastFullAt:number;lastFullSnapshot:string|null;legacyUntil:number;v2LegacyUntil:number};
export function connectorSyncState():ConnectorSyncState{return {lastFullAt:0,lastFullSnapshot:null,legacyUntil:0,v2LegacyUntil:0};}
const fullHeartbeatMs=300000;
const pollIntervalMs=45000;
// One independent bounded-concurrency invitation writer. A busy writer does
// not hold the command polling flight, and no unbounded queue accumulates.
// Each future sync supplies a fresh snapshot; never replay a stale grant.
export function invitationWriter(onError:(error:unknown)=>void=()=>{}){
  let active:Promise<void>|undefined,stopped=false;
  return {
    submit(write:()=>Promise<void>){
      if(active||stopped)return false;
      active=Promise.resolve().then(write).catch(error=>{if(!stopped)try{onError(error);}catch{}}).finally(()=>{active=undefined;});
      return true;
    },
    stop(){stopped=true;},
    drain(){return active??Promise.resolve();}
  };
}
export async function runConnectorOnce(db:PrismaClient,c:ConnectorConfig,transport:typeof fetch=fetch,signal?:AbortSignal,sync?:ConnectorSyncState,writer?:ReturnType<typeof invitationWriter>){
  let phase="load";
  try{
  let state=await db.controlConnectorState.findUniqueOrThrow({where:{id:local}});
  if(state.instanceId!==c.instanceId)throw invalid();
  if(!state.enrolled){
    phase="enroll";
    await enroll(db,c,state,transport,signal);
    state=await db.controlConnectorState.findUniqueOrThrow({where:{id:local}});
    if(!state.enrolled)throw invalid();
  }
  phase="rotate";
  await rotate(db,c,state,transport,signal);
  state=await db.controlConnectorState.findUniqueOrThrow({where:{id:local}});
  const a=auth(c,state);
  phase="ack";
  await ack(db,c,a,transport,signal);
  phase="snapshot";
  const readSnapshot=()=>db.$transaction(async tx=>{
    const access=await tx.nppAccessState.findUniqueOrThrow({where:{id:local}});
    const connector=await tx.controlConnectorState.findUniqueOrThrow({where:{id:local}});
    const owner=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"},include:{user:{select:{id:true,email:true,active:true}}}});
    const invite=await tx.controlOwnerInvite.findUnique({where:{id:local}});
    return {cursor:connector.cursor,paused:access.paused,accessRevision:access.revision,
      owner:owner?owner.user:null,ownerLockRevision:owner?.lockRevision??null,pendingOwner:invite&&invite.expiresAt.getTime()>Date.now()?{commandId:invite.commandId,expiresAt:invite.expiresAt.toISOString()}:null};
  });
  const snapshot=await readSnapshot();
  const {ownerLockRevision:_ownerLockRevision,...wireSnapshot}=snapshot;
  const fullPayload={schemaVersion:1,inventory:c.inventory,buildSha:c.buildSha,apiVersion:1,...wireSnapshot};
  const fingerprint=JSON.stringify(fullPayload);
  const syncPayload={...fullPayload,inventoryDigest:inventoryDigest(c.inventory)};
  let result:Record<string,unknown>|undefined,usedSync=false;
  let projectionFailure:{error:unknown}|undefined,invitationSnapshot:{raw:unknown}|undefined;
  if(sync&&Date.now()>=sync.legacyUntil){
    phase="sync";
    const now=Date.now();
    let full=sync.lastFullSnapshot!==fingerprint||now<sync.lastFullAt||now-sync.lastFullAt>=fullHeartbeatMs;
    let endpoint:Endpoint="sync";
    const payload={...syncPayload,inventory:full?c.inventory:null};
    // Both lightweight and full sync use the same compatibility path.
    // Sync only reports state and fetches a command; it does not apply or
    // ACK it. A fresh request ID is safe even if a previous sync committed.
    let fallbackUsed=false;
    const performSync=async(body:Record<string,unknown>)=>{
      try{return await call(c,endpoint,a,body,transport,signal);}
      catch(error){
        const unavailable=error instanceof ControlTransportFailure||
          error instanceof ControlHttpFailure&&([400,404].includes(error.status)||error.status>=500);
        if(endpoint!=="sync-v2"||!unavailable||signal?.aborted)throw error;
        endpoint="sync";
        const reply=await call(c,endpoint,a,body,transport,signal);
        fallbackUsed=true;return reply;
      }
    };
    try{
      let storeReady=false;
      if(now>=sync.v2LegacyUntil)try{storeReady=await invitationStoreReady(db);}
      catch(error){projectionFailure={error};}
      if(storeReady)endpoint="sync-v2";
      result=await performSync(payload);
      if(result.needsHeartbeat){
        if(full)throw invalid();
        result=await performSync(syncPayload);
        if(result.needsHeartbeat)throw invalid();
        full=true;
      }
    }catch(error){
      // The legacy endpoint itself may be unsupported. Keep the existing
      // heartbeat/poll fallback, never bypass authentication or invalid framing.
      if(!(error instanceof ControlHttpFailure)||![400,404].includes(error.status))throw error;
      result=undefined;sync.legacyUntil=now+fullHeartbeatMs;sync.lastFullSnapshot=null;
    }
    if(result){
      // Do not suppress v2 after a total outage or an unsuccessful full sync.
      if(fallbackUsed)sync.v2LegacyUntil=now+fullHeartbeatMs;
      if(endpoint==="sync-v2"&&Object.hasOwn(result,"invitationSnapshot"))invitationSnapshot={raw:result.invitationSnapshot};
      if(full){sync.lastFullAt=Date.now();sync.lastFullSnapshot=fingerprint;}
      usedSync=true;
    }
  }
  if(!result){
    phase="heartbeat";
    await call(c,"heartbeat",a,fullPayload,transport,signal);
    phase="poll";
    result=await call(c,"poll",a,{cursor:snapshot.cursor},transport,signal);
  }
  if(result.command!==null){
    phase="apply";
    const receipt=await applyControlCommand(db,c.instanceId,result.command);
    phase="ack";
    if(!receipt.acked)await ack(db,c,a,transport,signal);
    else await call(c,"ack",a,{commandId:receipt.commandId,revision:receipt.revision,status:receipt.status,errorCode:receipt.errorCode},transport,signal);
    if(sync&&usedSync){
      // Report the committed command's actual state immediately rather
      // than waiting for the next pulse. Failed reporting is recoverable.
      sync.lastFullSnapshot=null;
      phase="snapshot";
      const {ownerLockRevision:_updatedLockRevision,...updatedSnapshot}=await readSnapshot();
      const updated={schemaVersion:1,inventory:c.inventory,buildSha:c.buildSha,apiVersion:1,...updatedSnapshot};
      phase="heartbeat";
      await call(c,"heartbeat",a,updated,transport,signal);
      sync.lastFullAt=Date.now();sync.lastFullSnapshot=JSON.stringify(updated);
    }
  }
  // Persist only after the command has been applied, ACKed and reported.
  // The original binding is rechecked transactionally; a command that changed
  // it makes this pre-command snapshot ineligible. The next sync refreshes it.
  if(invitationSnapshot){
    const raw=invitationSnapshot.raw;
    const write=()=>persistInvitationSnapshot(db,c.instanceId,snapshot,raw);
    if(writer)writer.submit(write);
    else try{await write();}catch(error){projectionFailure={error};}
  }
  // Preserve the failure signal and normal retry/backoff after processing
  // the valid command and its durable ACK. Do not log snapshot contents.
  if(projectionFailure){phase="invitation";throw projectionFailure.error;}
  }catch(error){throw cycleFailure(phase,error);}
}
type Cancel=()=>void;
type Schedule=(delay:number,callback:()=>void)=>Cancel;
const scheduleTimer:Schedule=(delay,callback)=>{
  const timer=setTimeout(callback,delay);timer.unref();return ()=>clearTimeout(timer);
};
export function startConnectorLoop(run:(signal:AbortSignal)=>Promise<void>,{
  now=Date.now,schedule=scheduleTimer,onError=(_error:unknown)=>{}
}:{now?:()=>number;schedule?:Schedule;onError?:(error:unknown)=>void}={}){
  const controller=new AbortController();
  let cancel:Cancel|undefined,active:Promise<boolean>|undefined;
  let nextAt=0,lastOk=false,failures=0;
  // A timer is an optimization while awake. External requests join the
  // exact same single flight and cooldown. Check wall clock after resume.
  function plan(){
    cancel?.();cancel=undefined;
    if(!controller.signal.aborted)cancel=schedule(Math.max(0,nextAt-now()),()=>{cancel=undefined;void runNow();});
  }
  function runNow():Promise<boolean>{
    if(controller.signal.aborted)return Promise.resolve(false);
    if(active)return active;
    if(now()<nextAt){if(!cancel)plan();return Promise.resolve(lastOk);}
    cancel?.();cancel=undefined;
    // Keep a still-running DB operation single-flight even if an HTTP
    // caller times out. Never replay an uncertain transaction here.
    active=Promise.resolve().then(()=>run(AbortSignal.any([controller.signal,AbortSignal.timeout(35000)])))
      .then(()=>{lastOk=true;failures=0;return true;},error=>{
        lastOk=false;failures=Math.min(failures+1,2);
        if(!controller.signal.aborted)try{onError(error);}catch{}
        return false;
      }).finally(()=>{
        active=undefined;
        // Preserve the proven recovery cadence within Control's 90s
        // freshness window, even after a committed ACK/report failure.
        nextAt=now()+(failures===0?pollIntervalMs:Math.min(45000,15000*2**failures));
        plan();
      });
    return active;
  }
  void runNow();
  return {runNow,stop:async()=>{controller.abort();cancel?.();cancel=undefined;await active;}};
}
export function startControlConnector(db:PrismaClient,c:ConnectorConfig){
  const sync=connectorSyncState();
  const onError=(error:unknown)=>{
    // Fixed stage, classification and status only. Never provider body,
    // raw exception, credential, command payload or owner identity.
    const detail=error instanceof ConnectorCycleFailure?{
      phase:error.phase,kind:error.kind,...(error.status?{status:error.status}:{}),...(error.code?{code:error.code}:{})
    }:{phase:"cycle",kind:"operation"};
    console.warn("Control Connector unavailable; persistent NPP state retained",JSON.stringify(detail));
  };
  const writer=invitationWriter(error=>onError(cycleFailure("invitation",error)));
  const loop=startConnectorLoop(signal=>runConnectorOnce(db,c,fetch,signal,sync,writer),{onError});
  // Prevent new writes during shutdown. Existing database transactions are
  // not retried; the database connection is closed by the runtime.
  return {runNow:loop.runNow,stop:async()=>{writer.stop();await loop.stop();}};
}
