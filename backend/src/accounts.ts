import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, User } from "@prisma/client";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ApiError, type Identity, type NeonAuth, native, stageSessionRenewal } from "./neon-auth";
import { assertNppRunning, enrollStaffIdentity } from "./admin-access";
import { type AuthStep, withoutAuthTrace } from "./auth-diagnostics";

export async function directSalesReady(db: Prisma.TransactionClient) {
  const rows=await db.$queryRaw<{name:string}[]>`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('customer_activations','customer_changes')`;
  return rows.length===2;
}
export type Account = User & {adminRole?:"OWNER"|"STAFF";adminSessionCreatedAt?:Date};
export type RequiredRole = "ADMIN" | "ADMIN_CHANNEL" | "CUSTOMER";
export async function accountFor(db: PrismaClient, identity: Identity, allowAdmin=true, requireAdmin=false): Promise<Account> {
  let user=await db.user.findUnique({where:{authSubject:identity.subject}});
  if(!user){
    try{
      user=await db.$transaction(async tx=>{
        const previous=await tx.user.findUnique({where:{authSubject:identity.subject}});
        if(previous)return previous;
        await assertNppRunning(tx);
        // Reserve an invited Owner's provider email from ordinary Customer/Staff enrollment.
        const ownerInvite=await tx.controlOwnerInvite.findUnique({where:{id:"local"}});
        if(ownerInvite && ownerInvite.email===identity.email && ownerInvite.expiresAt.getTime()>Date.now())
          throw new ApiError(403,"account_unavailable");
        if(await tx.user.findUnique({where:{email:identity.email}}))throw new ApiError(409,"account_conflict");
        const invite=await tx.staffInvitation.findUnique({where:{email:identity.email}});
        if(invite&&invite.expiresAt.getTime()>Date.now()){
          if(!allowAdmin)throw new ApiError(403,"wrong_role");
          const staff=await enrollStaffIdentity(tx,identity);
          if(!staff)throw new ApiError(403,"account_unavailable");
          return staff;
        }
        if(requireAdmin)throw new ApiError(403,"wrong_role");
        if(invite)await tx.staffInvitation.deleteMany({where:{email:identity.email,expiresAt:{lte:new Date()}}});
        const pending=await directSalesReady(tx)?await tx.customerActivation.findUnique({where:{email:identity.email}}):null;
        if(!pending)return tx.user.create({data:{authSubject:identity.subject,email:identity.email,role:"CUSTOMER",
          customer:{create:{code:"KH-"+randomUUID(),name:identity.name}}}});
        if(pending.expiresAt.getTime()<=Date.now())throw new ApiError(409,"activation_expired");
        const account=await tx.user.create({data:{authSubject:identity.subject,email:identity.email,role:"CUSTOMER"}});
        const code="KH-"+randomUUID();
        const changed=await tx.customer.updateMany({where:{id:pending.customerId,userId:null,code:null},data:{userId:account.id,code}});
        if(changed.count!==1)throw new ApiError(409,"account_conflict");
        await tx.customerActivation.delete({where:{customerId:pending.customerId}});
        await tx.customerChange.create({data:{id:randomUUID(),customerId:pending.customerId,actorId:account.id,kind:"ACTIVATE",
          requestHash:"verified-neon-identity",detailsJson:JSON.stringify({code,authorizedBy:pending.actorId})}});
        return account;
      });
    }catch(error){
      const committed=await db.user.findUnique({where:{authSubject:identity.subject}});
      if(committed)user=committed;
      else if(typeof error==="object"&&error!==null&&"code" in error&&error.code==="P2002")
        throw new ApiError(409,"account_conflict");
      else throw error;
    }
  }
  if(!user.active||user.email!==identity.email)throw new ApiError(403,"account_unavailable");
  if(user.role==="ADMIN"){
    const grant=await db.adminGrant.findUnique({where:{userId:user.id}});
    if(!grant || (grant.role==="OWNER"&&grant.ownerSlot!=="OWNER") ||
        (grant.sessionValidAfter.getTime()>0&&(!identity.sessionCreatedAt ||
          identity.sessionCreatedAt<=grant.sessionValidAfter))) throw new ApiError(403,"account_unavailable");
    if(!allowAdmin)throw new ApiError(403,"wrong_role");
    if(requireAdmin&&grant.role==="STAFF")await assertNppRunning(db);
    return {...user,adminRole:grant.role,adminSessionCreatedAt:identity.sessionCreatedAt};
  }
  if(requireAdmin)throw new ApiError(403,"wrong_role");
  return user;
}
export function requireRole(user: Account, role: RequiredRole) {
  if(role==="CUSTOMER"){
    if(user.role!=="CUSTOMER")throw new ApiError(403,"wrong_role");
  }else{
    if(user.role!=="ADMIN"||!user.adminRole)throw new ApiError(403,"wrong_role");
    if(role==="ADMIN"&&user.adminRole!=="OWNER")throw new ApiError(403,"forbidden");
  }
}
export async function authenticatedAccount(db: PrismaClient, neon: NeonAuth, token: string,
  req: IncomingMessage, res: ServerResponse, role?: RequiredRole, step: AuthStep = withoutAuthTrace) {
  const identity = await step("provider_session", () => neon.identity(token));
  try {
    const user = await step("local_account", () => accountFor(db, identity, native(req)&&role!=="CUSTOMER", role==="ADMIN"||role==="ADMIN_CHANNEL"));
    // Cookie clients are Customer-only, including direct API requests.
    if (!native(req)) requireRole(user, "CUSTOMER");
    if (role) requireRole(user, role);
    // The Pages proxy binds the cookie to an account; always verify against
    // live provider identity and the local account before business access.
    if (req.headers["x-tando-client"] === "web" && req.headers["x-tando-account"] !== user.id)
      throw new ApiError(401, "unauthorized");
    if (identity.renewedToken) stageSessionRenewal(req, res, identity.renewedToken);
    return user;
  } catch (error) {
    // A provider renewal can precede local authorization. Never expose that
    // renewed credential to a rejected caller; revoke it at the provider
    // instead, since the original credential may no longer be usable.
    if (identity.renewedToken && error instanceof ApiError &&
        (error.status === 403 || error.status === 409 || error.code === "npp_paused")) {
      try { await neon.action("/sign-out", {}, identity.renewedToken); }
      catch { /* Preserve the original denial even if cleanup is unavailable. */ }
    }
    throw error;
  }
}
export function publicAccount(user: Account) {
  return {id: user.id, email: user.email, role: user.role,...(user.adminRole?{adminRole:user.adminRole}:{})};
}
