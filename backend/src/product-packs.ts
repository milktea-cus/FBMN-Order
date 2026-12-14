import {Prisma,type ProductLine} from "@prisma/client";
import {ApiError} from "./neon-auth";
import {allowedPackUnit} from "./sale-policy";

type Tx=Prisma.TransactionClient;
const maxPrice=1_000_000_000_000;
const packInclude={
  baseProduct:{include:{group:true,variants:true,cartonPack:{select:{cartonProductId:true}}}},
  cartonProduct:{include:{group:true,variants:true}},
} satisfies Prisma.ProductPackInclude;
type Pack=Prisma.ProductPackGetPayload<{include:typeof packInclude}>;
const packUnits=new Set(["Thùng","Cây","Bao"]);
type StageInput={sku:string;baseVariantId:string|null;unitsPerCarton:number;priceVnd:number;unit?:string};
type PackEdit={priceVnd:number;expectedPriceVnd:number;active:boolean;expectedActive:boolean;unitsPerCarton?:number;expectedUnitsPerCarton?:number};

// Old deployed schema remains usable until the separately gated LOT 04 migration.
export async function hasPackSchema(tx:Tx):Promise<boolean>{
  const rows=await tx.$queryRaw<{name:string}[]>`SELECT name FROM sqlite_master WHERE type='table' AND name='product_packs'`;
  return rows.length===1;
}

function validBase(pack:Pack){
  const p=pack.baseProduct;
  return !p.cartonPack && p.id!==pack.cartonProductId &&
    (pack.baseVariantId===null?p.variants.length===0:p.variants.some(v=>v.id===pack.baseVariantId));
}

export function packAvailable(pack:Pack):boolean{
  const p=pack.baseProduct,c=pack.cartonProduct;
  return validBase(pack)&&Number.isSafeInteger(pack.unitsPerCarton)&&pack.unitsPerCarton>=1&&pack.unitsPerCarton<=1_000_000&&
    p.active&&p.group.active&&(pack.baseVariantId===null||p.variants.some(v=>v.id===pack.baseVariantId&&v.active))&&
    c.active&&c.group.active&&c.groupId===p.groupId&&allowedPackUnit(p.group.line,c.unit)&&c.variants.length===0&&
    c.priceVnd>0n&&c.priceVnd<=BigInt(maxPrice);
}

// Existing cart/order identity remains productId + variantId. A pack is a
// separate product with no variants; old orders require no conversion.
export async function loadPackLinks(tx:Tx,productIds:string[]):Promise<Map<string,Pack>>{
  if(!productIds.length||!await hasPackSchema(tx))return new Map();
  const packs=await tx.productPack.findMany({where:{cartonProductId:{in:productIds}},include:packInclude});
  return new Map(packs.map(p=>[p.cartonProductId,p]));
}

// Grouped sale catalog projection. Keep the original order identity, not a
// synthetic family/variant ID. Image rendering inherits the live base variant.
export function packImage(pack:Pack){
  return pack.baseProduct.variants.find(v=>v.id===pack.baseVariantId)?.imageKey??pack.baseProduct.imageKey;
}
export function catalogPack(pack:Pack){
  const c=pack.cartonProduct;
  return {productId:c.id,baseVariantId:pack.baseVariantId,sku:c.sku,unit:c.unit,
    unitsPerCarton:pack.unitsPerCarton,priceVnd:Number(c.priceVnd)};
}
export async function catalogPacks(tx:Tx,baseIds:string[],schema:boolean){
  const result=new Map<string,ReturnType<typeof catalogPack>[]>();
  if(!schema||!baseIds.length)return result;
  const links=await tx.productPack.findMany({where:{baseProductId:{in:baseIds}},
    include:packInclude,orderBy:{cartonProductId:"asc"}});
  for(const link of links){
    if(!packAvailable(link))continue;
    const list=result.get(link.baseProductId)??[];
    if(list.length>=200)throw new ApiError(503,"catalog_pack_limit");
    list.push(catalogPack(link));result.set(link.baseProductId,list);
  }
  return result;
}
// Select a bounded page of retail IDs in SQL before expanding any relations.
// Correlated EXISTS preserves the packAvailable invariants (including exact
// variant ownership and group equality), without collecting every matching SKU.
export async function groupedSearchPageIds(tx:Tx,query:string,groupId:string|undefined,offset:number,
  options:{index?:boolean;cursor?:string;onlyIds?:string[];line?:ProductLine}={}){
  if(options.onlyIds?.length===0)return [];
  const pattern="%"+query+"%",skuPattern="%"+query.toUpperCase()+"%";
  const retail=Prisma.sql`p.retailEnabled=1 AND (g.line IS NULL OR (g.line='STATIONERY' AND p.unit<>'Thùng'))`;
  const price=(value:Prisma.Sql)=>Prisma.sql`(${value} BETWEEN 0 AND ${maxPrice} AND (g.line IS NULL OR ${value}>0))`;
  const pack=Prisma.sql`l.baseProductId=p.id AND c.id<>p.id AND c.groupId=p.groupId
    AND c.active=1 AND c.priceVnd BETWEEN 1 AND ${maxPrice}
    AND c.unit IN ('Thùng','Cây','Bao') AND (g.line IS NULL OR g.line<>'NOTEBOOK' OR c.unit='Thùng')
    AND typeof(l.unitsPerCarton)='integer' AND l.unitsPerCarton BETWEEN 1 AND 1000000
    AND NOT EXISTS (SELECT 1 FROM product_variants cv WHERE cv.productId=c.id)
    AND ((l.baseVariantId IS NULL AND NOT EXISTS (SELECT 1 FROM product_variants bv WHERE bv.productId=p.id))
      OR EXISTS (SELECT 1 FROM product_variants bv WHERE bv.id=l.baseVariantId AND bv.productId=p.id AND bv.active=1))`;
  const hasPack=Prisma.sql`EXISTS (SELECT 1 FROM product_packs l JOIN products c ON c.id=l.cartonProductId WHERE ${pack})`;
  const rows=await tx.$queryRaw<{id:string}[]>(Prisma.sql`
    SELECT p.id FROM products p JOIN product_groups g ON g.id=p.groupId
    WHERE p.active=1 AND g.active=1
      AND NOT EXISTS (SELECT 1 FROM product_packs x WHERE x.cartonProductId=p.id)
      AND ((${retail} AND (
        (NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.productId=p.id) AND ${price(Prisma.sql`p.priceVnd`)})
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.productId=p.id AND v.active=1 AND ${price(Prisma.sql`COALESCE(v.priceVnd,p.priceVnd)`)})
      )) OR ${hasPack})
      ${groupId?Prisma.sql`AND p.groupId=${groupId}`:Prisma.empty}
      ${options.line?Prisma.sql`AND g.line=${options.line}`:Prisma.empty}
      ${options.cursor?Prisma.sql`AND p.id>${options.cursor}`:Prisma.empty}
      ${options.onlyIds?Prisma.sql`AND p.id IN (${Prisma.join(options.onlyIds)})`:Prisma.empty}
      ${query?Prisma.sql`AND (
        p.name LIKE ${pattern} OR p.sku LIKE ${skuPattern} OR g.name LIKE ${pattern} OR g.code LIKE ${skuPattern}
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.productId=p.id AND v.active=1
          AND (v.sku LIKE ${skuPattern} OR v.value1 LIKE ${pattern} OR v.value2 LIKE ${pattern})
          AND ((${retail} AND ${price(Prisma.sql`COALESCE(v.priceVnd,p.priceVnd)`)}) OR EXISTS (
            SELECT 1 FROM product_packs l JOIN products c ON c.id=l.cartonProductId WHERE ${pack} AND l.baseVariantId=v.id)))
        OR EXISTS (SELECT 1 FROM product_packs l JOIN products c ON c.id=l.cartonProductId WHERE ${pack} AND c.sku LIKE ${skuPattern})
      )`:Prisma.empty}
    ORDER BY ${options.index?Prisma.sql`p.id ASC`:Prisma.sql`p.name ASC,p.id ASC`}
    LIMIT ${options.onlyIds?.length??(options.index?101:31)} OFFSET ${offset}`);
  return rows.map(p=>p.id);
}

export async function assertLegacyProductEdit(tx:Tx,existing:{id:string;groupId:string;unit:string;variants:unknown[]},
  next:{groupId:string;unit:string},variantCount:number){
  if(!await hasPackSchema(tx))return;
  if(await tx.productPack.findUnique({where:{cartonProductId:existing.id}}))
    throw new ApiError(400,"pack_edit_required");
  if((existing.groupId!==next.groupId||existing.unit!==next.unit||(!existing.variants.length&&variantCount>0))&&
    await tx.productPack.findFirst({where:{baseProductId:existing.id}}))
    throw new ApiError(400,"pack_base_immutable");
}

export async function listPacks(tx:Tx,baseProductId:string,admin:boolean){
  if(!await hasPackSchema(tx))throw new ApiError(503,"pack_schema_unavailable");
  const base=await tx.product.findUnique({where:{id:baseProductId},include:{group:true,variants:true,cartonPack:true}});
  if(!base||base.cartonPack||(!admin&&(!base.active||!base.group.active||
    (base.variants.length>0&&!base.variants.some(v=>v.active)))))
    throw new ApiError(404,"not_found");
  const packs=await tx.productPack.findMany({where:{baseProductId},include:packInclude,orderBy:{cartonProductId:"asc"},take:201});
  if(packs.length>200)throw new ApiError(503,"catalog_pack_limit");
  return packs.filter(p=>admin||packAvailable(p)).map(p=>{
    const c=p.cartonProduct;
    const b=p.baseProduct.variants.find(v=>v.id===p.baseVariantId);
    return {productId:c.id,variantId:null,baseProductId:p.baseProductId,baseVariantId:p.baseVariantId,
      baseSku:b?.sku??p.baseProduct.sku,sku:c.sku,name:c.name,unit:c.unit,baseUnit:p.baseProduct.unit,
      unitsPerCarton:p.unitsPerCarton,priceVnd:Number(c.priceVnd),active:c.active,available:packAvailable(p),
      imageKey:packImage(p)};
  });
}

// Stage only: independent SKU, never activated by this endpoint. A zero price
// never becomes orderable. Preserve the explicit source selling unit.
export async function stagePack(tx:Tx,baseProductId:string,input:StageInput,options:{requireNew?:boolean}={}){
  if(!await hasPackSchema(tx))throw new ApiError(503,"pack_schema_unavailable");
  const unit=input.unit??"Thùng";
  if(!packUnits.has(unit)||!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(input.sku)||!Number.isSafeInteger(input.unitsPerCarton)||
    input.unitsPerCarton<1||input.unitsPerCarton>1_000_000||!Number.isSafeInteger(input.priceVnd)||
    input.priceVnd<0||input.priceVnd>maxPrice)throw new ApiError(400,"invalid_field");
  const base=await tx.product.findUnique({where:{id:baseProductId},include:{variants:true,cartonPack:true,group:true}});
  if(!base||base.cartonPack)throw new ApiError(400,"invalid_pack_base");
  if(!allowedPackUnit(base.group.line,unit))throw new ApiError(400,"invalid_pack_unit");
  const variant=base.variants.find(v=>v.id===input.baseVariantId);
  if(base.variants.length>0?!variant:input.baseVariantId!==null)throw new ApiError(400,"invalid_pack_base");
  const conflicts=await tx.$queryRaw<{conflict:number}[]>(Prisma.sql`
    SELECT 1 AS conflict FROM products WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32)))=${input.sku}
    UNION ALL SELECT 1 AS conflict FROM product_variants WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32)))=${input.sku} LIMIT 1`);
  if(conflicts.length){
    // Bundled creates may immediately activate a pack. They must never
    // adopt an existing inactive SKU, even when its terms match exactly.
    if(options.requireNew)throw new ApiError(400,"duplicate_sku");
    // A lost response to an identical stage request is safe to retry; never
    // change a reserved SKU, an activated carton, or a different base link.
    const prior=await tx.product.findUnique({where:{sku:input.sku},include:{cartonPack:true,variants:true}});
    const link=prior?.cartonPack;
    if(conflicts.length===1&&prior&&!prior.active&&prior.variants.length===0&&prior.groupId===base.groupId&&
      prior.unit===unit&&prior.priceVnd===BigInt(input.priceVnd)&&link?.baseProductId===baseProductId&&
      link.baseVariantId===input.baseVariantId&&link.unitsPerCarton===input.unitsPerCarton){
      const aliases=await tx.$queryRaw<{n:bigint}[]>(Prisma.sql`
        SELECT COUNT(*) AS n FROM (
          SELECT sku FROM products WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32)))=${input.sku}
          UNION ALL SELECT sku FROM product_variants WHERE UPPER(TRIM(sku,char(9,10,11,12,13,32)))=${input.sku}
        )`);
      if(Number(aliases[0]?.n)===1)return {productId:prior.id,sku:prior.sku,active:prior.active};
    }
    throw new ApiError(400,"duplicate_sku");
  }
  if(await tx.productPack.count({where:{baseProductId}})>=200)throw new ApiError(400,"catalog_pack_limit");
  const name=[base.name,variant?.value1,variant?.value2].filter(Boolean).join(" · ");
  if(name.length>160)throw new ApiError(400,"invalid_pack_name");
  const c=await tx.product.create({data:{groupId:base.groupId,sku:input.sku,name,unit,priceVnd:BigInt(input.priceVnd),
    imageKey:variant?.imageKey??base.imageKey,active:false}});
  await tx.productPack.create({data:{cartonProductId:c.id,baseProductId,baseVariantId:input.baseVariantId,unitsPerCarton:input.unitsPerCarton}});
  return {productId:c.id,sku:c.sku,active:c.active};
}

async function ownedPack(tx:Tx,baseProductId:string,cartonProductId:string){
  if(!await hasPackSchema(tx))throw new ApiError(503,"pack_schema_unavailable");
  const pack=await tx.productPack.findUnique({where:{cartonProductId},include:packInclude});
  if(!pack||pack.baseProductId!==baseProductId)throw new ApiError(404,"not_found");
  return pack;
}

// After grouped catalog rollout, the admin can explicitly open or stop sale.
// Price and activation change atomically; identity and historical orders stay unchanged.
export async function editPack(tx:Tx,baseProductId:string,cartonProductId:string,input:PackEdit){
  const pack=await ownedPack(tx,baseProductId,cartonProductId),c=pack.cartonProduct;
  if(!Number.isSafeInteger(input.priceVnd)||input.priceVnd<0||input.priceVnd>maxPrice||
    !Number.isSafeInteger(input.expectedPriceVnd)||input.expectedPriceVnd<0||input.expectedPriceVnd>maxPrice||
    typeof input.active!=="boolean"||typeof input.expectedActive!=="boolean")throw new ApiError(400,"invalid_field");
  const factor=input.unitsPerCarton??pack.unitsPerCarton;
  if((input.unitsPerCarton===undefined)!==(input.expectedUnitsPerCarton===undefined)||
    !Number.isSafeInteger(factor)||factor<1||factor>1_000_000)throw new ApiError(400,"invalid_field");
  if(c.priceVnd!==BigInt(input.expectedPriceVnd)||c.active!==input.expectedActive||
     (input.expectedUnitsPerCarton!==undefined&&input.expectedUnitsPerCarton!==pack.unitsPerCarton))
    throw new ApiError(409,"pack_changed");
  if(input.active&&input.priceVnd===0)throw new ApiError(400,"pack_price_required");
  if(input.active&&!packAvailable({...pack,unitsPerCarton:factor,cartonProduct:{...c,active:true,priceVnd:BigInt(input.priceVnd)}}))
    throw new ApiError(400,"pack_activation_unavailable");
  const changed=await tx.product.updateMany({where:{id:c.id,priceVnd:c.priceVnd,active:c.active},
    data:{priceVnd:BigInt(input.priceVnd),active:input.active}});
  if(changed.count!==1)throw new ApiError(409,"pack_changed");
  if(factor!==pack.unitsPerCarton){
    const revised=await tx.productPack.updateMany({where:{cartonProductId:c.id,unitsPerCarton:pack.unitsPerCarton},data:{unitsPerCarton:factor}});
    if(revised.count!==1)throw new ApiError(409,"pack_changed");
  }
  return {productId:c.id,sku:c.sku,priceVnd:input.priceVnd,active:input.active,unitsPerCarton:factor};
}

// Internal LOT 04 primitive, NOT an HTTP route. The operator must first
// verify the deployed API, PWA and both APKs and explicitly reconcile the
// private source records. The caller runs this inside its import transaction.
// An inactive pack with a changed identity or price never activates implicitly.
export async function activateStagedPack(tx:Tx,input:{baseProductId:string;cartonProductId:string;
  baseVariantId:string|null;sku:string;unit:string;unitsPerCarton:number;priceVnd:number}){
  const pack=await ownedPack(tx,input.baseProductId,input.cartonProductId),c=pack.cartonProduct;
  if(c.active||c.sku!==input.sku||c.unit!==input.unit||pack.baseVariantId!==input.baseVariantId||
     pack.unitsPerCarton!==input.unitsPerCarton||!Number.isSafeInteger(input.priceVnd)||
     input.priceVnd<=0||input.priceVnd>maxPrice||c.priceVnd!==BigInt(input.priceVnd)||
     !packAvailable({...pack,cartonProduct:{...c,active:true}}))
    throw new ApiError(409,"pack_activation_conflict");
  const result=await tx.product.updateMany({where:{id:c.id,active:false,sku:c.sku,priceVnd:c.priceVnd,unit:c.unit},
    data:{active:true}});
  if(result.count!==1)throw new ApiError(409,"pack_activation_conflict");
  return {productId:c.id,sku:c.sku,active:true};
}

// Explicitly discard an unused inactive staging mistake. Never relink a
// surviving sellable ID to a different base. A recreated SKU gets a fresh ID;
// stale offline references therefore fail closed instead of buying another pack.
export async function discardPack(tx:Tx,baseProductId:string,cartonProductId:string,expectedPriceVnd:number){
  const pack=await ownedPack(tx,baseProductId,cartonProductId),c=pack.cartonProduct;
  if(!Number.isSafeInteger(expectedPriceVnd)||expectedPriceVnd<0||expectedPriceVnd>maxPrice)
    throw new ApiError(400,"invalid_field");
  if(c.priceVnd!==BigInt(expectedPriceVnd))throw new ApiError(409,"pack_changed");
  if(c.active||c.variants.length||await tx.productPack.count({where:{baseProductId:c.id}}))
    throw new ApiError(400,"pack_in_use");
  // Conservative substring checks protect existing and historical references
  // even when an edited order no longer has the original line. False positives
  // refuse deletion; no order, cart, revision or home content is modified.
  const id=c.id, sku=c.sku;
  const found=await tx.$queryRaw<{found:number}[]>(Prisma.sql`
    SELECT 1 AS found FROM order_items WHERE productId=${id} OR UPPER(TRIM(skuSnapshot,char(9,10,11,12,13,32)))=${sku}
    UNION ALL SELECT 1 AS found FROM order_checkouts WHERE instr(snapshotJson,${id})>0 OR instr(snapshotJson,${JSON.stringify(sku)})>0
    UNION ALL SELECT 1 AS found FROM order_revisions WHERE instr(beforeJson,${id})>0 OR instr(afterJson,${id})>0
      OR instr(beforeJson,${JSON.stringify(sku)})>0 OR instr(afterJson,${JSON.stringify(sku)})>0
    UNION ALL SELECT 1 AS found FROM customer_carts WHERE instr(linesJson,${id})>0 OR instr(linesJson,${JSON.stringify(sku)})>0
    UNION ALL SELECT 1 AS found FROM home_content WHERE instr(draftJson,${id})>0 OR instr(publishedJson,${id})>0
    LIMIT 1`);
  if(found.length)throw new ApiError(400,"pack_in_use");
  await tx.productPack.delete({where:{cartonProductId:c.id}});
  const deleted=await tx.product.deleteMany({where:{id:c.id,active:false,priceVnd:c.priceVnd}});
  if(deleted.count!==1)throw new ApiError(409,"pack_changed");
  return {productId:c.id,discarded:true};
}
