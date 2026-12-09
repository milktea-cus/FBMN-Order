import {createHash} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import type {Prisma,PrismaClient} from "@prisma/client";
import { authenticatedAccount, directSalesReady } from "./accounts";
import {assertCurrentAdmin,assertNppRunning,ownerEmailReserved} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,sessionToken} from "./neon-auth";
import {field,json,keys,optionalField} from "./request-fields";
import {zaloField,zaloNumbers,saveZalo} from "./customer-contacts";
type Tx=Prisma.TransactionClient;
type Send=(res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const conflict=(code="customer_conflict"):never=>{throw new ApiError(409,code);};
const select={id:true,code:true,userId:true,name:true,storeName:true,phone:true,notes:true,updatedAt:true} as const;
async function profile(tx:Tx,id:string){
  const c=await tx.customer.findUnique({where:{id},select:{...select,addresses:{orderBy:[{isDefault:"desc"},{id:"asc"}],
    select:{id:true,label:true,recipient:true,phone:true,address:true,isDefault:true}}}});
  if(!c)throw new ApiError(404,"not_found");
  return {...c,zalo:(await zaloNumbers(tx,[id])).get(id)??null};
}
export function manualCustomerRoutes(db:PrismaClient,neon:NeonAuth){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const create=route==="/api/v1/admin/customers/create";
    const match=/^\/api\/v1\/admin\/customers\/([A-Za-z0-9_-]{1,100})\/(edit|activation)$/.exec(route);
    if(!create&&!match)return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);if(!token)throw new ApiError(401,"unauthorized");
    const actor=await authenticatedAccount(db, neon, token, req, res, "ADMIN");
    if(req.method!=="POST"){res.setHeader("Allow","POST");throw new ApiError(405,"method_not_allowed");}
    const b=await json(req);
    const action=create?"CREATE":match![2]==="edit"?"EDIT":"ACTIVATION";
    keys(b,action==="ACTIVATION"?["operationId","email"]:action==="EDIT"?
      ["operationId","revision","name","storeName","phone","notes","address","zalo"]:["operationId","name","storeName","phone","notes","address","zalo"]);
    const operationId=field(b,"operationId",36,36);
    if(!uuid.test(operationId))throw new ApiError(400,"invalid_field");
    const customerId=create?operationId:match![1]!;
    const email=action==="ACTIVATION"?optionalField(b,"email",254)?.toLowerCase()??null:null;
    if(action==="ACTIVATION"&&(b.email===undefined||(email!==null&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))))throw new ApiError(400,"invalid_email");
    const data=action==="ACTIVATION"?null:{name:field(b,"name",120),storeName:optionalField(b,"storeName",120)??null,
      phone:optionalField(b,"phone",32)??null,notes:optionalField(b,"notes",1000)??null};
    const address=action==="ACTIVATION"?null:optionalField(b,"address",500)??null;
    const zalo=action==="ACTIVATION"?undefined:zaloField(b);
    const revision=action==="EDIT"?field(b,"revision",30):null;
    const hash=createHash("sha256").update(JSON.stringify([actor.id,action,customerId,email,data,address,revision,zalo])).digest("hex");
    async function replay(tx:Tx){
      await assertNppRunning(tx);
      await assertCurrentAdmin(tx,actor);
      const old=await tx.customerChange.findUnique({where:{id:operationId}});
      if(!old)return null;
      if(old.customerId!==customerId||old.actorId!==actor.id||old.requestHash!==hash)return conflict();
      return profile(tx,customerId);
    }
    if(!await directSalesReady(db))throw new ApiError(503,"direct_sales_not_ready");
    try{
      const customer=await db.$transaction(async tx=>{
        const previous=await replay(tx);if(previous)return previous;
        let before:unknown=null;
        if(action==="CREATE"){
          if(!data)throw new Error("Missing data");
          await tx.customer.create({data:{id:customerId,...data}});
        }else{
          const old=await profile(tx,customerId);
          if(old.userId!==null||old.code!==null)return conflict("customer_already_linked");
          before=old;
          if(action==="EDIT"){
            if(!data||old.updatedAt.toISOString()!==revision)return conflict("customer_changed");
            await tx.customer.update({where:{id:customerId},data});
          }else{
            const pending=await tx.customerActivation.findUnique({where:{customerId}});
            before={email:pending?.email??null};
            if(email===null)await tx.customerActivation.deleteMany({where:{customerId}});
            else{
              if(await tx.user.findUnique({where:{email}})||await tx.staffInvitation.findFirst({where:{email,expiresAt:{gt:new Date()}}})||
                 await ownerEmailReserved(tx,email))return conflict("email_in_use");
              const reserved=await tx.customerActivation.findUnique({where:{email}});
              if(reserved&&reserved.customerId!==customerId)return conflict("email_in_use");
              const entry={email,actorId:actor.id,expiresAt:new Date(Date.now()+7*86400000)};
              await tx.customerActivation.upsert({where:{customerId},create:{customerId,...entry},update:entry});
            }
          }
        }
        if(data&&b.address!==undefined){
          const old=await tx.customerAddress.findFirst({where:{customerId,isDefault:true},orderBy:{id:"asc"}});
          if(address===null){if(old)await tx.customerAddress.delete({where:{id:old.id}});}
          else{
            const fields={label:"Địa chỉ chính",recipient:data.name,phone:data.phone??"",address,isDefault:true};
            if(old){
              if(old.address!==address)await tx.addressLocation.deleteMany({where:{addressId:old.id}});
              await tx.customerAddress.update({where:{id:old.id},data:fields});
            }else await tx.customerAddress.create({data:{customerId,...fields}});
          }
        }
        await saveZalo(tx,customerId,zalo);
        const current=await profile(tx,customerId);
        await tx.customerChange.create({data:{id:operationId,customerId,actorId:actor.id,kind:action,requestHash:hash,
          detailsJson:JSON.stringify({before,after:action==="ACTIVATION"?{email}:current})}});
        return current;
      },{timeout:15000});
      send(res,200,{customer});
    }catch(e){
      const committed=await db.$transaction(tx=>replay(tx));if(committed){send(res,200,{customer:committed});return true;}
      if(typeof e==="object"&&e!==null&&"code" in e&&e.code==="P2002")return conflict("customer_conflict");
      throw e;
    }
    return true;
  };
}
