import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient} from "@prisma/client";
import {authenticatedAccount} from "./accounts";
import {assertCurrentAdmin,assertNppRunning,requireOwner} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,native,sessionToken} from "./neon-auth";
import {getCustomerInvitation,type ConnectorConfig} from "./control-connector";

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
    const actor=await authenticatedAccount(db,neon,token,req,res,"ADMIN");
    const check=()=>db.$transaction(async tx=>{
      await requireOwner(tx,actor.id);
      await assertCurrentAdmin(tx,actor);
      await assertNppRunning(tx);
    });
    await check();
    if(!control)throw new ApiError(503,"npp_route_unavailable");
    let invite:Awaited<ReturnType<typeof getCustomerInvitation>>;
    try{invite=await getCustomerInvitation(db,control,actor.id,transport);}
    catch{throw new ApiError(503,"npp_route_unavailable");}
    // Recheck local grant/session and pause if either changed during the network call.
    await check();
    send(res,200,{invite});return true;
  };
}
