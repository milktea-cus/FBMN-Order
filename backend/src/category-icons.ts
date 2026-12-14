import type {Prisma} from "@prisma/client";
import {ApiError} from "./neon-auth";

type Tx=Prisma.TransactionClient;
const prefix="category-icon:";
const keyPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png)$/;
const valid=(key:unknown):key is string=>typeof key==="string"&&key.length===40&&keyPattern.test(key);
export function parseCategoryIcon(key:unknown):string|null {
  if(key!==null&&!valid(key))throw new ApiError(400,"invalid_image");
  return key;
}
function stored(row:{publishedJson:string|null;publishedRevision:number|null;revision:number}|null|undefined){
  if(!row||row.publishedRevision!==row.revision||!row.publishedJson)return null;
  try{
    const value=JSON.parse(row.publishedJson);
    return valid(value?.iconKey)?value.iconKey as string:null;
  }catch{return null;}
}
// Independent presentation records, like npp-branding. The group is the
// authoritative identity and active state; no global configuration scan.
export async function withCategoryIcons<T extends {id:string}>(tx:Tx,groups:T[]){
  const icons=groups.length?await tx.homeContent.findMany({
    where:{id:{in:groups.map(g=>prefix+g.id)}},
    select:{id:true,revision:true,publishedRevision:true,publishedJson:true},
  }):[];
  const byId=new Map(icons.map(row=>[row.id,stored(row)]));
  return groups.map(group=>({...group,iconKey:byId.get(prefix+group.id)??null}));
}
export async function setCategoryIcon(tx:Tx,groupId:string,key:string|null,expected:string|null){
  const id=prefix+groupId;
  const row=await tx.homeContent.findUnique({where:{id}});
  if(stored(row)!==expected)throw new ApiError(409,"category_icon_changed");
  if(key===expected)return;
  if(key===null){
    await tx.homeContent.deleteMany({where:{id}});
    return;
  }
  const revision=(row?.revision??0)+1;
  const json=JSON.stringify({iconKey:key});
  const data={revision,draftJson:json,publishedJson:json,publishedRevision:revision};
  await tx.homeContent.upsert({where:{id},create:{id,...data},update:data});
}
