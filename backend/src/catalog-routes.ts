import { createHash } from "node:crypto";
import { parseImageOrigin } from "./config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Prisma, type PrismaClient, type ProductLine } from "@prisma/client";
import { authenticatedAccount, type Account } from "./accounts";
import { priceProjection, requirePriceApproval, supportsHiddenPrices, userPriceAccess } from "./price-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { json, keys, field, optionalField } from "./request-fields";
import {retailAllowed,allowedPackUnit,maxSalePrice} from "./sale-policy";
import {unitPriceVisibility,setUnitPriceVisibility} from "./catalog-unit-price";
import {assertCurrentAdmin,assertNppRunning,requireOwner} from "./admin-access";
import {parseCategoryIcon,setCategoryIcon,withCategoryIcons} from "./category-icons";
import {assertLegacyProductEdit,listPacks,stagePack,editPack,discardPack,hasPackSchema,catalogPacks,groupedSearchPageIds,loadPackLinks,packImage} from "./product-packs";

type Send = (res: ServerResponse, status: number, data: Record<string, unknown>) => void;
const idPattern = /^[A-Za-z0-9_-]{1,100}$/;
const skuPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Match SQLite's ASCII UPPER/TRIM semantics for legacy collision detection.
// Only newly assigned SKUs must obey the current ASCII format.
function canonicalSku(value:string) {
  return value.replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,"")
    .replace(/[a-z]/g,c=>c.toUpperCase());
}
const imagePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const popupImagePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/;
function imageKey(body:Record<string,unknown>) {
  if(body.imageKey===undefined || body.imageKey===null) return body.imageKey as undefined|null;
  if(typeof body.imageKey!=="string" || body.imageKey.length!==40 || !imagePattern.test(body.imageKey)) throw new ApiError(400,"invalid_image");
  return body.imageKey;
}
function publicImage(key:string|null) { return key && key.length===40 && imagePattern.test(key) ? key : null; }
export async function verifyImages(keys: (string|null|undefined)[], configuredOrigin?:string) {
  const unique=[...new Set(keys.filter((v):v is string=>typeof v==="string"))];
  if(unique.some(key=>key.length!==40 || (!imagePattern.test(key)&&!popupImagePattern.test(key))))
    throw new ApiError(400,"invalid_image");
  if(!unique.length) return;
  const imageOrigin=parseImageOrigin(configuredOrigin);
  if(!imageOrigin) throw new ApiError(503,"image_unavailable");
  // No arbitrary hosts, redirects or credentials. Existing images are immutable.
  for(let i=0;i<unique.length;i+=8){
    // Each bounded batch gets a fresh deadline, including large homepage publications.
    const signal=AbortSignal.timeout(8000);
    const found=await Promise.all(unique.slice(i,i+8).map(async key=>{
      const type=key.endsWith('.png')?'image/png':'image/jpeg';
      try {
        const r=await fetch(imageOrigin+"/v1/images/"+key,{method:"HEAD",redirect:"manual",signal});
        return r.status===200 && r.headers.get("content-type")===type;
      } catch { throw new ApiError(503,"image_unavailable"); }
    }));
    if(found.some(v=>!v)) throw new ApiError(400,"invalid_image");
  }
}
export const groupSelect = {id:true,name:true,code:true,line:true,active:true,sortOrder:true} as const;
const includes = {details:true,variants:{orderBy:[{sortOrder:"asc"},{id:"asc"}]},group:{select:groupSelect}} satisfies Prisma.ProductInclude;
type Item = Prisma.ProductGetPayload<{include:typeof includes}>;
export const summarySelect={id:true,groupId:true,sku:true,name:true,unit:true,active:true,imageKey:true,priceVnd:true,
  retailEnabled:true,group:{select:{name:true,code:true,line:true,active:true}},variants:{select:{active:true,priceVnd:true}}} satisfies Prisma.ProductSelect;
type SummaryItem=Prisma.ProductGetPayload<{select:typeof summarySelect}>;
const searchIndexSelect={...summarySelect,
  variants:{select:{id:true,active:true,priceVnd:true,sku:true,value1:true,value2:true,imageKey:true},
    orderBy:{id:"asc"}}} satisfies Prisma.ProductSelect;
const searchIndexPageSize=100;
// Keep every response below the mobile transport's 256 KiB byte limit.
const searchIndexBudget=200*1024;
function integer(value: unknown, min:number,max:number) {
  if (typeof value!=="number" || !Number.isSafeInteger(value) || value<min || value>max)
    throw new ApiError(400,"invalid_field");
  return value;
}
function sku(body:Record<string,unknown>) {
  const value=field(body,"sku",64);
  if(!skuPattern.test(value)) throw new ApiError(400,"invalid_sku");
  return canonicalSku(value);
}
function id(body:Record<string,unknown>,key:string) {
  const value=field(body,key,100);
  if(!idPattern.test(value)) throw new ApiError(400,"invalid_field");
  return value;
}
function active(body:Record<string,unknown>) {
  if(typeof body.active!=="boolean") throw new ApiError(400,"invalid_field");
  return body.active;
}
function record(value:unknown):Record<string,unknown> {
  if(!value || typeof value!=="object" || Array.isArray(value)) throw new ApiError(400,"invalid_field");
  return value as Record<string,unknown>;
}
function price(value:unknown) { return BigInt(integer(value,0,1_000_000_000_000)); }
function parseLine(value:unknown):ProductLine {
  if(value!=="NOTEBOOK"&&value!=="STATIONERY")throw new ApiError(400,"invalid_group_line");
  return value;
}
function groupCode(body:Record<string,unknown>){
  const code=field(body,"code",32).toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(code))throw new ApiError(400,"invalid_group_code");
  return code;
}
function gallery(body:Record<string,unknown>){
  if(body.galleryKeys===undefined)return undefined;
  if(!Array.isArray(body.galleryKeys)||body.galleryKeys.length>12)throw new ApiError(400,"invalid_image");
  const result=body.galleryKeys.map(key=>{
    if(typeof key!=="string"||!publicImage(key))throw new ApiError(400,"invalid_image");
    return key;
  });
  if(new Set(result).size!==result.length)throw new ApiError(400,"invalid_image");
  return result;
}
function galleryView(json:string){
  try{const keys:unknown=JSON.parse(json);return Array.isArray(keys)?keys.filter((k):k is string=>typeof k==="string"&&!!publicImage(k)).slice(0,12):[];}
  catch{return [];}
}
function variantRetail(product:SummaryItem,v:{active:boolean;priceVnd:bigint|null}){
  return product.active&&product.group.active&&v.active&&retailAllowed(product,v.priceVnd??product.priceVnd);
}
// Reference prices are presentation-only. Never change the purchasable SKU/unit.
function visibleUnitPrice(product:SummaryItem,showUnitPrice:boolean,variant?:{active:boolean;priceVnd:bigint|null}){
  const price=variant?.priceVnd??product.priceVnd;
  return product.active&&product.group.active&&(!variant||variant.active)&&
    (retailAllowed(product,price)||(showUnitPrice&&price>0n&&price<=maxSalePrice));
}
export function presentSummary(product:SummaryItem,admin:boolean,showUnitPrice=true) {
  const active=product.active&&product.group.active;
  const retailPrices=product.variants.length?product.variants.filter(v=>variantRetail(product,v)).map(v=>v.priceVnd??product.priceVnd):
    active&&retailAllowed(product,product.priceVnd)?[product.priceVnd]:[];
  const prices=admin?(product.variants.length?product.variants.map(v=>v.priceVnd??product.priceVnd):[product.priceVnd]):retailPrices;
  const unitPrices=admin?prices:product.variants.length
    ?product.variants.filter(v=>visibleUnitPrice(product,showUnitPrice,v)).map(v=>v.priceVnd??product.priceVnd)
    :visibleUnitPrice(product,showUnitPrice)?[product.priceVnd]:[];
  const minUnit=unitPrices.length?Number(unitPrices.reduce((a,b)=>a<b?a:b)):null;
  const maxUnit=unitPrices.length?Number(unitPrices.reduce((a,b)=>a>b?a:b)):null;
  const min=prices.length?prices.reduce((a,b)=>a<b?a:b):null;
  const max=prices.length?prices.reduce((a,b)=>a>b?a:b):null;
  return {id:product.id,groupId:product.groupId,groupName:product.group.name,groupCode:product.group.code,productLine:product.group.line,
    sku:product.sku,name:product.name,unit:product.unit,active:product.active,imageKey:publicImage(product.imageKey),
    retailEnabled:product.retailEnabled,showUnitPrice,retailOrderable:retailPrices.length>0,
    minUnitPriceVnd:minUnit,maxUnitPriceVnd:maxUnit,
    unitPriceVnd:admin||(!product.variants.length&&visibleUnitPrice(product,showUnitPrice))?Number(product.priceVnd):null,
    priceVnd:admin||retailPrices.length?Number(product.priceVnd):null,minPriceVnd:min===null?null:Number(min),maxPriceVnd:max===null?null:Number(max),
    hasVariants:product.variants.length>0};
}
// Guard prices AND selling state so a stale combined save cannot reopen
// a product or theme that another admin has stopped. Legacy product-only
// edits may omit the token; reference visibility and bundled packs require it.
function priceRevision(product:Item,showUnitPrice:boolean){
  return createHash("sha256").update(JSON.stringify([product.id,product.priceVnd.toString(),showUnitPrice,
    product.active,product.retailEnabled,product.groupId,product.unit,
    [...product.variants].sort((a,b)=>a.id.localeCompare(b.id)).map(v=>[v.id,v.priceVnd?.toString()??null,v.active])
  ])).digest("hex");
}
function present(product:Item,admin:boolean,detail:boolean,showUnitPrice=true) {
  const variants=admin?product.variants:product.variants.filter(v=>v.active);
  return {...presentSummary(product,admin,showUnitPrice),
    ...(admin&&detail?{priceRevision:priceRevision(product,showUnitPrice)}:{}),
    ...(detail?{groupActive:product.group.active,galleryKeys:galleryView(product.galleryJson),description:product.details?.description??"",optionName1:product.details?.optionName1??null,
      optionName2:product.details?.optionName2??null,variants:variants.map(v=>({
        id:v.id,sku:v.sku,value1:v.value1,value2:v.value2,active:v.active,sortOrder:v.sortOrder,imageKey:publicImage(v.imageKey),galleryKeys:galleryView(v.galleryJson),
        retailOrderable:variantRetail(product,v),
        unitPriceVnd:admin||visibleUnitPrice(product,showUnitPrice,v)?Number(v.priceVnd??product.priceVnd):null,
        priceOverrideVnd:(admin||variantRetail(product,v))&&v.priceVnd!==null?Number(v.priceVnd):null,
        priceVnd:admin||variantRetail(product,v)?Number(v.priceVnd??product.priceVnd):null,
      }))}:{})};
}
export const visible:Prisma.ProductWhereInput={active:true,group:{active:true},OR:[{variants:{none:{}}},{variants:{some:{active:true}}}]};
export function retailVisible(schema:boolean):Prisma.ProductWhereInput{
  return schema?{AND:[visible,{cartonPack:{is:null}}]}:visible;
}
type CatalogPack=Awaited<ReturnType<typeof catalogPacks>> extends Map<string,infer P>?P:never;
export function withCatalogPacks<T extends {id:string;retailOrderable:boolean;minPriceVnd:number|null;maxPriceVnd:number|null}>(p:T,packs:Map<string,CatalogPack>,admin=false){
  const list=packs.get(p.id)??[];
  const sellableAvailable=p.retailOrderable||list.length>0;
  return {...p,sellableAvailable,...(list.length?{packs:list}:{}),
    ...(!admin&&!p.retailOrderable&&list.length?{minPriceVnd:Math.min(...list.map(x=>x.priceVnd)),maxPriceVnd:Math.max(...list.map(x=>x.priceVnd))}:{})};
}

// Explicit changes share the product transaction. Omitted changes preserve
// existing pack identities, prices and activation.
function parsePackChanges(raw:unknown){
  if(raw===undefined)return [];
  if(!Array.isArray(raw)||raw.length>200)throw new ApiError(400,"invalid_field");
  const seen=new Set<string>();
  return raw.map(value=>{
    const p=record(value);
    if(p.kind==="create"){
      keys(p,["kind","sku","baseVariantSku","unit","priceVnd","unitsPerCarton","active"]);
      const code=sku(p),key="sku:"+code;
      if(seen.has(key))throw new ApiError(400,"duplicate_sku");
      seen.add(key);
      const baseVariantSku=p.baseVariantSku===null?null:canonicalSku(field(p,"baseVariantSku",65536,0,false));
      const priceVnd=integer(p.priceVnd,0,1_000_000_000_000),isActive=active(p);
      if(isActive&&priceVnd===0)throw new ApiError(400,"pack_price_required");
      return {kind:"create" as const,sku:code,baseVariantSku,unit:field(p,"unit",40),
        priceVnd,unitsPerCarton:integer(p.unitsPerCarton,1,1_000_000),active:isActive};
    }
    const productId=id(p,"productId"),key="id:"+productId;
    if(seen.has(key))throw new ApiError(400,"invalid_field");
    seen.add(key);
    const expectedPriceVnd=integer(p.expectedPriceVnd,0,1_000_000_000_000);
    if(p.kind==="discard"){
      keys(p,["kind","productId","expectedPriceVnd"]);
      return {kind:"discard" as const,productId,expectedPriceVnd};
    }
    if(p.kind!=="edit")throw new ApiError(400,"invalid_field");
    keys(p,["kind","productId","expectedPriceVnd","priceVnd","active","expectedActive","unitsPerCarton","expectedUnitsPerCarton"]);
    return {kind:"edit" as const,productId,expectedPriceVnd,priceVnd:integer(p.priceVnd,0,1_000_000_000_000),
      active:active(p),expectedActive:active({active:p.expectedActive}),
      unitsPerCarton:integer(p.unitsPerCarton,1,1_000_000),expectedUnitsPerCarton:integer(p.expectedUnitsPerCarton,1,1_000_000)};
  });
}

function parseProduct(body:Record<string,unknown>, editing:boolean) {
  keys(body,["groupId","sku","name","unit","priceVnd","active","description","optionName1","optionName2","variants","imageKey","galleryKeys","retailEnabled","showUnitPrice","expectedShowUnitPrice","expectedPriceRevision","packChanges"]);
  const optionName1=optionalField(body,"optionName1",40)??null;
  const optionName2=optionalField(body,"optionName2",40)??null;
  if(optionName2 && (!optionName1 || optionName1===optionName2)) throw new ApiError(400,"invalid_field");
  if(!Array.isArray(body.variants)||body.variants.length>40 ||
      (!!optionName1)!==(body.variants.length>0)) throw new ApiError(400,"invalid_variants");
  const variants=body.variants.map((raw,index)=>{
    const v=record(raw);
    keys(v,["id","sku","value1","value2","priceOverrideVnd","active","imageKey","galleryKeys"]);
    const value1=field(v,"value1",60);
    const value2=optionName2?field(v,"value2",60):field(v,"value2",60,0);
    if(!optionName2 && value2) throw new ApiError(400,"invalid_variants");
    return {id:v.id===undefined?undefined:id(v,"id"),sku:v.id===undefined?sku(v):field(v,"sku",65536,0,false),value1,value2,active:active(v),
      sortOrder:index,imageKey:imageKey(v),galleryKeys:gallery(v),priceVnd:v.priceOverrideVnd===null?null:price(v.priceOverrideVnd)};
  });
  // The original schema allowed arbitrary SKU spelling. Updates must echo
  // the exact stored string, not pass it through the new-SKU normalizer.
  if(body.retailEnabled!==undefined&&typeof body.retailEnabled!=="boolean")throw new ApiError(400,"invalid_field");
  if(body.showUnitPrice!==undefined&&typeof body.showUnitPrice!=="boolean")throw new ApiError(400,"invalid_field");
  if(body.expectedPriceRevision!==undefined&&(!editing||typeof body.expectedPriceRevision!=="string"||!/^[a-f0-9]{64}$/.test(body.expectedPriceRevision)))
    throw new ApiError(400,"invalid_field");
  if(editing&&body.showUnitPrice!==undefined){
    if(typeof body.expectedShowUnitPrice!=="boolean"||body.expectedPriceRevision===undefined)throw new ApiError(400,"invalid_field");
  }else if(body.expectedShowUnitPrice!==undefined)throw new ApiError(400,"invalid_field");
  const product={groupId:id(body,"groupId"),sku:editing?field(body,"sku",65536,0,false):sku(body),name:field(body,"name",160),
    unit:field(body,"unit",40),priceVnd:price(body.priceVnd),active:active(body),imageKey:imageKey(body),retailEnabled:body.retailEnabled as boolean|undefined};
  const all=[product.sku,...variants.map(v=>v.sku)];
  if(new Set(all.map(canonicalSku)).size!==all.length) throw new ApiError(400,"duplicate_sku");
  if(new Set(variants.map(v=>JSON.stringify([v.value1.toLowerCase(),v.value2.toLowerCase()]))).size!==variants.length ||
    new Set(variants.filter(v=>v.id).map(v=>v.id)).size!==variants.filter(v=>v.id).length)
    throw new ApiError(400,"duplicate_variant");
  const galleryKeys=gallery(body);
  if((galleryKeys?.length??0)+variants.reduce((n,v)=>n+(v.galleryKeys?.length??0),0)>80)throw new ApiError(400,"invalid_image");
  const packChanges=parsePackChanges(body.packChanges);
  if(editing&&packChanges.length&&body.expectedPriceRevision===undefined)throw new ApiError(400,"invalid_field");
  return {product,galleryKeys,packChanges,showUnitPrice:body.showUnitPrice as boolean|undefined,expectedShowUnitPrice:body.expectedShowUnitPrice as boolean|undefined,expectedPriceRevision:body.expectedPriceRevision as string|undefined,details:{description:field(body,"description",1000,0),optionName1,optionName2},variants};
}

async function saveProduct(db:PrismaClient, productId:string|undefined, body:Record<string,unknown>, verify:typeof verifyImages,actor:Account) {
  const data=parseProduct(body,productId!==undefined);
  // Stored media is immutable and already accepted. Only new references
  // need R2 verification, so stopping a sale does not depend on image uptime.
  // Match the owning product/theme, never trust an arbitrary key from a client.
  function newImages(current:Item|null){
    const introduced=(image:string|null|undefined,gallery:string[]|undefined,
      prior:{imageKey:string|null;galleryJson:string}|null|undefined)=>{
      const known=new Set([prior?.imageKey,...(prior?galleryView(prior.galleryJson):[])]);
      return [image,...(gallery??[])].filter((key):key is string=>typeof key==="string"&&!known.has(key));
    };
    return [...introduced(data.product.imageKey,data.galleryKeys,current),
      ...data.variants.flatMap(v=>introduced(v.imageKey,v.galleryKeys,
        v.id?current?.variants.find(old=>old.id===v.id):undefined))];
  }
  const snapshot=productId?await db.product.findUnique({where:{id:productId},include:includes}):null;
  if(productId&&!snapshot)throw new ApiError(404,"not_found");
  const verified=new Set(newImages(snapshot));
  await verify([...verified]);
  return db.$transaction(async tx=>{
    await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
    if(!await tx.productGroup.findUnique({where:{id:data.product.groupId}})) throw new ApiError(400,"invalid_group");
    const existing=productId?await tx.product.findUnique({where:{id:productId},include:includes}):null;
    if(productId&&!existing) throw new ApiError(404,"not_found");
    // Recheck the exemption against the transactional state. A concurrently
    // replaced image cannot be restored without verification.
    if(newImages(existing).some(key=>!verified.has(key)))throw new ApiError(409,"product_changed");
    if(existing&&existing.sku!==data.product.sku) throw new ApiError(400,"sku_immutable");
    if(existing&&data.expectedPriceRevision!==undefined){
      const show=(await unitPriceVisibility(tx,[existing.id])).get(existing.id)??false;
      if(priceRevision(existing,show)!==data.expectedPriceRevision)throw new ApiError(409,"product_changed");
    }
    if(existing)await assertLegacyProductEdit(tx,existing,data.product,data.variants.length);
    const old=existing?.variants??[];
    for(const v of data.variants) {
      if(v.id) {
        const prior=old.find(o=>o.id===v.id);
        if(!prior||prior.sku!==v.sku||prior.value1!==v.value1||prior.value2!==v.value2)
          throw new ApiError(400,"variant_identity_immutable");
      }
    }
    if(old.some(o=>!data.variants.some(v=>v.id===o.id))) throw new ApiError(400,"disable_variant_instead");
    if(old.length && (existing?.details?.optionName1!==data.details.optionName1 ||
      existing?.details?.optionName2!==data.details.optionName2)) throw new ApiError(400,"variant_identity_immutable");
    // Check only identities being introduced, across BOTH tables (including
    // disabled products and the current product's existing variants). Never
    // rewrite existing SKUs or block unrelated edits to legacy spellings.
    const newSkus=[...(existing?[]:[data.product.sku]),...data.variants.filter(v=>!v.id).map(v=>v.sku)];
    if(newSkus.length) {
      const conflicts=await tx.$queryRaw<{conflict:number}[]>(Prisma.sql`
        SELECT 1 AS conflict FROM "products"
          WHERE UPPER(TRIM("sku",char(9,10,11,12,13,32))) IN (${Prisma.join(newSkus)})
        UNION ALL
        SELECT 1 AS conflict FROM "product_variants"
          WHERE UPPER(TRIM("sku",char(9,10,11,12,13,32))) IN (${Prisma.join(newSkus)})
        LIMIT 1
      `);
      if(conflicts.length) throw new ApiError(400,"duplicate_sku");
    }
    const productData={...data.product,...(data.galleryKeys===undefined?{}:{galleryJson:JSON.stringify(data.galleryKeys)})};
    const saved=existing?await tx.product.update({where:{id:existing.id},data:productData}):await tx.product.create({data:productData});
    if(data.showUnitPrice!==undefined)await setUnitPriceVisibility(tx,saved.id,data.showUnitPrice,data.expectedShowUnitPrice);
    await tx.productDetails.upsert({where:{productId:saved.id},create:{productId:saved.id,...data.details},update:data.details});
    for(const variant of data.variants) {
      const {id:variantId,galleryKeys,...rest}=variant;
      const v={...rest,...(galleryKeys===undefined?{}:{galleryJson:JSON.stringify(galleryKeys)})};
      if(variantId) await tx.productVariant.update({where:{id:variantId},data:v});
      else await tx.productVariant.create({data:{productId:saved.id,...v}});
    }
    const product=await tx.product.findUniqueOrThrow({where:{id:saved.id},include:includes});
    // Resolve newly created theme IDs in the same transaction and reuse
    // all existing pack and historical-order guards.
    for(const change of data.packChanges){
      if(change.kind==="discard"){
        await discardPack(tx,saved.id,change.productId,change.expectedPriceVnd);
      }else if(change.kind==="edit"){
        await editPack(tx,saved.id,change.productId,change);
      }else{
        const variant=product.variants.find(v=>canonicalSku(v.sku)===change.baseVariantSku);
        if(change.baseVariantSku!==null&&!variant)throw new ApiError(400,"invalid_pack_base");
        const staged=await stagePack(tx,saved.id,{sku:change.sku,baseVariantId:variant?.id??null,
          unit:change.unit,unitsPerCarton:change.unitsPerCarton,priceVnd:change.priceVnd},{requireNew:true});
        if(change.active)await editPack(tx,saved.id,staged.productId,{
          priceVnd:change.priceVnd,expectedPriceVnd:change.priceVnd,active:true,expectedActive:false,
          unitsPerCarton:change.unitsPerCarton,expectedUnitsPerCarton:change.unitsPerCarton});
      }
    }
    return {product,showUnitPrice:(await unitPriceVisibility(tx,[saved.id])).get(saved.id)??false};
  });
}
// Preview and apply use the same canonical-code lookup across products and
// variants. A bad or ambiguous row prevents the entire batch from writing.
async function importPrices(db:PrismaClient,body:Record<string,unknown>,actor:Account) {
  keys(body,["mode","rows","preview"]);
  if(body.mode!=="preview"&&body.mode!=="apply") throw new ApiError(400,"invalid_field");
  if(!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>200)
    throw new ApiError(400,"invalid_field");
  const entries=body.rows.map(raw=>{
    const v=record(raw);keys(v,["sku","priceVnd"]);
    return {sku:sku(v),priceVnd:Number(price(v.priceVnd))};
  });
  if(new Set(entries.map(v=>v.sku)).size!==entries.length) throw new ApiError(400,"duplicate_sku");
  return db.$transaction(async tx=>{
    await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
    const codes=Prisma.join(entries.map(v=>v.sku));
    const matches=await tx.$queryRaw<{id:string;sku:string;kind:string;name:string;oldPrice:bigint}[]>(Prisma.sql`
      SELECT p.id, p.sku, 'PRODUCT' AS kind, p.name, p.priceVnd AS oldPrice
      FROM "products" p WHERE UPPER(TRIM(p.sku,char(9,10,11,12,13,32))) IN (${codes})
      UNION ALL
      SELECT v.id, v.sku, 'VARIANT' AS kind,
        p.name || ' / ' || v.value1 || CASE WHEN v.value2='' THEN '' ELSE ' / ' || v.value2 END AS name,
        COALESCE(v.priceVnd,p.priceVnd) AS oldPrice
      FROM "product_variants" v JOIN "products" p ON p.id=v.productId
      WHERE UPPER(TRIM(v.sku,char(9,10,11,12,13,32))) IN (${codes})
    `);
    const result=entries.map(entry=>{
      const found=matches.filter(m=>canonicalSku(m.sku)===entry.sku);
      const match=found.length===1?found[0]:undefined;
      return {...entry,match,status:match?"OK":found.length?"AMBIGUOUS":"NOT_FOUND"};
    });
    const valid=result.every(v=>v.match!==undefined);
    const preview=valid?createHash("sha256").update(JSON.stringify(result.map(v=>[v.sku,v.priceVnd,v.match!.kind,v.match!.id,String(v.match!.oldPrice)]))).digest("hex"):null;
    if(body.mode==="apply"){
      if(!valid) throw new ApiError(400,"price_import_invalid");
      if(body.preview!==preview) throw new ApiError(400,"price_import_changed");
      // Only price fields change; historical order snapshots are untouched.
      for(const v of result){
        const m=v.match!;
        if(m.kind==="PRODUCT") await tx.product.update({where:{id:m.id},data:{priceVnd:BigInt(v.priceVnd)}});
        else await tx.productVariant.update({where:{id:m.id},data:{priceVnd:BigInt(v.priceVnd)}});
      }
    }
    return {valid,preview,updated:body.mode==="apply"?result.length:0,rows:result.map(({match,...v})=>({
      ...v,name:match?.name??null,kind:match?.kind??null,oldPriceVnd:match?Number(match.oldPrice):null,
    }))};
  });
}

/** Create-only import of normalized Excel CSV rows. Repeated family rows are
 * allowed only for distinct themes with identical base data. All validation,
 * collision checks and writes are server-side; apply is one transaction. */
export const catalogImportColumns=["line","groupCode","groupName","sku","name","unit","priceVnd","retailEnabled","active",
  "theme","themeSku","themePriceVnd","themeActive","packSku","packUnit","unitsPerCarton","packPriceVnd","packActive",
  "imageKey","galleryKeys","themeImageKey","themeGalleryKeys","description"] as const;
type ImportPack={sku:string;themeSku:string|null;unit:string;unitsPerCarton:number;priceVnd:number;active:boolean};
type ImportGroup={code:string;name:string;line:ProductLine};
type ImportFamily={group:ImportGroup;base:Record<string,unknown>;variants:Record<string,unknown>[];packs:ImportPack[];rowNumbers:number[]};
function importInteger(value:string,min=0,max=1_000_000_000_000){
  if(!/^\d{1,13}$/.test(value))throw new ApiError(400,"invalid_field");
  return integer(Number(value),min,max);
}
function importBoolean(value:string){
  if(value!=="1"&&value!=="0")throw new ApiError(400,"invalid_field");
  return value==="1";
}
function parseCatalogImport(raw:unknown){
  if(!Array.isArray(raw)||raw.length<1||raw.length>40)throw new ApiError(400,"invalid_field");
  const groups=new Map<string,ImportGroup>(),families=new Map<string,ImportFamily>(),usedSkus=new Set<string>();
  const reserve=(sku:string)=>{
    if(usedSkus.has(sku))throw new ApiError(400,"duplicate_sku");
    usedSkus.add(sku);
  };
  const display:{row:number;sku:string;themeSku:string|null;packSku:string|null;groupCode:string;name:string}[]=[];
  for(let i=0;i<raw.length;i++){
    const b=record(raw[i]);keys(b,[...catalogImportColumns]);
    const s=(key:typeof catalogImportColumns[number],max=1024)=>field(b,key,max,0);
    const line=parseLine(s("line")),code=groupCode({code:s("groupCode")});
    const group={code,name:field(b,"groupName",120),line};
    const previousGroup=groups.get(code);
    if(previousGroup&&JSON.stringify(previousGroup)!==JSON.stringify(group))throw new ApiError(400,"duplicate_group");
    if([...groups.values()].some(g=>g.code!==code&&g.name===group.name))throw new ApiError(400,"duplicate_group");
    groups.set(code,group);
    const baseSku=sku(b),retailEnabled=importBoolean(s("retailEnabled")),baseActive=importBoolean(s("active"));
    if(line==="NOTEBOOK"&&retailEnabled)throw new ApiError(400,"invalid_sale_unit");
    const galleryList=(value:string)=>value?value.split("|").map(k=>k.trim()):[];
    const base={groupId:"pending",sku:baseSku,name:field(b,"name",160),unit:field(b,"unit",40),
      priceVnd:importInteger(s("priceVnd")),active:baseActive,retailEnabled,
      imageKey:s("imageKey")||null,galleryKeys:galleryList(s("galleryKeys")),description:s("description",1000)};
    if(base.unit==="Thùng")throw new ApiError(400,"invalid_sale_unit");
    const theme=s("theme",60),themeSku=s("themeSku",64);
    const themed=!!theme;
    if(themed!==!!themeSku||(!themed&&[s("themePriceVnd"),s("themeActive"),s("themeImageKey"),s("themeGalleryKeys")].some(Boolean)))
      throw new ApiError(400,"invalid_variants");
    let family=families.get(baseSku);
    if(family){
      if(family.group.code!==code||JSON.stringify(family.base)!==JSON.stringify(base)||!themed||!family.variants.length)
        throw new ApiError(400,"catalog_import_conflict");
    }else{
      reserve(baseSku);
      family={group,base,variants:[],packs:[],rowNumbers:[]};families.set(baseSku,family);
    }
    let normalizedThemeSku:string|null=null;
    if(themed){
      normalizedThemeSku=sku({sku:themeSku});reserve(normalizedThemeSku);
      family.variants.push({sku:normalizedThemeSku,value1:theme,value2:"",
        priceOverrideVnd:s("themePriceVnd")?importInteger(s("themePriceVnd")):null,
        active:importBoolean(s("themeActive")),imageKey:s("themeImageKey")||null,
        galleryKeys:galleryList(s("themeGalleryKeys"))});
    }
    let normalizedPackSku:string|null=null;
    if(s("packSku")){
      normalizedPackSku=sku({sku:s("packSku")});reserve(normalizedPackSku);
      const unit=field(b,"packUnit",40),packActive=importBoolean(s("packActive")),packPrice=importInteger(s("packPriceVnd"));
      if(!allowedPackUnit(line,unit))throw new ApiError(400,"invalid_pack_unit");
      if(packActive&&(!baseActive||packPrice===0||(themed&&family.variants.at(-1)?.active!==true)))
        throw new ApiError(400,"pack_activation_unavailable");
      if([base.name,theme].filter(Boolean).join(" · ").length>160)throw new ApiError(400,"invalid_pack_name");
      family.packs.push({sku:normalizedPackSku,themeSku:normalizedThemeSku,unit,unitsPerCarton:importInteger(s("unitsPerCarton"),1,1_000_000),priceVnd:packPrice,active:packActive});
    }else if([s("packUnit"),s("unitsPerCarton"),s("packPriceVnd"),s("packActive")].some(Boolean))
      throw new ApiError(400,"invalid_pack_base");
    family.rowNumbers.push(i+2);
    display.push({row:i+2,sku:baseSku,themeSku:normalizedThemeSku,packSku:normalizedPackSku,groupCode:code,name:base.name});
  }
  const products=[...families.values()].map(f=>({group:f.group,packs:f.packs,rowNumbers:f.rowNumbers,
    data:parseProduct({...f.base,optionName1:f.variants.length?"Chủ đề":null,optionName2:null,variants:f.variants},false)}));
  const images=products.flatMap(({data})=>[data.product.imageKey,...(data.galleryKeys??[]),...data.variants.flatMap(v=>[v.imageKey,...(v.galleryKeys??[])])]);
  if(new Set(images.filter(Boolean)).size>80)throw new ApiError(400,"invalid_image");
  return {groups:[...groups.values()],products,images,codes:[...usedSkus],display};
}
export async function importCatalog(db:PrismaClient,body:Record<string,unknown>,actor:Account,verify:typeof verifyImages) {
  keys(body,["mode","rows","preview"]);
  if(body.mode!=="preview"&&body.mode!=="apply")throw new ApiError(400,"invalid_field");
  const batch=parseCatalogImport(body.rows);
  await verify(batch.images);
  try{
    return await db.$transaction(async tx=>{
      await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
      const existingGroups=await tx.productGroup.findMany({where:{OR:[{code:{in:batch.groups.map(g=>g.code)}},{name:{in:batch.groups.map(g=>g.name)}}]},
        select:{id:true,code:true,name:true,line:true,active:true},orderBy:{id:"asc"}});
      const conflicts=await tx.$queryRaw<{sku:string}[]>(Prisma.sql`
        SELECT UPPER(TRIM(sku,char(9,10,11,12,13,32))) AS sku FROM products
        WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32))) IN (${Prisma.join(batch.codes)})
        UNION ALL SELECT UPPER(TRIM(sku,char(9,10,11,12,13,32))) AS sku FROM product_variants
        WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32))) IN (${Prisma.join(batch.codes)})`);
      const invalidGroups=new Set(batch.groups.filter(g=>existingGroups.some(e=>(e.code===g.code||e.name===g.name)&&
        (e.code!==g.code||e.name!==g.name||e.line!==g.line||!e.active))).map(g=>g.code));
      const duplicateCodes=new Set(conflicts.map(c=>c.sku));
      const result=batch.display.map(row=>({...row,status:invalidGroups.has(row.groupCode)?"GROUP_CONFLICT":
        [row.sku,row.themeSku,row.packSku].some(s=>s!==null&&duplicateCodes.has(s))?"DUPLICATE_SKU":"OK"}));
      const valid=result.every(row=>row.status==="OK");
      const preview=valid?createHash("sha256").update(JSON.stringify([body.rows,existingGroups])).digest("hex"):null;
      if(body.mode==="apply"){
        if(!valid||body.preview!==preview)throw new ApiError(409,"catalog_import_changed");
        const ids=new Map<string,string>();
        for(const group of batch.groups){
          const prior=existingGroups.find(e=>e.code===group.code);
          ids.set(group.code,prior?.id??(await tx.productGroup.create({data:{...group,active:true}})).id);
        }
        for(const f of batch.products){
          const {data}=f;
          const saved=await tx.product.create({data:{...data.product,groupId:ids.get(f.group.code)!,galleryJson:JSON.stringify(data.galleryKeys??[])}});
          await tx.productDetails.create({data:{productId:saved.id,...data.details}});
          const variantIds=new Map<string,string>();
          for(const v of data.variants){
            const {id:_,galleryKeys,...fields}=v;
            const created=await tx.productVariant.create({data:{...fields,productId:saved.id,galleryJson:JSON.stringify(galleryKeys??[])}});
            variantIds.set(v.sku,created.id);
          }
          for(const pack of f.packs){
            const {themeSku,active:open,...input}=pack;
            const staged=await stagePack(tx,saved.id,{...input,baseVariantId:themeSku===null?null:variantIds.get(themeSku)!});
            if(open)await editPack(tx,saved.id,staged.productId,{expectedPriceVnd:pack.priceVnd,expectedActive:false,priceVnd:pack.priceVnd,active:true});
          }
        }
      }
      return {valid,preview,updated:body.mode==="apply"?result.length:0,rows:result};
    },{timeout:30000});
  }catch(e){
    if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")throw new ApiError(409,"catalog_import_changed");
    throw e;
  }
}

export function catalogRoutes(db:PrismaClient,neon:NeonAuth,onChange:()=>void=()=>{},verify:typeof verifyImages=verifyImages) {
  return async(req:IncomingMessage,res:ServerResponse,respond:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const admin=route.startsWith("/api/v1/admin/catalog/");
    const path=route.slice(admin?"/api/v1/admin/catalog/".length:"/api/v1/catalog/".length);
    const method=req.method??"";
    const groupId=/^groups\/([A-Za-z0-9_-]{1,100})$/.exec(path)?.[1];
    const productId=/^products\/([A-Za-z0-9_-]{1,100})$/.exec(path)?.[1];
    const packBaseId=/^products\/([A-Za-z0-9_-]{1,100})\/packs$/.exec(path)?.[1];
    const packItem=/^products\/([A-Za-z0-9_-]{1,100})\/packs\/([A-Za-z0-9_-]{1,100})$/.exec(path);
    const priceImport=path==="prices/import";
    const catalogImport=path==="catalog/import";
    const searchIndex=path==="search-index";
    if(!["groups","products","products/search"].includes(path)&&!groupId&&!productId&&!packBaseId&&!packItem&&!priceImport&&!catalogImport&&!searchIndex) return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token) throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db, neon, token, req, res, admin?((method==="GET"||path==="products/search"||searchIndex)?"ADMIN_CHANNEL":"ADMIN"):"CUSTOMER");
    const allowed=packItem?(admin?["PUT","DELETE"]:[]):packBaseId?(admin?["GET","POST"]:["GET"]):searchIndex?["POST"]:(priceImport||catalogImport)?(admin?["POST"]:[]):path==="groups"?(admin?["GET","POST"]:["GET"]):
      path==="products/search"?["POST"]:path==="products"?(admin?["POST"]:[]):
      groupId?(admin?["GET","PUT"]:[]):admin?["GET","PUT"]:["GET"];
    if(!allowed.includes(method)) throw new ApiError(405,"method_not_allowed");
    const access=admin?null:await userPriceAccess(db,user.id);
    // Old APK/PWA builds cannot safely render null prices. They may still
    // browse groups/profile/history; upgrading enables the redacted catalog.
    if(access&&path!=="groups"&&!supportsHiddenPrices(req))requirePriceApproval(access);
    const send:Send=(response,status,data)=>respond(response,status,access?priceProjection(data,access):data);
    if(packItem){
      const b=await json(req);const baseId=packItem[1]!,cartonId=packItem[2]!;
      const expectedPriceVnd=integer(b.expectedPriceVnd,0,1_000_000_000_000);
      if(method==="PUT"){
        keys(b,["priceVnd","expectedPriceVnd","active","expectedActive","unitsPerCarton","expectedUnitsPerCarton"]);
        const input={expectedPriceVnd,priceVnd:integer(b.priceVnd,0,1_000_000_000_000),active:active(b),
          expectedActive:active({active:b.expectedActive}),
           unitsPerCarton:b.unitsPerCarton===undefined?undefined:integer(b.unitsPerCarton,1,1_000_000),
           expectedUnitsPerCarton:b.expectedUnitsPerCarton===undefined?undefined:integer(b.expectedUnitsPerCarton,1,1_000_000)};
        send(res,200,{pack:await db.$transaction(async tx=>{await assertNppRunning(tx);await assertCurrentAdmin(tx,user);return editPack(tx,baseId,cartonId,input);})});
      }else{
        keys(b,["expectedPriceVnd"]);
        send(res,200,await db.$transaction(async tx=>{await assertNppRunning(tx);await assertCurrentAdmin(tx,user);return discardPack(tx,baseId,cartonId,expectedPriceVnd);}));
      }
    } else if(packBaseId) {
      if(method==="GET")send(res,200,{packs:await db.$transaction(tx=>listPacks(tx,packBaseId,admin))});
      else{
        const b=await json(req);keys(b,["sku","baseVariantId","unitsPerCarton","priceVnd","unit"]);
        const input={sku:sku(b),baseVariantId:b.baseVariantId===null?null:id(b,"baseVariantId"),
          unitsPerCarton:integer(b.unitsPerCarton,1,1_000_000),priceVnd:integer(b.priceVnd,0,1_000_000_000_000),
          unit:b.unit===undefined?"Thùng":field(b,"unit",40)};
        try{send(res,201,{pack:await db.$transaction(async tx=>{await assertNppRunning(tx);await assertCurrentAdmin(tx,user);return stagePack(tx,packBaseId,input);})});}
        catch(e){if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")throw new ApiError(400,"duplicate_sku");throw e;}
      }
    } else if(catalogImport) {
      send(res,200,await importCatalog(db,await json(req,262144),user,verify));
    } else if(priceImport) {
      send(res,200,await importPrices(db,await json(req,65536),user));
    } else if(path==="groups" && method==="GET") {
      const groups=await db.$transaction(async tx=>withCategoryIcons(tx,await tx.productGroup.findMany({
        where:admin?{}:{active:true},select:groupSelect,orderBy:[{sortOrder:"asc"},{name:"asc"}],take:300})));
      send(res,200,{groups});
    } else if(groupId&&method==="GET") {
      // Owner editor recovery is independent of the bounded browse list.
      const group=await db.$transaction(async tx=>{
        await assertNppRunning(tx);await assertCurrentAdmin(tx,user);await requireOwner(tx,user.id);
        const current=await tx.productGroup.findUnique({where:{id:groupId},select:groupSelect});
        if(!current)throw new ApiError(404,"not_found");
        return (await withCategoryIcons(tx,[current]))[0]!;
      });
      send(res,200,{group});
    } else if(path==="groups" || groupId) {
      const body=await json(req);
      keys(body,["name","active","sortOrder","code","line","iconKey","expectedIconKey"]);
      const iconKey=body.iconKey===undefined?undefined:parseCategoryIcon(body.iconKey);
      const expectedIconKey=body.expectedIconKey===undefined?undefined:parseCategoryIcon(body.expectedIconKey);
      if((groupId&&iconKey!==undefined&&expectedIconKey===undefined)||
        (expectedIconKey!==undefined&&(!groupId||iconKey===undefined)))throw new ApiError(400,"invalid_field");
      if(iconKey!==undefined){
        if(user.adminRole!=="OWNER")throw new ApiError(403,"catalog_owner_required");
        if(iconKey!==null&&iconKey!==expectedIconKey)await verify([iconKey]);
      }
      const data={name:field(body,"name",120),active:active(body),sortOrder:integer(body.sortOrder,0,100000)};
      const classification=body.code===undefined&&body.line===undefined&&groupId?{}:{code:groupCode(body),line:parseLine(body.line)};
      try {
        const group=await db.$transaction(async tx=>{
          await assertNppRunning(tx);await assertCurrentAdmin(tx,user);
          if(groupId&&!await tx.productGroup.findUnique({where:{id:groupId}}))throw new ApiError(404,"not_found");
          if(iconKey!==undefined)await requireOwner(tx,user.id);
          const saved=groupId?await tx.productGroup.update({where:{id:groupId},data:{...data,...classification},select:groupSelect}):
            await tx.productGroup.create({data:{...data,...classification},select:groupSelect});
          if(iconKey!==undefined)await setCategoryIcon(tx,saved.id,iconKey,expectedIconKey??null);
          return (await withCategoryIcons(tx,[saved]))[0]!;
        });
        send(res,groupId?200:201,{group});
      } catch (error) {
        // Translate the actual unique-index conflict, including concurrent writes.
        if (error && typeof error==="object" && "code" in error && error.code==="P2002")
          throw new ApiError(400,"duplicate_group");
        throw error;
      }
    } else if(searchIndex) {
      // Small, role-scoped searchable snapshots. No customer data, stock,
      // private descriptions or inactive variants in the customer response.
      const body=await json(req);keys(body,["cursor"]);
      const cursor=body.cursor===null?undefined:id(body,"cursor");
      // Prices, active variants, pack links and display policy must come
      // from one snapshot, including while the additive schema is applied.
      const {candidates,packs,unitVisibility,links}=await db.$transaction(async tx=>{
        const schema=await hasPackSchema(tx);
        const pageIds=!admin&&schema?await groupedSearchPageIds(tx,"",undefined,0,{index:true,cursor}):undefined;
        const candidates=await tx.product.findMany({where:pageIds?{id:{in:pageIds}}:{AND:[admin?{}:retailVisible(schema),...(cursor?[{id:{gt:cursor}}]:[])]},
          select:searchIndexSelect,orderBy:{id:"asc"},take:searchIndexPageSize+1});
        const ids=candidates.slice(0,searchIndexPageSize).map(p=>p.id);
        const packs=await catalogPacks(tx,ids,schema);
        const unitVisibility=await unitPriceVisibility(tx,ids);
        const links=admin&&schema?await loadPackLinks(tx,ids):new Map();
        return {candidates,packs,unitVisibility,links};
      });
      const products:Record<string,unknown>[]=[];
      let bytes=256;
      for(const p of candidates.slice(0,searchIndexPageSize)){
        const showUnitPrice=unitVisibility.get(p.id)??false;
        const sellable=withCatalogPacks(presentSummary(p,false,showUnitPrice),packs);
        const link=links.get(p.id);
        const item={...withCatalogPacks(presentSummary(p,admin,showUnitPrice),packs,admin),groupActive:p.group.active,
          ...(link?{packBaseProductId:link.baseProductId,imageKey:publicImage(packImage(link))}:{}),
          sellableMinPriceVnd:sellable.minPriceVnd,sellableMaxPriceVnd:sellable.maxPriceVnd,sellableAvailable:sellable.sellableAvailable&&!link,
          searchVariants:(admin?p.variants:p.variants.filter(v=>v.active)).map(v=>({
            id:v.id,sku:v.sku,value1:v.value1,value2:v.value2,active:v.active,
            retailOrderable:variantRetail(p,v),imageKey:publicImage(v.imageKey),
            priceVnd:admin||variantRetail(p,v)?Number(v.priceVnd??p.priceVnd):null,
            unitPriceVnd:admin||visibleUnitPrice(p,showUnitPrice,v)?Number(v.priceVnd??p.priceVnd):null,
          }))};
        const size=Buffer.byteLength(JSON.stringify(item),"utf8")+1;
        if(bytes+size>searchIndexBudget) break;
        bytes+=size;products.push(item);
      }
      if(candidates.length>0&&products.length===0) throw new ApiError(503,"catalog_search_limit");
      send(res,200,{products,nextCursor:products.length<candidates.length
        ?products[products.length-1]!.id:null});
    } else if(path==="products/search") {
      const body=await json(req);keys(body,["query","groupId","offset","sellableOnly","productLine"]);
      if(body.sellableOnly!==undefined&&typeof body.sellableOnly!=="boolean") throw new ApiError(400,"invalid_field");
      const selling=!admin||body.sellableOnly===true;
      const query=field(body,"query",100,0);
      const filter=body.groupId===null?undefined:id(body,"groupId");
      const productLine=body.productLine===undefined?undefined:parseLine(body.productLine);
      const offset=integer(body.offset,0,100000);
      const search:Prisma.ProductWhereInput=query?{OR:[
        {name:{contains:query}},{sku:{contains:query.toUpperCase()}},{group:{code:{contains:query.toUpperCase()}}},{group:{name:{contains:query}}},
        {variants:{some:{...(selling?{active:true}:{}),OR:[{sku:{contains:query.toUpperCase()}},{value1:{contains:query}},{value2:{contains:query}}]}}}
      ]}:{};
      const {candidates,packs,unitVisibility,links}=await db.$transaction(async tx=>{
        const schema=await hasPackSchema(tx);
        const page=selling&&schema?await groupedSearchPageIds(tx,query,filter,offset,{line:productLine}):undefined;
        const candidates=page?await tx.product.findMany({where:{id:{in:page}},select:summarySelect,
          orderBy:[{name:"asc"},{id:"asc"}]}):await tx.product.findMany({where:{AND:[selling?retailVisible(schema):{},search,...(filter?[{groupId:filter}]:[]),...(productLine?[{group:{line:productLine}}]:[])]},
          select:summarySelect,orderBy:[{name:"asc"},{id:"asc"}],skip:offset,take:31});
        const ids=candidates.slice(0,30).map(p=>p.id);
        const packs=await catalogPacks(tx,ids,schema);
        const unitVisibility=await unitPriceVisibility(tx,ids);
        const links=admin&&!selling&&schema?await loadPackLinks(tx,ids):new Map();
        return {candidates,packs,unitVisibility,links};
      });
      const products:Record<string,unknown>[]=[];
      let bytes=256;
      for(const p of candidates.slice(0,30)){
        const link=links.get(p.id);
        const item={...withCatalogPacks(presentSummary(p,!selling,unitVisibility.get(p.id)??false),packs,!selling),
          ...(link?{packBaseProductId:link.baseProductId,imageKey:publicImage(packImage(link))}:{})};
        const size=Buffer.byteLength(JSON.stringify(item),"utf8")+1;
        if(bytes+size>searchIndexBudget)break;
        bytes+=size;products.push(item);
      }
      if(candidates.length&&!products.length)throw new ApiError(503,"catalog_search_limit");
      send(res,200,{products,nextOffset:products.length<candidates.length?offset+products.length:null});
    } else if(productId&&method==="GET") {
      const projected=await db.$transaction(async tx=>{
        const schema=await hasPackSchema(tx);
        const product=await tx.product.findFirst({where:{AND:[{id:productId},admin?{}:retailVisible(schema)]},include:includes});
        if(!product) throw new ApiError(404,"not_found");
        // Admin search can return an independent carton by its exact SKU.
        // Direct it to the base management screen instead of the legacy editor.
        const pack=admin&&schema?(await loadPackLinks(tx,[product.id])).get(product.id):undefined;
        const packs=await catalogPacks(tx,[product.id],schema);
        const showUnitPrice=(await unitPriceVisibility(tx,[product.id])).get(product.id)??false;
        const result=withCatalogPacks(present(product,admin,true,showUnitPrice),packs,admin);
        if(!admin&&!result.sellableAvailable)throw new ApiError(404,"not_found");
        // The Admin editor also needs inactive and zero-price packs.
        // Never expose this management projection to Customer.
        const adminPacks=admin&&schema&&!pack?await listPacks(tx,product.id,true):undefined;
        return {...result,...(adminPacks===undefined?{}:{adminPacks}),
          ...(pack?{packBaseProductId:pack.baseProductId,imageKey:publicImage(packImage(pack))}:{})};
      });
      send(res,200,{product:projected});
    } else {
      const saved=await saveProduct(db,productId,await json(req,65536),verify,user);
      send(res,productId?200:201,{product:present(saved.product,true,true,saved.showUnitPrice)});
    }
    if(method!=="GET"&&path!=="products/search"&&!searchIndex)onChange();
    return true;
  };
}
