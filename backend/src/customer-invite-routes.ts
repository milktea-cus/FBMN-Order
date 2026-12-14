import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient} from "@prisma/client";
import {authenticatedAccount} from "./accounts";
import {assertCurrentAdmin,assertNppRunning} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,native,sessionToken} from "./neon-auth";
import {getCustomerInvitation,type ConnectorConfig} from "./control-connector";
import {invitationStoreReady,readLocalCustomerInvitation} from "./customer-invitation-store";

type Send=(res:ServerResponse,status:number,body:Record<string,unknown>)=>void;
export function customerInviteRoutes(db:PrismaClient,neon:NeonAuth,control?:ConnectorConfig,transport:typeof fetch=fetch){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const path="/api/v1/admin/customer-invite";
    if(req.url?.split("?")[0]!==path)return false;
    if(req.url!==path)throw new ApiError(400,"invalid_field");
    if(req.method!=="GET")throw new ApiError(405,"method_not_allowed");
    checkOrigin(req,neon.config.origin);
    if(!native(req))throw new ApiError(403,"forbidden");
    const token=sessionToken(req);
    if(!token)throw new ApiError(401,"unauthorized");
    const actor=await authenticatedAccount(db,neon,token,req,res,"ADMIN_CHANNEL");
    if(!control||typeof control.inventory.displayName!=="string")throw new ApiError(503,"npp_route_unavailable");
    const nppName=control.inventory.displayName;
    const check=()=>db.$transaction(async tx=>{
      await assertCurrentAdmin(tx,actor);
      await assertNppRunning(tx);
      // Staff read the same public NPP invitation, never an Owner credential.
      // Derive the active Owner from this instance, not from request input.
      const owner=await tx.adminGrant.findUnique({where:{ownerSlot:"OWNER"},include:{user:true}});
      if(actor.adminRole==="OWNER"&&owner?.userId!==actor.id)throw new ApiError(403,"account_unavailable");
      if(!owner||owner.role!=="OWNER"||!owner.user.active||owner.user.role!=="ADMIN")return null;
      return {id:owner.userId,revision:owner.lockRevision};
    });
    const localResult=await db.$transaction(async tx=>{
      if(!await invitationStoreReady(tx))return null;
      await assertCurrentAdmin(tx,actor);
      await assertNppRunning(tx);
      return {invite:await readLocalCustomerInvitation(tx,control.instanceId)};
    });
    if(localResult){send(res,200,{...localResult,nppName});return true;}
    // Pre-migration artifact compatibility only. After the additive DDL,
    // even a missing/denied snapshot never triggers a synchronous Control call.
    const owner=await check();
    if(!owner){send(res,200,{invite:null,nppName});return true;}
    let invite:Awaited<ReturnType<typeof getCustomerInvitation>>;
    try{invite=await getCustomerInvitation(db,control,owner.id,transport);}
    catch{throw new ApiError(503,"npp_route_unavailable");}
    // Deny a revoked staff/session or pause. Never expose a response from
    // a superseded Owner, even if the caller remains an active employee.
    const current=await check();
    if(!current||current.id!==owner.id||current.revision!==owner.revision)invite=null;
    send(res,200,{invite,nppName});return true;
  };
}
