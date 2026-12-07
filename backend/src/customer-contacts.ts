import type {Prisma} from "@prisma/client";
import {ApiError} from "./neon-auth";
import {optionalField} from "./request-fields";
type Tx=Prisma.TransactionClient;
export async function customerContactsReady(tx:Tx){
  return (await tx.$queryRaw<{name:string}[]>`SELECT name FROM sqlite_master WHERE type='table' AND name='customer_contacts'`).length===1;
}
export function normalizeContact(value:unknown):string|null{
  if(typeof value!=="string")return null;
  const v=value.trim().replace(/[ .()-]/g,"");
  const phone=v.startsWith("+84")?"0"+v.slice(3):v;
  return /^0[0-9]{9,10}$/.test(phone)?phone:null;
}
export function zaloField(b:Record<string,unknown>){
  const raw=optionalField(b,"zalo",32);
  if(raw===undefined||raw===null)return raw;
  const phone=normalizeContact(raw);
  if(!phone)throw new ApiError(400,"invalid_phone");
  return phone;
}
export async function saveZalo(tx:Tx,customerId:string,zalo:string|null|undefined){
  if(zalo===undefined)return;
  if(!await customerContactsReady(tx))throw new ApiError(503,"direct_sales_not_ready");
  if(zalo===null)await tx.customerContact.deleteMany({where:{customerId}});
  else await tx.customerContact.upsert({where:{customerId},create:{customerId,zalo},update:{zalo}});
}
export async function zaloNumbers(tx:Tx,ids:string[]){
  if(!ids.length||!await customerContactsReady(tx))return new Map<string,string>();
  const rows=await tx.customerContact.findMany({where:{customerId:{in:[...new Set(ids)]}}});
  return new Map(rows.map(x=>[x.customerId,x.zalo]));
}
export const deliverySelect={id:true,label:true,recipient:true,phone:true,address:true,isDefault:true,
  location:{select:{latitude:true,longitude:true}}} as const;
export function deliveryLinks(addresses:Prisma.CustomerAddressGetPayload<{select:typeof deliverySelect}>[]){
  return addresses.filter(a=>a.address.trim()||a.location).map(({location,...a})=>({...a,
    latitude:location?.latitude??null,longitude:location?.longitude??null}));
}
