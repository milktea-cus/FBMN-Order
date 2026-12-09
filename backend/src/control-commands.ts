import {createHash} from "node:crypto";
import type {Prisma,PrismaClient,ControlCommandReceipt} from "@prisma/client";
import {ApiError,type Identity} from "./neon-auth";
import {provisionOwnerIdentity,setNppPausedTx,setOwnerLockedTx} from "./admin-access";

const local="local";
const fail=()=>new ApiError(409,"control_command_conflict");
export function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw fail();
  return value as Record<string,unknown>;
}
export function exact(value:Record<string,unknown>,fields:readonly string[]){
  if(Object.keys(value).length!==fields.length||fields.some(k=>!Object.hasOwn(value,k)))throw fail();
}
export function identifier(v:unknown):string {
  if(typeof v!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(v))throw fail();
  return v;
}
export function integer(v:unknown,min=1):number {
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>2147483647)throw fail();
  return v;
}
function instant(v:unknown):number {
  if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v))throw fail();
  const n=Date.parse(v);
  if(!Number.isFinite(n)||new Date(n).toISOString()!==v)throw fail();
  return n;
}
type Base={commandId:string;instanceId:string;revision:number;issuedAt:number;expiresAt:number};
type OwnerInvite={type:"OWNER_INVITE"|"OWNER_REPLACE";payload:{expectedOwnerId:string|null;email:string;subject:string;claimUntil:number}};
type OwnerLock={type:"OWNER_LOCK"|"OWNER_UNLOCK";payload:{expectedOwnerId:string}};
type Pause={type:"PAUSE"|"RESUME";payload:{expectedAccessRevision:number}};
export type Command=Base&(OwnerInvite|OwnerLock|Pause);

export function parseCommand(value:unknown,instanceId:string,now=Date.now()):Command{
  const c=object(value);
  exact(c,["commandId","instanceId","type","revision","issuedAt","expiresAt","payload"]);
  if(c.instanceId!==instanceId)throw fail();
  const base={commandId:identifier(c.commandId),instanceId,revision:integer(c.revision),issuedAt:instant(c.issuedAt),expiresAt:instant(c.expiresAt)};
  if(base.issuedAt>now+60000||base.expiresAt<=base.issuedAt||base.expiresAt-base.issuedAt>900000)throw fail();
  const p=object(c.payload);
  switch(c.type){
    case "PAUSE":case "RESUME":
      exact(p,["expectedAccessRevision"]);
      return {...base,type:c.type,payload:{expectedAccessRevision:integer(p.expectedAccessRevision)}};
    case "OWNER_LOCK":case "OWNER_UNLOCK":
      exact(p,["expectedOwnerId"]);
      return {...base,type:c.type,payload:{expectedOwnerId:identifier(p.expectedOwnerId)}};
    case "OWNER_INVITE":case "OWNER_REPLACE":{
      exact(p,["expectedOwnerId","email","subject","claimUntil"]);
      const expectedOwnerId=p.expectedOwnerId===null?null:identifier(p.expectedOwnerId);
      if((c.type==="OWNER_INVITE")!==(expectedOwnerId===null))throw fail();
      if(typeof p.email!=="string"||p.email.length>254||p.email!==p.email.trim().toLowerCase()||
         !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email))throw fail();
      if(typeof p.subject!=="string"||!p.subject||p.subject.length>200||/[\s\x00-\x1f\x7f]/.test(p.subject))throw fail();
      const claimUntil=instant(p.claimUntil);
      if(claimUntil<=base.issuedAt||claimUntil>base.issuedAt+7*86400000)throw fail();
      return {...base,type:c.type,payload:{expectedOwnerId,email:p.email,subject:p.subject,claimUntil}};
    }
    default:throw fail();
  }
}
type Tx=Prisma.TransactionClient;
async function existing(tx:Tx,c:Command,fingerprint:string){
  const state=await tx.controlConnectorState.findUniqueOrThrow({where:{id:local}});
  if(!state.enrolled||state.instanceId!==c.instanceId)throw fail();
  const receipt=await tx.controlCommandReceipt.findUnique({where:{commandId:c.commandId}});
  if(receipt){
    if(receipt.revision!==c.revision||receipt.fingerprint!==fingerprint)throw fail();
    return receipt;
  }
  if(c.revision!==state.cursor+1)throw fail();
  // The control server must receive the previous durable receipt before advancing.
  if(await tx.controlCommandReceipt.findFirst({where:{acked:false}}))throw fail();
  return null;
}
async function persist(tx:Tx,c:Command,fingerprint:string,errorCode:string|null){
  const moved=await tx.controlConnectorState.updateMany({where:{id:local,instanceId:c.instanceId,enrolled:true,cursor:c.revision-1},data:{cursor:c.revision}});
  if(moved.count!==1)throw fail();
  const receipt=await tx.controlCommandReceipt.create({data:{commandId:c.commandId,revision:c.revision,fingerprint,status:errorCode?"FAILED":"APPLIED",errorCode}});
  await tx.accessAudit.create({data:{kind:"CONTROL_COMMAND",actorId:"control",targetId:c.commandId,
    detailsJson:JSON.stringify({type:c.type,revision:c.revision,status:receipt.status,errorCode})}});
  return receipt;
}

// Transport authenticates the configured Control origin; only this internal dispatcher
// can consume its commands. The target, ordering, receipt and business mutation share
// one transaction. A failed transaction never leaves a misleading successful ACK.
export async function applyControlCommand(db:PrismaClient,instanceId:string,raw:unknown,now=Date.now()):Promise<ControlCommandReceipt>{
  const c=parseCommand(raw,instanceId,now);
  const hash=createHash("sha256").update(JSON.stringify(c)).digest("hex");
  return db.$transaction(async tx=>{
    const prior=await existing(tx,c,hash);
    if(prior)return prior;
    if(c.expiresAt<=now)return persist(tx,c,hash,"expired");
    if(c.type==="PAUSE"||c.type==="RESUME"){
      const state=await tx.nppAccessState.findUniqueOrThrow({where:{id:local}});
      if(state.revision!==c.payload.expectedAccessRevision)return persist(tx,c,hash,"access_revision_conflict");
      if(c.type==="RESUME"){
        const owner=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"},include:{user:true}});
        if(!owner||!owner.user.active||owner.user.role!=="ADMIN")return persist(tx,c,hash,"owner_not_ready");
      }
      await setNppPausedTx(tx,c.type==="PAUSE","control",state.revision);
    }else if(c.type==="OWNER_LOCK"||c.type==="OWNER_UNLOCK"){
      const owner=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"}});
      if(!owner||owner.userId!==c.payload.expectedOwnerId)return persist(tx,c,hash,"owner_conflict");
      await setOwnerLockedTx(tx,owner.userId,c.type==="OWNER_LOCK","control");
    }else if(c.type==="OWNER_INVITE"||c.type==="OWNER_REPLACE"){
      const p=c.payload;
      const current=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"}});
      if((current?.userId??null)!==p.expectedOwnerId||p.claimUntil<=now)return persist(tx,c,hash,"owner_conflict");
      const bySubject=await tx.user.findUnique({where:{authSubject:p.subject}});
      const byEmail=await tx.user.findUnique({where:{email:p.email}});
      if((bySubject&&(bySubject.email!==p.email||bySubject.role!=="ADMIN"))||
         (byEmail&&byEmail.authSubject!==p.subject)||
         await tx.customerActivation.findUnique({where:{email:p.email}}))
        return persist(tx,c,hash,"owner_identity_conflict");
      const data={commandId:c.commandId,expectedOwnerId:p.expectedOwnerId,email:p.email,subject:p.subject,expiresAt:new Date(p.claimUntil),createdAt:new Date(now)};
      await tx.controlOwnerInvite.upsert({where:{id:local},create:{id:local,...data},update:data});
    }
    return persist(tx,c,hash,null);
  });
}

// No password/session from Control. This receives only a live verified Neon Identity
// from the native Admin sign-in route. Exact expected subject AND email are required;
// a claim cannot create a second Owner or elevate an existing Customer.
export async function claimControlOwner(db:PrismaClient,identity:Identity,now=Date.now()):Promise<boolean>{
  return db.$transaction(async tx=>{
    const invite=await tx.controlOwnerInvite.findUnique({where:{id:local}});
    if(!invite||invite.expiresAt.getTime()<=now||invite.subject!==identity.subject||invite.email!==identity.email)return false;
    const state=await tx.controlConnectorState.findUnique({where:{id:local}});
    if(!state?.enrolled||!identity.sessionCreatedAt||identity.sessionCreatedAt.getTime()>now||
       identity.sessionCreatedAt.getTime()<now-300000)throw new ApiError(403,"account_unavailable");
    await provisionOwnerIdentity(tx,identity,invite.expectedOwnerId,"control");
    const removed=await tx.controlOwnerInvite.deleteMany({where:{id:local,commandId:invite.commandId}});
    if(removed.count!==1)throw fail();
    await tx.accessAudit.create({data:{kind:"CONTROL_OWNER_CLAIM",actorId:"control",targetId:invite.commandId,detailsJson:"{}"}});
    return true;
  });
}
