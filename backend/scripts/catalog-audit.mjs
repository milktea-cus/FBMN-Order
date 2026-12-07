import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { createClient } from "@libsql/client";
import { auditPackaging } from "./packaging-audit.mjs";
import { inspect, reviewedPlan, databaseToken, safeDiagnostic, TARGET } from "./turso-production.mjs";

// This diagnostic uses the existing owner-authorized production connection.
// The only catalog operations are fixed SELECTs inside a read transaction.
// No production row, SKU, name, price or image key is printed.
export function auditCatalogRows(groups, products, details, variants) {
  // Counts are deliberately the only returned data; never emit row values.
  const problems=Object.fromEntries([
    "groupFieldsInvalid","groupNamesDuplicate","productGroupMissing","productFieldsInvalid",
    "productPriceInvalid","productSkuBlank","productInternalSkuWithoutVariants","productActiveInvalid",
    "detailsOrphan","detailsDescriptionInvalid","optionsInvalid","optionsWouldChange",
    "variantParentMissing","variantCountExceeded","variantActiveInvalid","variantSortInvalid",
    "variantSkuBlank","variantNameBlank","variantSecondMissing","variantPriceInvalid",
    "variantPriceOutOfRange","variantSkuInvalid","variantSkuWouldChange","variantLabelsInvalid",
    "variantLabelsWouldChange","duplicateSkuRows","duplicateVariantRows","imageKeyInvalid",
  ].map(key=>[key,0]));
  const appBlocked=new Set(), apiBlocked=new Set();
  const fail=(key,productId,layer)=>{problems[key]++;if(productById.has(productId)){if(layer==="app")appBlocked.add(productId);if(layer)apiBlocked.add(productId);}};
  const text=value=>typeof value==="string"?value:"";
  const trim=value=>text(value).trim();
  // Dart String.trim also treats NEL as whitespace.
  const dartTrim=value=>text(value).replace(/^[\s\u0085]+|[\s\u0085]+$/g,"");
  const field=(value,max,min=1)=>typeof value==="string"&&trim(value).length>=min&&trim(value).length<=max;
  const canon=value=>text(value).replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,"").replace(/[a-z]/g,c=>c.toUpperCase());
  const integer=value=>typeof value==="bigint"||Number.isSafeInteger(value);
  const price=value=>integer(value)&&value>=0&&value<=1_000_000_000_000;
  const active=value=>value===0||value===1||value===0n||value===1n;
  const enabled=value=>value===1||value===1n;
  const image=value=>value===null||(typeof value==="string"&&value.length===40&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/.test(value));
  const skuPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const idPattern=/^[A-Za-z0-9_-]{1,100}$/;
  const groupById=new Map(groups.map(g=>[g.id,g]));
  const productById=new Map(products.map(p=>[p.id,p]));
  const detailById=new Map(details.map(d=>[d.productId,d]));
  const byParent=new Map(), skuRows=new Map(), groupNames=new Map();
  const add=(map,key,value)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(value);};
  for(const g of groups){
    if(!idPattern.test(text(g.id))||!field(g.name,100)||!active(g.active)||!integer(g.sortOrder))fail("groupFieldsInvalid");
    add(groupNames,trim(g.name).toLowerCase(),g.id);
  }
  for(const ids of groupNames.values())if(ids.length>1)problems.groupNamesDuplicate+=ids.length;
  for(const d of details){
    if(!productById.has(d.productId))fail("detailsOrphan",d.productId,"api");
  }
  for(const v of variants){
    add(byParent,v.productId,v);
    add(skuRows,canon(v.sku),v.productId);
    if(!productById.has(v.productId))fail("variantParentMissing",v.productId,"api");
  }
  let activeSellable=0, sellableIdentities=0, zeroEffectivePrice=0, inheritedPrices=0, hiddenFamilies=0;
  for(const p of products){
    const pid=p.id, children=byParent.get(pid)??[], d=detailById.get(pid);
    const group=groupById.get(p.groupId), selling=enabled(p.active)&&!!group&&enabled(group.active);
    const first=d?.optionName1??null, second=d?.optionName2??null;
    const normalizedFirst=trim(dartTrim(first))||null, normalizedSecond=trim(dartTrim(second))||null;
    const two=dartTrim(second)!=="";
    add(skuRows,canon(p.sku),pid);
    if(!group)fail("productGroupMissing",pid,"api");
    if(!dartTrim(p.name)||!dartTrim(p.unit)||!idPattern.test(text(pid))||!field(p.name,160)||!field(p.unit,40))
      fail("productFieldsInvalid",pid,!dartTrim(p.name)||!dartTrim(p.unit)?"app":"api");
    if(!price(p.priceVnd))fail("productPriceInvalid",pid,(!integer(p.priceVnd)||p.priceVnd<0)?"app":"api");
    if(!dartTrim(p.sku))fail("productSkuBlank",pid,"api");
    if(/^TD-FAM-[A-F0-9]{12}$/.test(text(p.sku))&&!children.length)fail("productInternalSkuWithoutVariants",pid);
    if(!active(p.active))fail("productActiveInvalid",pid);
    // Catalog GET maps malformed stored image keys to null before the editor sees them.
    // Count corruption separately: it is not itself a save blocker.
    if(!image(p.imageKey))fail("imageKeyInvalid",pid);
    if(d&&!field(d.description,1000,0))fail("detailsDescriptionInvalid",pid,"api");
    if((children.length>0&&!dartTrim(first))||(!!normalizedFirst)!==(children.length>0)||(first!==null&&!field(first,40,0))||
       (second!==null&&!field(second,40,0))||(normalizedSecond&&(!normalizedFirst||normalizedFirst===normalizedSecond)))
      fail("optionsInvalid",pid,children.length&&!dartTrim(first)?"app":"api");
    // The editor can silently drop a stored NEL-only second option; the API then
    // rejects the immutable identity change, rather than the local variant guard.
    if(children.length&&(first!==normalizedFirst||second!==normalizedSecond))
      fail("optionsWouldChange",pid,"api");
    if(children.length>40)fail("variantCountExceeded",pid,"api");
    if(children.length&&children.every(v=>!enabled(v.active)))hiddenFamilies++;
    if(!children.length){sellableIdentities++;if(selling){activeSellable++;if(p.priceVnd===0||p.priceVnd===0n)zeroEffectivePrice++;}}
    const combinations=new Map();
    for(const v of children){
      sellableIdentities++;
      if(v.priceVnd===null)inheritedPrices++;
      if(selling&&enabled(v.active)){
        activeSellable++;
        const effective=v.priceVnd??p.priceVnd;
        if(effective===0||effective===0n)zeroEffectivePrice++;
      }
      if(!idPattern.test(text(v.id)))fail("variantLabelsInvalid",pid,"api");
      if(!active(v.active))fail("variantActiveInvalid",pid);
      if(!integer(v.sortOrder))fail("variantSortInvalid",pid);
      if(!dartTrim(v.sku))fail("variantSkuBlank",pid,"app");
      if(!dartTrim(v.value1))fail("variantNameBlank",pid,"app");
      if(two&&!dartTrim(v.value2))fail("variantSecondMissing",pid,"app");
      if(v.priceVnd!==null&&(!integer(v.priceVnd)||v.priceVnd<0))fail("variantPriceInvalid",pid,"app");
      if(v.priceVnd!==null&&!price(v.priceVnd))fail("variantPriceOutOfRange",pid,"api");
      const sentSku=trim(dartTrim(v.sku));
      const sentFirst=trim(dartTrim(v.value1)), sentSecond=two?trim(dartTrim(v.value2)):"";
      if(!skuPattern.test(sentSku))fail("variantSkuInvalid",pid,"api");
      else if(v.sku!==canon(sentSku))fail("variantSkuWouldChange",pid,"api");
      if(!field(sentFirst,60)||!field(sentSecond,60,two?1:0))
        fail("variantLabelsInvalid",pid,"api");
      if(v.value1!==sentFirst||v.value2!==sentSecond)
        fail("variantLabelsWouldChange",pid,"api");
      if(!image(v.imageKey))fail("imageKeyInvalid",pid);
      add(combinations,JSON.stringify([sentFirst.toLowerCase(),sentSecond.toLowerCase()]),v.id);
    }
    for(const ids of combinations.values())if(ids.length>1){
      problems.duplicateVariantRows+=ids.length;apiBlocked.add(pid);
    }
  }
  for(const ids of skuRows.values())if(ids.length>1){
    problems.duplicateSkuRows+=ids.length;
    // The editor resubmits a product and its own variants. Cross-family
    // collisions are a catalog problem, not necessarily an edit blocker.
    const local=new Map();
    for(const pid of ids)local.set(pid,(local.get(pid)??0)+1);
    for(const [pid,n] of local)if(n>1&&productById.has(pid))apiBlocked.add(pid);
  }
  return {counts:{groups:groups.length,products:products.length,details:details.length,variants:variants.length,
    sellableIdentities,activeSellable,inheritedPrices,hiddenFamilies,zeroEffectivePrice},
    problems,appBlockedProducts:appBlocked.size,appOrApiBlockedProducts:apiBlocked.size};
}

export async function auditCatalog(client,plan=reviewedPlan()) {
  const tx=await client.transaction("read");
  try {
    const state=await inspect(tx,plan);
    if(state.state!=="INITIALIZED"||state.catalog!==true)
      throw new Error("Catalog schema or receipts not verified.");
    const groups=(await tx.execute("SELECT id,name,active,sortOrder FROM product_groups")).rows;
    const products=(await tx.execute("SELECT id,groupId,sku,name,unit,priceVnd,active,imageKey FROM products")).rows;
    const details=(await tx.execute("SELECT productId,description,optionName1,optionName2 FROM product_details")).rows;
    const variants=(await tx.execute("SELECT id,productId,sku,value1,value2,priceVnd,active,sortOrder,imageKey FROM product_variants")).rows;
    const result=auditCatalogRows(groups,products,details,variants);
    // Keep the existing audit usable on older schema baselines. Do not infer
    // that missing pack/order/home tables mean there are no references.
    result.packaging=state.packs&&state.ordering&&state.home
      ? await auditPackaging(tx,groups,products,variants)
      : {unavailable:true};
    await tx.rollback();
    return result;
  } finally {tx.close();}
}

async function main(){
  if(process.argv.length!==2)throw new Error("Unexpected arguments.");
  // The existing maintenance launcher supplies only the resolved database JWT
  // via a private stdin pipe, never the original platform credential or argv.
  const token=databaseToken(readFileSync(0,"utf8"));
  const client=createClient({url:TARGET,authToken:token,intMode:"bigint"});
  try{
    console.log("Catalog audit counts only: "+JSON.stringify(await auditCatalog(client)));
  }finally{client.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{
  console.error("Catalog audit failed ("+safeDiagnostic(error)+"). No catalog writes.");
  process.exitCode=1;
});
