import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Prisma } from "@prisma/client";
import {publicAccount,type Account} from "./accounts";
import { ApiError } from "./neon-auth";

type Tx = Prisma.TransactionClient;
export type PriceAccess = {canViewPrice: boolean; priceAccessRevision: number};
export const pendingPrice: PriceAccess = {canViewPrice:false,priceAccessRevision:0};
const view = (row: {approved:boolean;revision:number}|null|undefined): PriceAccess =>
  row ? {canViewPrice:row.approved,priceAccessRevision:row.revision} : {...pendingPrice};

// New API can deploy before the pinned additive migration. Missing schema
// never means approval. Other database errors propagate, not fail open.
export async function hasPriceAccessSchema(tx:Tx) {
  const rows=await tx.$queryRaw<{name:string}[]>`SELECT name FROM sqlite_master WHERE type='table' AND name='customer_price_access'`;
  return rows.length===1;
}
export async function customerPriceAccess(tx:Tx,customerId:string,ready?:boolean):Promise<PriceAccess> {
  if (!(ready??await hasPriceAccessSchema(tx))) return {...pendingPrice};
  return view(await tx.customerPriceAccess.findUnique({where:{customerId},select:{approved:true,revision:true}}));
}
export async function userPriceAccess(tx:Tx,userId:string):Promise<PriceAccess> {
  if(!await hasPriceAccessSchema(tx))return {...pendingPrice};
  const customer=await tx.customer.findUnique({where:{userId},select:{id:true}});
  return customer?customerPriceAccess(tx,customer.id,true):{...pendingPrice};
}
export async function priceAccessForCustomers(tx:Tx,ids:string[],ready:boolean) {
  if(!ready||ids.length===0)return new Map<string,PriceAccess>();
  const rows=await tx.customerPriceAccess.findMany({where:{customerId:{in:ids}},select:{customerId:true,approved:true,revision:true}});
  return new Map(rows.map(row=>[row.customerId,view(row)]));
}
export async function publicSessionAccount(tx:Tx,user:Account){
  return {...publicAccount(user),
    ...(user.role==="CUSTOMER"?await userPriceAccess(tx,user.id):{})};
}
export function supportsHiddenPrices(req:IncomingMessage){
  // Capability changes only the representation, never authorization.
  return req.headers["x-tando-price-view"]==="1";
}
export function requirePriceApproval(access:PriceAccess){
  if(!access.canViewPrice)throw new ApiError(403,"price_approval_required");
}
export async function requireCustomerPrice(tx:Tx,customerId:string){
  const access=await customerPriceAccess(tx,customerId);
  requirePriceApproval(access);
  return access;
}

// Current catalog DTOs are fixed, JSON-shaped data. Remove only current price
// fields at every nesting depth, including variants, carton and home ranges.
// Descriptions may contain imported price text, so suppress them until approved.
const priceFields=new Set(["priceVnd","minPriceVnd","maxPriceVnd","priceOverrideVnd",
  "sellableMinPriceVnd","sellableMaxPriceVnd","matchedPriceVnd","unitPriceVnd","minUnitPriceVnd","maxUnitPriceVnd"]);
function hide(value:unknown):unknown{
  if(Array.isArray(value))return value.map(hide);
  if(value!==null&&typeof value==="object"){
    const result:Record<string,unknown>={};
    for(const [key,entry] of Object.entries(value)){
      if(key==="packPrices")continue;
      result[key]=priceFields.has(key)?null:key==="description"?"":hide(entry);
    }
    return result;
  }
  return value;
}
export function priceProjection(data:Record<string,unknown>,access:PriceAccess){
  return {...(access.canViewPrice?data:hide(data) as Record<string,unknown>),...access};
}

// Compare-and-set with a monotonic revision and an audit event in one write
// transaction. A stale admin screen cannot undo another admin's decision.
export async function setPriceApproval(tx:Tx,customerId:string,actorId:string,approved:boolean,expected:number){
  if(!await hasPriceAccessSchema(tx))throw new ApiError(503,"price_access_not_ready");
  const customer=await tx.customer.findFirst({where:{id:customerId,OR:[{userId:null},{user:{role:"CUSTOMER"}}]},select:{id:true}});
  if(!customer)throw new ApiError(404,"not_found");
  const old=await customerPriceAccess(tx,customerId,true);
  if(old.priceAccessRevision!==expected)throw new ApiError(409,"customer_changed");
  if(old.canViewPrice===approved)return old;
  if(expected>=2147483646)throw new ApiError(409,"customer_changed");
  const revision=expected+1;
  if(expected===0){
    try{await tx.customerPriceAccess.create({data:{customerId,approved,revision}});}
    catch(e){
      if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")throw new ApiError(409,"customer_changed");
      throw e;
    }
  }else{
    const changed=await tx.customerPriceAccess.updateMany({where:{customerId,revision:expected},data:{approved,revision}});
    if(changed.count!==1)throw new ApiError(409,"customer_changed");
  }
  const after={canViewPrice:approved,priceAccessRevision:revision};
  await tx.customerChange.create({data:{id:randomUUID(),customerId,actorId,kind:"PRICE_APPROVAL",
    requestHash:createHash("sha256").update(JSON.stringify([customerId,actorId,expected,approved])).digest("hex"),
    detailsJson:JSON.stringify({before:old,after})}});
  return after;
}
