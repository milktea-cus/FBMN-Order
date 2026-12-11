import type {PrismaClient} from "@prisma/client";
import {createApi} from "./server";

// Initial live production origin. Use the same real Prisma and HTTP stack.
// Never mount auth/business/worker/connector routes while the protected
// instance manifest is locked. The paused NPP must stay unchanged.
export function commissioningServer(db:PrismaClient,proof:Readonly<Record<string,unknown>>){
  const check=async()=>{
    const state=await db.nppAccessState.findUnique({where:{id:"local"}});
    if(!state||!state.paused||state.revision!==1||await db.user.count()!==0)
      throw Error("Initial NPP state changed");
  };
  const server=createApi(check,async(req,res,send)=>{
    if(req.method==="GET"&&req.url==="/api/v1/commissioning"){
      await check();send(res,200,{...proof});return true;
    }
    send(res,503,{error:"commissioning"});return true;
  });
  return {server,check};
}
