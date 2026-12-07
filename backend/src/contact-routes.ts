import type { IncomingMessage, ServerResponse } from "node:http";
import type { PrismaClient } from "@prisma/client";
import { authenticatedAccount } from "./accounts";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { json, keys, field } from "./request-fields";

type Send = (res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
export function contactRoutes(db:PrismaClient,neon:NeonAuth){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0];
    const admin=route==="/api/v1/admin/settings/contact";
    if(!admin&&route!=="/api/v1/me/contact") return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token) throw new ApiError(401,"unauthorized");
    await authenticatedAccount(db, neon, token, req, res, admin?"ADMIN":"CUSTOMER");
    if(req.method==="GET"){
      const contact=await db.salesContact.findUnique({where:{id:"sales"}});
      send(res,200,{phone:contact?.phone??""});
    }else if(admin&&req.method==="PUT"){
      const b=await json(req);keys(b,["phone"]);
      const value=field(b,"phone",20,0);
      const phone=value.startsWith("+84")?"0"+value.slice(3):value;
      if(phone!==""&&!/^0[0-9]{9,10}$/.test(phone)) throw new ApiError(400,"invalid_phone");
      await db.salesContact.upsert({where:{id:"sales"},create:{id:"sales",phone},update:{phone}});
      send(res,200,{phone});
    }else throw new ApiError(405,"method_not_allowed");
    return true;
  };
}
