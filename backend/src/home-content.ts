import { ApiError } from "./neon-auth";
import { field, keys } from "./request-fields";

export const homeKinds = ["hero","promotions","featuredProducts","featuredCategories","popup"] as const;
type HomeKind = typeof homeKinds[number];
type Action = {type:"none"} | {type:"product"|"category"|"promotion",targetId:string};
type Schedule = {enabled:boolean,startAt:string|null,endAt:string|null};
type Banner = Schedule & {id:string,title:string,imageKey:string,action:Action};
type Promotion = Schedule & {id:string,title:string,imageKey:string,album:string[],description:string};
type Popup = Schedule & {id:string,title:string,imageKey:string|null,description:string,buttonLabel:string,action:Action,cooldownSeconds:number};
export type HomeContent = {
  blocks:{kind:HomeKind,enabled:boolean}[];
  heroSlideSeconds:number;
  popupSlideSeconds:number;
  banners:Banner[];
  promotions:Promotion[];
  popups:Popup[];
  featuredProductIds:string[];
  featuredCategoryIds:string[];
};

export function emptyHome():HomeContent {
  return {blocks:homeKinds.map(kind=>({kind,enabled:false})),heroSlideSeconds:5,popupSlideSeconds:5,
    banners:[],promotions:[],popups:[],featuredProductIds:[],featuredCategoryIds:[]};
}
const invalid=():never=>{throw new ApiError(400,"invalid_home_content");};
const record=(value:unknown):Record<string,unknown>=>{
  if(!value||typeof value!=="object"||Array.isArray(value))return invalid();
  return value as Record<string,unknown>;
};
function boolean(value:unknown):boolean {
  if(typeof value!=="boolean")return invalid();
  return value;
}
export function homeInteger(value:unknown,min:number,max:number):number {
  if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max)return invalid();
  return value;
}
export function homeId(value:unknown):string {
  if(typeof value!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(value))return invalid();
  return value;
}
function array<T>(raw:unknown,max:number,parse:(item:unknown)=>T):T[]{
  if(!Array.isArray(raw)||raw.length>max)return invalid();
  return raw.map(parse);
}
function unique<T>(values:T[],identity:(v:T)=>string):T[]{
  if(new Set(values.map(identity)).size!==values.length)return invalid();
  return values;
}
const imagePattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const popupImagePattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/;
function image(value:unknown,popup=false):string{
  if(typeof value!=="string"||value.length!==40||(!imagePattern.test(value)&&!(popup&&popupImagePattern.test(value))))return invalid();
  return value;
}
function instant(value:unknown):string|null{
  if(value===null)return null;
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return invalid();
  const millis=Date.parse(value);
  if(!Number.isFinite(millis))return invalid();
  const canonical=new Date(millis).toISOString();
  if(canonical!==(value.includes(".")?value:value.replace("Z",".000Z")))return invalid();
  return canonical;
}
function schedule(b:Record<string,unknown>):Schedule{
  const startAt=instant(b.startAt),endAt=instant(b.endAt);
  if(startAt!==null&&endAt!==null&&startAt>=endAt)return invalid();
  return {enabled:boolean(b.enabled),startAt,endAt};
}
function action(raw:unknown):Action{
  const b=record(raw);
  if(b.type==="none"){keys(b,["type"]);return {type:"none"};}
  keys(b,["type","targetId"]);
  if(b.type!=="product"&&b.type!=="category"&&b.type!=="promotion")return invalid();
  return {type:b.type,targetId:homeId(b.targetId)};
}
export function parseHome(raw:unknown):HomeContent{
  const b=record(raw);
  keys(b,["blocks","heroSlideSeconds","popupSlideSeconds","banners","promotions","popups","featuredProductIds","featuredCategoryIds"]);
  const blocks=unique(array(b.blocks,homeKinds.length,value=>{
    const x=record(value);keys(x,["kind","enabled"]);
    if(typeof x.kind!=="string"||!homeKinds.includes(x.kind as HomeKind))return invalid();
    return {kind:x.kind as HomeKind,enabled:boolean(x.enabled)};
  }),v=>v.kind);
  if(blocks.length!==homeKinds.length)return invalid();
  const banners=unique(array(b.banners,12,value=>{
    const x=record(value);keys(x,["id","title","imageKey","action","enabled","startAt","endAt"]);
    return {...schedule(x),id:homeId(x.id),title:field(x,"title",120,0),imageKey:image(x.imageKey),action:action(x.action)};
  }),v=>v.id);
  const promotions=unique(array(b.promotions,20,value=>{
    const x=record(value);keys(x,["id","title","imageKey","album","description","enabled","startAt","endAt"]);
    return {...schedule(x),id:homeId(x.id),title:field(x,"title",120),imageKey:image(x.imageKey),
      album:unique(array(x.album,10,value=>image(value)),v=>v),description:field(x,"description",4000)};
  }),v=>v.id);
  const popups=unique(array(b.popups,8,value=>{
    const x=record(value);keys(x,["id","title","imageKey","description","buttonLabel","action","cooldownSeconds","enabled","startAt","endAt"]);
    const a=action(x.action),buttonLabel=field(x,"buttonLabel",80,0);
    if((a.type==="none")!==(!buttonLabel))return invalid();
    const imageKey=x.imageKey===null?null:image(x.imageKey,true);
    const description=field(x,"description",2000,0);
    if(!imageKey&&!description)return invalid();
    return {...schedule(x),id:homeId(x.id),title:field(x,"title",120),imageKey,description,buttonLabel,action:a,
      cooldownSeconds:homeInteger(x.cooldownSeconds,60,30*86400)};
  }),v=>v.id);
  const featuredProductIds=unique(array(b.featuredProductIds,30,homeId),v=>v);
  const featuredCategoryIds=unique(array(b.featuredCategoryIds,30,homeId),v=>v);
  const promotionIds=new Set(promotions.map(p=>p.id));
  for(const item of [...banners,...popups]){
    if(item.action.type==="promotion"&&!promotionIds.has(item.action.targetId))return invalid();
  }
  return {blocks,heroSlideSeconds:homeInteger(b.heroSlideSeconds,2,60),
    popupSlideSeconds:b.popupSlideSeconds===undefined?5:homeInteger(b.popupSlideSeconds,2,60),
    banners,promotions,popups,featuredProductIds,featuredCategoryIds};
}
export function activeAt(item:Schedule,now:number):boolean{
  return item.enabled&&(item.startAt===null||Date.parse(item.startAt)<=now)&&(item.endAt===null||now<Date.parse(item.endAt));
}
export function enabledBlock(content:HomeContent,kind:HomeKind){
  return content.blocks.some(b=>b.kind===kind&&b.enabled);
}
export function catalogIds(content:HomeContent){
  const products=new Set(content.featuredProductIds),categories=new Set(content.featuredCategoryIds);
  for(const {action:a} of [...content.banners,...content.popups]){
    if(a.type==="product")products.add(a.targetId);
    if(a.type==="category")categories.add(a.targetId);
  }
  return {products:[...products],categories:[...categories]};
}
export function homeImages(content:HomeContent){
  return [...new Set([...content.banners.map(x=>x.imageKey),
    ...content.promotions.flatMap(x=>[x.imageKey,...x.album]),...content.popups.flatMap(x=>x.imageKey?[x.imageKey]:[])])];
}
export function visibleAction(action:Action,products:ReadonlySet<string>,categories:ReadonlySet<string>,promotions:ReadonlySet<string>):Action{
  if(action.type==="none")return action;
  const allowed=action.type==="product"?products:action.type==="category"?categories:promotions;
  return allowed.has(action.targetId)?action:{type:"none"};
}
