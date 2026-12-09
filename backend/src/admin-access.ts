import {randomUUID} from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ApiError, NeonAuth, type Identity } from "./neon-auth";

type Tx = Prisma.TransactionClient;
const ownerSlot = "OWNER";
const stateId = "local";
const conflict = () => new ApiError(409, "access_conflict");
const unavailable = () => new ApiError(403, "account_unavailable");
const missing = () => new ApiError(404, "not_found");

async function audit(tx: Tx, kind: string, actorId: string, targetId: string, details: Record<string, unknown> = {}) {
  await tx.accessAudit.create({data:{kind,actorId,targetId,detailsJson:JSON.stringify(details)}});
}

export async function requireOwner(tx: Tx, userId: string) {
  const grant = await tx.adminGrant.findUnique({where:{userId},include:{user:true}});
  if (grant?.role !== "OWNER" || grant.ownerSlot !== ownerSlot || !grant.user.active || grant.user.role !== "ADMIN")
    throw unavailable();
  return grant;
}

async function verifiedAdminAccount(tx: Tx, identity: Identity) {
  const current = await tx.user.findUnique({where:{authSubject:identity.subject}});
  if (current) {
    if (current.email !== identity.email || current.role !== "ADMIN") throw conflict();
    return current;
  }
  if (await tx.user.findUnique({where:{email:identity.email}}) ||
      await tx.customerActivation.findUnique({where:{email:identity.email}})) throw conflict();
  return tx.user.create({data:{authSubject:identity.subject,email:identity.email,role:"ADMIN"}});
}

// Trusted server-side boundary only: never accept a role or subject from an HTTP client.
// The provider verifies the live session/subject/email before any mutation.
// Connector claims use the same transaction helper, never a Control-supplied user session.
export async function provisionOwner(db: PrismaClient, neon: NeonAuth, verifiedSession: string,
  expectedOwnerId: string | null, actorId: string) {
  const identity = await neon.identity(verifiedSession);
  return db.$transaction(tx => provisionOwnerIdentity(tx,identity,expectedOwnerId,actorId));
}

// Internal boundary: identity must come from this instance's live verified Neon session.
export async function provisionOwnerIdentity(tx: Tx, identity: Identity, expectedOwnerId: string | null, actorId: string) {
    const prior = await tx.adminGrant.findUnique({where:{ownerSlot}});
    if ((prior?.userId ?? null) !== expectedOwnerId) throw conflict();
    const account = await verifiedAdminAccount(tx,identity);
    if (prior?.userId === account.id) return {userId:account.id}; // Never unlock by replaying bootstrap.
    const currentGrant = await tx.adminGrant.findUnique({where:{userId:account.id}});
    // Remove current customer assignments when a STAFF becomes OWNER, not past sales.
    if (currentGrant?.role === "STAFF") {
      const assigned = await tx.customer.findMany({where:{assignedStaffId:account.id},select:{id:true}});
      await tx.customer.updateMany({where:{assignedStaffId:account.id},data:{assignedStaffId:null}});
      for (const c of assigned) await audit(tx,"ASSIGN_CUSTOMER",actorId,c.id,{from:account.id,to:null});
    }
    const now = new Date();
    if (prior) {
      await tx.user.update({where:{id:prior.userId},data:{active:false}});
      await tx.adminGrant.delete({where:{userId:prior.userId}});
      await tx.deviceToken.updateMany({where:{userId:prior.userId},data:{active:false}});
    }
    await tx.adminGrant.upsert({where:{userId:account.id},create:{userId:account.id,role:"OWNER",ownerSlot,sessionValidAfter:now},
      update:{role:"OWNER",ownerSlot,sessionValidAfter:now,lockRevision:randomUUID()}});
    await tx.user.update({where:{id:account.id},data:{active:true}});
    // Retain unexpired invitations from the outgoing owner as reservations only.
    // Explicit revocation survives a later transfer back to the same owner.
    if(prior)await tx.staffInvitation.updateMany({where:{invitedBy:prior.userId},data:{revoked:true,revision:randomUUID()}});
    await tx.staffInvitation.deleteMany({where:{email:identity.email}});
    await audit(tx,prior?"OWNER_TRANSFER":"OWNER_BOOTSTRAP",actorId,account.id,{previousOwnerId:prior?.userId??null});
    return {userId:account.id};
}

export async function setOwnerLocked(db: PrismaClient, expectedOwnerId: string, locked: boolean, actorId: string) {
  return db.$transaction(tx=>setOwnerLockedTx(tx,expectedOwnerId,locked,actorId));
}
export async function setOwnerLockedTx(tx: Tx, expectedOwnerId: string, locked: boolean, actorId: string) {
    const owner = await tx.adminGrant.findUnique({where:{ownerSlot},include:{user:true}});
    if (!owner || owner.userId !== expectedOwnerId) throw conflict();
    if (owner.user.active === !locked) return;
    await changeLock(tx,owner.userId,locked,actorId,"OWNER");
}

async function changeLock(tx: Tx, userId: string, locked: boolean, actorId: string, role: string) {
  await tx.user.update({where:{id:userId},data:{active:!locked}});
  await tx.adminGrant.update({where:{userId},data:{sessionValidAfter:new Date(),lockRevision:randomUUID()}});
  if (locked) await tx.deviceToken.updateMany({where:{userId},data:{active:false}});
  await audit(tx,role+(locked?"_LOCK":"_UNLOCK"),actorId,userId);
}

// The same transaction that reserves/enrolls a Customer or Staff must respect the
// live Control reservation. No dependency on the outbound transport.
export async function ownerEmailReserved(tx: Tx, email: string, now=new Date()) {
  return !!await tx.controlOwnerInvite.findFirst({where:{email,expiresAt:{gt:now}},select:{id:true}});
}

export async function inviteStaff(db: PrismaClient, ownerId: string, email: string, expiresAt: Date, actor?:AdminActor) {
  const normalized = email.trim().toLowerCase();
  if (normalized.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ||
      !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime()<=Date.now() ||
      expiresAt.getTime()>Date.now()+7*86400000) throw new ApiError(400,"invalid_field");
  return db.$transaction(async tx => {
    await assertNppRunning(tx);
    await requireOwner(tx,ownerId);
    if(actor){if(actor.id!==ownerId)throw unavailable();await assertCurrentAdmin(tx,actor);}
    if (await tx.user.findUnique({where:{email:normalized}}) ||
        await tx.customerActivation.findUnique({where:{email:normalized}}) ||
        await ownerEmailReserved(tx,normalized)) throw conflict();
    const revision=randomUUID();
    await tx.staffInvitation.upsert({where:{email:normalized},create:{email:normalized,expiresAt,invitedBy:ownerId,revision},
      update:{expiresAt,invitedBy:ownerId,revoked:false,revision}});
    await audit(tx,"STAFF_INVITE",ownerId,normalized);
  });
}

export async function releaseStaffInvite(db:PrismaClient,ownerId:string,email:string,revision:string,actor:AdminActor) {
  const normalized=email.trim().toLowerCase();
  return db.$transaction(async tx=>{
    await assertNppRunning(tx);
    await requireOwner(tx,ownerId);
    if(actor.id!==ownerId)throw unavailable();
    await assertCurrentAdmin(tx,actor);
    const removed=await tx.staffInvitation.deleteMany({where:{email:normalized,revision}});
    if(!removed.count){
      if(await tx.staffInvitation.findUnique({where:{email:normalized}}))throw conflict();
      const enrolled=await tx.user.findUnique({where:{email:normalized},include:{adminGrant:true}});
      if(enrolled?.adminGrant?.role==="STAFF")throw new ApiError(409,"staff_already_enrolled");
    }
    if(removed.count)await audit(tx,"STAFF_INVITE_RELEASE",ownerId,normalized);
  });
}

// Called only with a verified provider session; never use an unverified signup email.
export async function acceptStaffInvite(db: PrismaClient, neon: NeonAuth, session: string) {
  const identity = await neon.identity(session);
  const user = await db.$transaction(tx=>enrollStaffIdentity(tx,identity));
  if(!user) throw unavailable();
  return {userId:user.id};
}

// Internal only: identity must be the result of NeonAuth.identity.
export async function enrollStaffIdentity(tx: Tx, identity: Identity) {
  await assertNppRunning(tx);
  if(await ownerEmailReserved(tx,identity.email))throw unavailable();
  const pending = await tx.staffInvitation.findUnique({where:{email:identity.email}});
  if(!pending) return null;
  if(pending.revoked||pending.expiresAt.getTime()<=Date.now()) throw unavailable();
  await requireOwner(tx,pending.invitedBy);
  const user = await verifiedAdminAccount(tx,identity);
  if(await tx.adminGrant.findUnique({where:{userId:user.id}})) throw conflict();
  await tx.adminGrant.create({data:{userId:user.id,role:"STAFF",sessionValidAfter:new Date(0)}});
  await tx.staffInvitation.delete({where:{email:identity.email}});
  await audit(tx,"STAFF_ENROLL",pending.invitedBy,user.id);
  return user;
}

export async function setStaffLocked(db: PrismaClient, ownerId: string, staffId: string, locked: boolean, expectedRevision:string, actor?:AdminActor) {
  return db.$transaction(async tx => {
    // Revocation is safe during pause; granting access is not.
    if(!locked)await assertNppRunning(tx);
    await requireOwner(tx,ownerId);
    if(actor){if(actor.id!==ownerId)throw unavailable();await assertCurrentAdmin(tx,actor);}
    const grant = await tx.adminGrant.findUnique({where:{userId:staffId},include:{user:true}});
    if (grant?.role!=="STAFF") throw missing();
    if(grant.lockRevision!==expectedRevision)throw conflict();
    if (grant.user.active===!locked) return;
    await changeLock(tx,staffId,locked,ownerId,"STAFF");
  });
}

// Assignment is one nullable FK. A transaction keeps a batch and its audit atomic.
// Locked staff retain history/current assignments but cannot receive new assignments.
export async function assignCustomers(db: PrismaClient, ownerId: string, customerIds: string[], staffId: string | null, actor?:AdminActor) {
  if (customerIds.length<1 || customerIds.length>100 || new Set(customerIds).size!==customerIds.length ||
      customerIds.some(id=>!/^[A-Za-z0-9_-]{1,100}$/.test(id))) throw new ApiError(400,"invalid_field");
  return db.$transaction(async tx => {
    await assertNppRunning(tx);
    await requireOwner(tx,ownerId);
    if(actor){if(actor.id!==ownerId)throw unavailable();await assertCurrentAdmin(tx,actor);}
    if (staffId !== null) {
      const grant=await tx.adminGrant.findUnique({where:{userId:staffId},include:{user:true}});
      if (grant?.role!=="STAFF" || !grant.user.active || grant.user.role!=="ADMIN") throw missing();
    }
    const customers=await tx.customer.findMany({where:{id:{in:customerIds},OR:[{userId:null},{user:{role:"CUSTOMER"}}]},
      select:{id:true,assignedStaffId:true}});
    if (customers.length!==customerIds.length) throw missing();
    for (const c of customers) {
      if(c.assignedStaffId===staffId) continue;
      await tx.customer.update({where:{id:c.id},data:{assignedStaffId:staffId}});
      await audit(tx,"ASSIGN_CUSTOMER",ownerId,c.id,{from:c.assignedStaffId,to:staffId});
    }
  });
}

export async function setNppPaused(db: PrismaClient, paused: boolean, actorId: string, expectedRevision: number) {
  return db.$transaction(tx=>setNppPausedTx(tx,paused,actorId,expectedRevision));
}
export async function setNppPausedTx(tx:Tx,paused:boolean,actorId:string,expectedRevision:number) {
    const state=await tx.nppAccessState.findUniqueOrThrow({where:{id:stateId}});
    if(state.revision!==expectedRevision) throw conflict();
    if(state.paused===paused) return state;
    const changed=await tx.nppAccessState.updateMany({where:{id:stateId,revision:expectedRevision},
      data:{paused,revision:{increment:1}}});
    if(changed.count!==1) throw conflict();
    await audit(tx,paused?"NPP_PAUSE":"NPP_RESUME",actorId,stateId,{revision:expectedRevision+1});
    return tx.nppAccessState.findUniqueOrThrow({where:{id:stateId}});
}

export async function assertNppRunning(tx: Tx) {
  const state=await tx.nppAccessState.findUnique({where:{id:stateId}});
  if(!state || state.paused) throw new ApiError(503,"npp_paused");
}

export type AdminActor = {id:string;adminRole?:"OWNER"|"STAFF";adminSessionCreatedAt?:Date};
export function customerScope(actor:AdminActor):Prisma.CustomerWhereInput {
  if(actor.adminRole==="OWNER")return {};
  if(actor.adminRole==="STAFF")return {assignedStaffId:actor.id};
  throw new ApiError(403,"forbidden");
}
export function orderScope(actor:AdminActor):Prisma.OrderWhereInput {
  return {customer:customerScope(actor)};
}
// Use inside the same transaction as scoped reads/writes, including idempotent replays.
export async function assertCurrentAdmin(tx:Tx,actor:AdminActor) {
  const grant=await tx.adminGrant.findUnique({where:{userId:actor.id},include:{user:true}});
  if(!grant || grant.role!==actor.adminRole || !grant.user.active || grant.user.role!=="ADMIN" ||
      (grant.sessionValidAfter.getTime()>0&&(!actor.adminSessionCreatedAt||actor.adminSessionCreatedAt<=grant.sessionValidAfter)))
    throw unavailable();
}
export async function listStaff(db:PrismaClient,ownerId:string,actor?:AdminActor) {
  return db.$transaction(async tx=>{
    await requireOwner(tx,ownerId);
    if(actor){if(actor.id!==ownerId)throw unavailable();await assertCurrentAdmin(tx,actor);}
    const state=await tx.nppAccessState.findUnique({where:{id:stateId}});
    if(!state)throw new ApiError(503,"npp_paused");
    if(state.paused){
      const recovery=await tx.adminGrant.findMany({where:{role:"STAFF"},orderBy:{userId:"asc"},select:{lockRevision:true,user:{select:{id:true,email:true,active:true}}}});
      return {paused:true,staff:recovery.map(({user,lockRevision})=>({...user,lockRevision})),salesStaff:[],invitations:[]};
    }
    const grants=await tx.adminGrant.findMany({where:{role:"STAFF"},orderBy:{userId:"asc"},
      select:{lockRevision:true,user:{select:{id:true,email:true,active:true,_count:{select:{assignedCustomers:true}}}}}});
    const invitations=await tx.staffInvitation.findMany({orderBy:{email:"asc"},
      select:{email:true,expiresAt:true,invitedBy:true,revoked:true,revision:true}});
    const historical=await tx.user.findMany({where:{attributedOrders:{some:{}}},select:{id:true,email:true,active:true},orderBy:{email:"asc"}});
    const staff=grants.map(({user,lockRevision})=>({id:user.id,email:user.email,active:user.active,lockRevision,customerCount:user._count.assignedCustomers}));
    const staffIds=new Set(staff.map(s=>s.id));
    return {paused:false,staff,salesStaff:[...staff,...historical.filter(u=>!staffIds.has(u.id)).map(u=>({...u,former:true}))],
      invitations:invitations.map(i=>({email:i.email,expiresAt:i.expiresAt,revision:i.revision,renewalRequired:i.revoked||i.invitedBy!==ownerId||i.expiresAt.getTime()<=Date.now()}))};
  });
}
