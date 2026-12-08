import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient} from "@prisma/client";
import {authenticatedAccount} from "./accounts";
import {assignCustomers,inviteStaff,listStaff,releaseStaffInvite,setStaffLocked} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,sessionToken} from "./neon-auth";
import {field,json,keys} from "./request-fields";
type Send=(res:ServerResponse,status:number,body:Record<string,unknown>)=>void;
export function staffRoutes(db:PrismaClient,neon:NeonAuth){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const path=req.url?.split("?")[0];
    const list=path==="/api/v1/admin/staff",invite=path==="/api/v1/admin/staff/invite",
      release=path==="/api/v1/admin/staff/invite/release",assign=path==="/api/v1/admin/staff/assign",lock=/^\/api\/v1\/admin\/staff\/([A-Za-z0-9_-]{1,100})\/lock$/.exec(path??"");
    if(!list&&!invite&&!release&&!assign&&!lock)return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);if(!token)throw new ApiError(401,"unauthorized");
    const owner=await authenticatedAccount(db,neon,token,req,res,"ADMIN");
    if(req.method!==(list?"GET":"POST"))throw new ApiError(405,"method_not_allowed");
    if(list){send(res,200,await listStaff(db,owner.id,owner));return true;}
    const b=await json(req);
    if(invite){keys(b,["email"]);await inviteStaff(db,owner.id,field(b,"email",254),new Date(Date.now()+7*86400000-1000),owner);}
    else if(release){keys(b,["email","revision"]);await releaseStaffInvite(db,owner.id,field(b,"email",254),field(b,"revision",64),owner);}
    else if(assign){
      keys(b,["customerIds","staffId"]);
      if(!Array.isArray(b.customerIds)||b.customerIds.some(x=>typeof x!=="string")||
          (b.staffId!==null&&(typeof b.staffId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(b.staffId))))throw new ApiError(400,"invalid_field");
      await assignCustomers(db,owner.id,b.customerIds as string[],b.staffId as string|null,owner);
    }else{
      keys(b,["locked","revision"]);if(typeof b.locked!=="boolean")throw new ApiError(400,"invalid_field");
      await setStaffLocked(db,owner.id,lock![1]!,b.locked,field(b,"revision",64),owner);
    }
    send(res,200,{ok:true});return true;
  };
}
