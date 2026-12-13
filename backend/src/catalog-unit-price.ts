import {Prisma} from "@prisma/client";
import {ApiError} from "./neon-auth";
type Tx=Prisma.TransactionClient;

// The live release starts on the exact previous schema before adding this
// column. Never let the generated client select a not-yet-existing field.
// The flag defaults to true until migration; a requested preference change
// is refused rather than silently discarded.
export async function hasUnitPriceSchema(tx:Tx){
  const columns=await tx.$queryRaw<{name:string}[]>`PRAGMA table_info("products")`;
  return columns.some(c=>c.name==="showUnitPrice");
}
export async function unitPriceVisibility(tx:Tx,ids:string[]){
  const result=new Map<string,boolean>();
  if(!ids.length)return result;
  if(!await hasUnitPriceSchema(tx))return new Map(ids.map(id=>[id,true] as const));
  const rows=await tx.$queryRaw<{id:string;enabled:bigint|number}[]>(Prisma.sql`
    SELECT id,CAST("showUnitPrice" AS INTEGER) AS enabled FROM "products" WHERE id IN (${Prisma.join(ids)})
  `);
  for(const row of rows)result.set(row.id,Number(row.enabled)===1);
  return result;
}
export async function setUnitPriceVisibility(tx:Tx,id:string,value:boolean,expected?:boolean){
  if(!await hasUnitPriceSchema(tx)){
    if(value&&expected===undefined)return;
    throw new ApiError(503,"catalog_price_setting_not_ready");
  }
  const changed=expected===undefined
    ?await tx.$executeRaw`UPDATE "products" SET "showUnitPrice"=${value?1:0} WHERE id=${id}`
    :await tx.$executeRaw`UPDATE "products" SET "showUnitPrice"=${value?1:0} WHERE id=${id} AND "showUnitPrice"=${expected?1:0}`;
  if(changed!==1)throw new ApiError(409,"product_changed");
}
