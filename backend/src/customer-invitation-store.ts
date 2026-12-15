import type {Prisma,PrismaClient} from "@prisma/client";
import {exact,integer,identifier,object} from "./control-commands";
import {ApiError} from "./neon-auth";

const local="local";
export const customerLinkOrigin="https://cfa7z25cak13yhu4ooruzsdw.sin.prisma.build";
const invalid=()=>new Error("Invalid customer invitation snapshot");
type Tx=Prisma.TransactionClient;
export type InvitationBinding={cursor:number;paused:boolean;accessRevision:number;owner:{id:string;active:boolean}|null;
  ownerLockRevision:string|null;pendingOwner:{commandId:string;expiresAt:string}|null};
export async function invitationStoreReady(db:Tx){
  const rows=await db.$queryRaw<{name:string}[]> `SELECT name FROM sqlite_schema WHERE type='table' AND name='control_customer_invitation'`;
  return rows.length===1;
}
async function currentBinding(tx:Tx,instanceId:string){
  const connector=await tx.controlConnectorState.findUnique({where:{id:local}});
  if(!connector?.enrolled||connector.instanceId!==instanceId)return null;
  const access=await tx.nppAccessState.findUniqueOrThrow({where:{id:local}});
  const grant=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"},include:{user:true}});
  const pending=await tx.controlOwnerInvite.findUnique({where:{id:local}});
  return {cursor:connector.cursor,paused:access.paused,accessRevision:access.revision,
    owner:grant?{id:grant.userId,active:grant.role==="OWNER"&&grant.user.role==="ADMIN"&&grant.user.active}:null,
    ownerLockRevision:grant?.lockRevision??null,
    pendingOwner:pending&&pending.expiresAt.getTime()>Date.now()?{commandId:pending.commandId,expiresAt:pending.expiresAt.toISOString()}:null};
}
function normalized(b:InvitationBinding,denial=false){return {...(denial?{}:{cursor:b.cursor}),paused:b.paused,accessRevision:b.accessRevision,
  owner:b.owner?{id:b.owner.id,active:b.owner.active}:null,ownerLockRevision:b.ownerLockRevision,pendingOwner:b.pendingOwner};}
function parse(raw:unknown){
  const s=object(raw);exact(s,["version","ownerId","invite"]);
  const version=integer(s.version),ownerId=s.ownerId===null?null:identifier(s.ownerId);
  if(s.invite===null)return {version,ownerId,code:null,routeRevision:null};
  const i=object(s.invite);exact(i,["code","revision","link"]);
  if(!ownerId||typeof i.code!=="string"||!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(i.code)||i.link!==customerLinkOrigin+"/npp/"+i.code)throw invalid();
  return {version,ownerId,code:i.code,routeRevision:integer(i.revision)};
}
// Called only after authenticated, request-bound Control sync-v2 response.
// An older response, or one crossing a local Owner/access change, cannot grant.
export async function persistInvitationSnapshot(db:PrismaClient,instanceId:string,expected:InvitationBinding,raw:unknown){
  if(raw===null)return;
  const incoming=parse(raw);
  if(incoming.ownerId!==(expected.owner?.id??null))throw invalid();
  if(incoming.code&&(!expected.owner?.active||expected.paused||expected.pendingOwner))throw invalid();
  await db.$transaction(async tx=>{
    const binding=await currentBinding(tx,instanceId);
    // A newer authenticated denial remains valid after a command that only
    // advanced the cursor. Never relax Owner, lock, access or pending checks.
    const denial=incoming.code===null;
    if(!binding||binding.cursor<expected.cursor||JSON.stringify(normalized(expected,denial))!==JSON.stringify(normalized(binding,denial)))return;
    const prior=await tx.controlCustomerInvitation.findUnique({where:{id:local}});
    if(prior&&prior.instanceId!==instanceId)throw invalid();
    if(prior&&prior.version>incoming.version)return;
    if(prior&&prior.version===incoming.version){
      // Never resurrect a denial or change a code at the same version.
      if(incoming.code!==null)return;
      if(prior.code===null)return;
    }
    const data={instanceId,version:incoming.version,ownerId:incoming.ownerId,
      ownerLockRevision:binding.ownerLockRevision,accessRevision:binding.accessRevision,
      code:incoming.code,routeRevision:incoming.routeRevision};
    if(!prior)await tx.controlCustomerInvitation.create({data:{id:local,...data}});
    else {
      const changed=await tx.controlCustomerInvitation.updateMany({where:{id:local,instanceId,version:prior.version},data});
      if(changed.count!==1)throw invalid();
    }
  },{maxWait:2000,timeout:5000});
}
// Run inside the same transaction as Admin authentication/access checks.
// No network calls or expiration based on Control heartbeat age.
export async function readLocalCustomerInvitation(tx:Tx,instanceId:string){
  const binding=await currentBinding(tx,instanceId);
  if(!binding)throw new ApiError(503,"npp_route_unavailable");
  if(binding.paused||!binding.owner?.active||binding.pendingOwner)return null;
  const row=await tx.controlCustomerInvitation.findUnique({where:{id:local}});
  if(!row||row.instanceId!==instanceId)throw new ApiError(503,"npp_route_unavailable");
  if(row.ownerId!==binding.owner.id||row.ownerLockRevision!==binding.ownerLockRevision||
    row.accessRevision!==binding.accessRevision||!row.code||row.routeRevision===null)return null;
  if(!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(row.code))throw invalid();
  return {code:row.code,revision:integer(row.routeRevision),link:customerLinkOrigin+"/npp/"+row.code};
}
