import { createHash } from "node:crypto";
import { parseImageOrigin } from "./config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Prisma, type PrismaClient } from "@prisma/client";
import { authenticatedAccount } from "./accounts";
import { priceProjection, requirePriceApproval, supportsHiddenPrices, userPriceAccess } from "./price-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { json, keys, field, optionalField } from "./request-fields";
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
const groupSelect = {id:true,name:true,active:true,sortOrder:true} as const;
const includes = {details:true,variants:{orderBy:[{sortOrder:"asc"},{id:"asc"}]},group:{select:groupSelect}} satisfies Prisma.ProductInclude;
type Item = Prisma.ProductGetPayload<{include:typeof includes}>;
export const summarySelect={id:true,groupId:true,sku:true,name:true,unit:true,active:true,imageKey:true,priceVnd:true,
  group:{select:{name:true}},variants:{select:{active:true,priceVnd:true}}} satisfies Prisma.ProductSelect;
type SummaryItem=Prisma.ProductGetPayload<{select:typeof summarySelect}>;
const searchIndexSelect={...summarySelect,group:{select:{name:true,active:true}},
  variants:{select:{id:true,active:true,priceVnd:true,sku:true,value1:true,value2:true},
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
export function presentSummary(product:SummaryItem,admin:boolean) {
  const variants=admin?product.variants:product.variants.filter(v=>v.active);
  const prices=product.variants.length?variants.map(v=>v.priceVnd??product.priceVnd):[product.priceVnd];
  const min=prices.length?prices.reduce((a,b)=>a<b?a:b):product.priceVnd;
  const max=prices.length?prices.reduce((a,b)=>a>b?a:b):product.priceVnd;
  return {id:product.id,groupId:product.groupId,groupName:product.group.name,
    sku:product.sku,name:product.name,unit:product.unit,active:product.active,imageKey:publicImage(product.imageKey),
    priceVnd:Number(product.priceVnd),minPriceVnd:Number(min),maxPriceVnd:Number(max),
    hasVariants:product.variants.length>0};
}
function present(product:Item,admin:boolean,detail:boolean) {
  const variants=admin?product.variants:product.variants.filter(v=>v.active);
  return {...presentSummary(product,admin),
    ...(detail?{groupActive:product.group.active,description:product.details?.description??"",optionName1:product.details?.optionName1??null,
      optionName2:product.details?.optionName2??null,variants:variants.map(v=>({
        id:v.id,sku:v.sku,value1:v.value1,value2:v.value2,active:v.active,sortOrder:v.sortOrder,imageKey:publicImage(v.imageKey),
        priceOverrideVnd:v.priceVnd===null?null:Number(v.priceVnd),priceVnd:Number(v.priceVnd??product.priceVnd),
      }))}:{})};
}
export const visible:Prisma.ProductWhereInput={active:true,group:{active:true},OR:[{variants:{none:{}}},{variants:{some:{active:true}}}]};
// Do not reference the additive relation until the schema has been migrated.
export function retailVisible(schema:boolean):Prisma.ProductWhereInput{
  return schema?{AND:[visible,{cartonPack:{is:null}}]}:visible;
}
type CatalogPack=Awaited<ReturnType<typeof catalogPacks>> extends Map<string,infer P>?P:never;
export function withCatalogPacks<T extends {id:string}>(p:T,packs:Map<string,CatalogPack>){
  const list=packs.get(p.id);
  return {...p,...(list?.length?{packs:list}:{})};
}

function parseProduct(body:Record<string,unknown>, editing:boolean) {
  keys(body,["groupId","sku","name","unit","priceVnd","active","description","optionName1","optionName2","variants","imageKey"]);
  const optionName1=optionalField(body,"optionName1",40)??null;
  const optionName2=optionalField(body,"optionName2",40)??null;
  if(optionName2 && (!optionName1 || optionName1===optionName2)) throw new ApiError(400,"invalid_field");
  if(!Array.isArray(body.variants)||body.variants.length>40 ||
      (!!optionName1)!==(body.variants.length>0)) throw new ApiError(400,"invalid_variants");
  const variants=body.variants.map((raw,index)=>{
    const v=record(raw);
    keys(v,["id","sku","value1","value2","priceOverrideVnd","active","imageKey"]);
    const value1=field(v,"value1",60);
    const value2=optionName2?field(v,"value2",60):field(v,"value2",60,0);
    if(!optionName2 && value2) throw new ApiError(400,"invalid_variants");
    return {id:v.id===undefined?undefined:id(v,"id"),sku:sku(v),value1,value2,active:active(v),
      sortOrder:index,imageKey:imageKey(v),priceVnd:v.priceOverrideVnd===null?null:price(v.priceOverrideVnd)};
  });
  // The original schema allowed arbitrary SKU spelling. Updates must echo
  // the exact stored string, not pass it through the new-SKU normalizer.
  const product={groupId:id(body,"groupId"),sku:editing?field(body,"sku",65536,0,false):sku(body),name:field(body,"name",160),
    unit:field(body,"unit",40),priceVnd:price(body.priceVnd),active:active(body),imageKey:imageKey(body)};
  const all=[product.sku,...variants.map(v=>v.sku)];
  if(new Set(all.map(canonicalSku)).size!==all.length) throw new ApiError(400,"duplicate_sku");
  if(new Set(variants.map(v=>JSON.stringify([v.value1.toLowerCase(),v.value2.toLowerCase()]))).size!==variants.length ||
    new Set(variants.filter(v=>v.id).map(v=>v.id)).size!==variants.filter(v=>v.id).length)
    throw new ApiError(400,"duplicate_variant");
  return {product,details:{description:field(body,"description",1000,0),optionName1,optionName2},variants};
}

async function saveProduct(db:PrismaClient, productId:string|undefined, body:Record<string,unknown>, verify:typeof verifyImages) {
  const data=parseProduct(body,productId!==undefined);
  await verify([data.product.imageKey,...data.variants.map(v=>v.imageKey)]);
  return db.$transaction(async tx=>{
    if(!await tx.productGroup.findUnique({where:{id:data.product.groupId}})) throw new ApiError(400,"invalid_group");
    const existing=productId?await tx.product.findUnique({where:{id:productId},include:includes}):null;
    if(productId&&!existing) throw new ApiError(404,"not_found");
    if(existing&&existing.sku!==data.product.sku) throw new ApiError(400,"sku_immutable");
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
    const saved=existing?await tx.product.update({where:{id:existing.id},data:data.product}):await tx.product.create({data:data.product});
    await tx.productDetails.upsert({where:{productId:saved.id},create:{productId:saved.id,...data.details},update:data.details});
    for(const variant of data.variants) {
      const {id:variantId,...v}=variant;
      if(variantId) await tx.productVariant.update({where:{id:variantId},data:v});
      else await tx.productVariant.create({data:{productId:saved.id,...v}});
    }
    return tx.product.findUniqueOrThrow({where:{id:saved.id},include:includes});
  });
}
// Preview and apply use the same canonical-code lookup across products and
// variants. A bad or ambiguous row prevents the entire batch from writing.
async function importPrices(db:PrismaClient,body:Record<string,unknown>) {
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
    const searchIndex=path==="search-index";
    if(!["groups","products","products/search"].includes(path)&&!groupId&&!productId&&!packBaseId&&!packItem&&!priceImport&&!searchIndex) return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token) throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db, neon, token, req, res, admin?((method==="GET"||path==="products/search"||searchIndex)?"ADMIN_CHANNEL":"ADMIN"):"CUSTOMER");
    const allowed=packItem?(admin?["PUT","DELETE"]:[]):packBaseId?(admin?["GET","POST"]:["GET"]):searchIndex?["POST"]:priceImport?(admin?["POST"]:[]):path==="groups"?(admin?["GET","POST"]:["GET"]):
      path==="products/search"?["POST"]:path==="products"?(admin?["POST"]:[]):
      groupId?(admin?["PUT"]:[]):admin?["GET","PUT"]:["GET"];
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
        keys(b,["priceVnd","expectedPriceVnd","active","expectedActive"]);
        const input={expectedPriceVnd,priceVnd:integer(b.priceVnd,0,1_000_000_000_000),active:active(b),
          expectedActive:active({active:b.expectedActive})};
        send(res,200,{pack:await db.$transaction(tx=>editPack(tx,baseId,cartonId,input))});
      }else{
        keys(b,["expectedPriceVnd"]);
        send(res,200,await db.$transaction(tx=>discardPack(tx,baseId,cartonId,expectedPriceVnd)));
      }
    } else if(packBaseId) {
      if(method==="GET")send(res,200,{packs:await db.$transaction(tx=>listPacks(tx,packBaseId,admin))});
      else{
        const b=await json(req);keys(b,["sku","baseVariantId","unitsPerCarton","priceVnd","unit"]);
        const input={sku:sku(b),baseVariantId:b.baseVariantId===null?null:id(b,"baseVariantId"),
          unitsPerCarton:integer(b.unitsPerCarton,1,1_000_000),priceVnd:integer(b.priceVnd,0,1_000_000_000_000),
          unit:b.unit===undefined?"Thùng":field(b,"unit",40)};
        try{send(res,201,{pack:await db.$transaction(tx=>stagePack(tx,packBaseId,input))});}
        catch(e){if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")throw new ApiError(400,"duplicate_sku");throw e;}
      }
    } else if(priceImport) {
      send(res,200,await importPrices(db,await json(req,65536)));
    } else if(path==="groups" && method==="GET") {
      const groups=await db.productGroup.findMany({where:admin?{}:{active:true},select:groupSelect,
        orderBy:[{sortOrder:"asc"},{name:"asc"}],take:300});
      send(res,200,{groups});
    } else if(path==="groups" || groupId) {
      const body=await json(req);
      keys(body,["name","active","sortOrder"]);
      const data={name:field(body,"name",120),active:active(body),sortOrder:integer(body.sortOrder,0,100000)};
      if(groupId&&!await db.productGroup.findUnique({where:{id:groupId}})) throw new ApiError(404,"not_found");
      try {
        const group=groupId?await db.productGroup.update({where:{id:groupId},data,select:groupSelect}):
          await db.productGroup.create({data,select:groupSelect});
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
      const schema=await hasPackSchema(db);
      const candidates=await db.product.findMany({
        where:{AND:[admin?{}:retailVisible(schema),...(cursor?[{id:{gt:cursor}}]:[])]},
        select:searchIndexSelect,orderBy:{id:"asc"},take:searchIndexPageSize+1});
      const ids=candidates.slice(0,searchIndexPageSize).map(p=>p.id);
      const packs=await catalogPacks(db,ids,schema);
      const links=admin&&schema?await loadPackLinks(db,ids):new Map();
      const products:Record<string,unknown>[]=[];
      let bytes=256;
      for(const p of candidates.slice(0,searchIndexPageSize)){
        const sellable=presentSummary(p,false);
        const link=links.get(p.id);
        const item={...withCatalogPacks(presentSummary(p,admin),packs),groupActive:p.group.active,
          ...(link?{packBaseProductId:link.baseProductId,imageKey:publicImage(packImage(link))}:{}),
          sellableMinPriceVnd:sellable.minPriceVnd,sellableMaxPriceVnd:sellable.maxPriceVnd,
          searchVariants:(admin?p.variants:p.variants.filter(v=>v.active)).map(v=>({
            id:v.id,sku:v.sku,value1:v.value1,value2:v.value2,active:v.active,
            priceVnd:Number(v.priceVnd??p.priceVnd),
          }))};
        const size=Buffer.byteLength(JSON.stringify(item),"utf8")+1;
        if(bytes+size>searchIndexBudget) break;
        bytes+=size;products.push(item);
      }
      if(candidates.length>0&&products.length===0) throw new ApiError(503,"catalog_search_limit");
      send(res,200,{products,nextCursor:products.length<candidates.length
        ?products[products.length-1]!.id:null});
    } else if(path==="products/search") {
      const body=await json(req);keys(body,["query","groupId","offset","sellableOnly"]);
      if(body.sellableOnly!==undefined&&typeof body.sellableOnly!=="boolean") throw new ApiError(400,"invalid_field");
      const selling=!admin||body.sellableOnly===true;
      const query=field(body,"query",100,0);
      const filter=body.groupId===null?undefined:id(body,"groupId");
      const offset=integer(body.offset,0,100000);
      const schema=await hasPackSchema(db);
      const search:Prisma.ProductWhereInput=query?{OR:[
        {name:{contains:query}},{sku:{contains:query.toUpperCase()}},
        {variants:{some:{...(selling?{active:true}:{}),OR:[{sku:{contains:query.toUpperCase()}},{value1:{contains:query}},{value2:{contains:query}}]}}}
      ]}:{};
      const candidates=selling&&schema&&query?await db.$transaction(async tx=>{
        const page=await groupedSearchPageIds(tx,query,filter,offset);
        return tx.product.findMany({where:{id:{in:page}},select:summarySelect,
          orderBy:[{name:"asc"},{id:"asc"}]});
      }):await db.product.findMany({where:{AND:[selling?retailVisible(schema):{},search,...(filter?[{groupId:filter}]:[])]},
        select:summarySelect,orderBy:[{name:"asc"},{id:"asc"}],skip:offset,take:31});
      const ids=candidates.slice(0,30).map(p=>p.id);
      const packs=await catalogPacks(db,ids,schema);
      const links=admin&&!selling&&schema?await loadPackLinks(db,ids):new Map();
      const products:Record<string,unknown>[]=[];
      let bytes=256;
      for(const p of candidates.slice(0,30)){
        const link=links.get(p.id);
        const item={...withCatalogPacks(presentSummary(p,!selling),packs),
          ...(link?{packBaseProductId:link.baseProductId,imageKey:publicImage(packImage(link))}:{})};
        const size=Buffer.byteLength(JSON.stringify(item),"utf8")+1;
        if(bytes+size>searchIndexBudget)break;
        bytes+=size;products.push(item);
      }
      if(candidates.length&&!products.length)throw new ApiError(503,"catalog_search_limit");
      send(res,200,{products,nextOffset:products.length<candidates.length?offset+products.length:null});
    } else if(productId&&method==="GET") {
      const schema=await hasPackSchema(db);
      const product=await db.product.findFirst({where:{AND:[{id:productId},admin?{}:retailVisible(schema)]},include:includes});
      if(!product) throw new ApiError(404,"not_found");
      // Admin search can return an independent carton by its exact SKU.
      // Direct it to the base management screen instead of the legacy editor.
      const pack=admin&&schema?(await loadPackLinks(db,[product.id])).get(product.id):undefined;
      const packs=await catalogPacks(db,[product.id],schema);
      send(res,200,{product:{...withCatalogPacks(present(product,admin,true),packs),...(pack?{packBaseProductId:pack.baseProductId,imageKey:publicImage(packImage(pack))}:{})}});
    } else {
      const saved=await saveProduct(db,productId,await json(req,65536),verify);
      send(res,productId?200:201,{product:present(saved,true,true)});
    }
    if(method!=="GET"&&path!=="products/search"&&!searchIndex)onChange();
    return true;
  };
}
