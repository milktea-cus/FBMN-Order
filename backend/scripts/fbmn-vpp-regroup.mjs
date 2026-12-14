// One-time data-only maintenance under the existing protected catalog command.
// No schema change, production deployment, app change or new provider credential.
import {createHash} from "node:crypto";
import {inspectBaseline} from "./fbmn-baseline.mjs";
import {VPP_MAP} from "./fbmn-vpp-regroup-map.mjs";

const DB="fbmn-order", URL="libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io";
const need=(v,m)=>{if(!v)throw Error(m);};
const hash=v=>createHash("sha256").update(v).digest("hex");
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):typeof v==="bigint"?Number(v):v;
const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
export const regroupDigest=hash("FBMN_VPP_REGROUP_V1\n"+JSON.stringify(VPP_MAP));
export const fingerprint=s=>hash(JSON.stringify(stable(s)));
// Exclude lifecycle state from the recovery receipt: a later pause must not
// prevent read-only diagnosis or change the fingerprint of the catalog itself.
export const catalogFingerprint=({access,...catalog})=>fingerprint(catalog);
const keys={product_groups:"id",products:"id",product_details:"productId",product_variants:"id",product_packs:"cartonProductId"};
const sorted=(rows,key)=>rows.sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);
function rows(result){return result.rows.map(r=>stable(Object.fromEntries(result.columns.map(k=>[k,r[k]]))));}
async function state(tx,plan,requireRunning=true){
 need((await inspectBaseline(tx,plan)).state==="INITIALIZED","regroup_schema");
 const s={};
 for(const [table,key] of Object.entries(keys))s[table]=sorted(rows(await tx.execute("SELECT * FROM "+table)),key);
 s.access=rows(await tx.execute("SELECT id,paused,revision FROM npp_access_state"));
 need(s.access.length===1&&s.access[0].id==="local"&&[0,1].includes(s.access[0].paused),"regroup_access_state");
 if(requireRunning)need(s.access[0].paused===0,"regroup_paused");
 return s;
}
export async function readState(client,plan,requireRunning=true){
 const tx=await client.transaction("read");
 try{const s=await state(tx,plan,requireRunning);await tx.commit();return s;}finally{tx.close();}
}
const canon=s=>s.trim().toUpperCase();
const skuValid=s=>typeof s==="string"&&/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(s);
const labelValid=s=>typeof s==="string"&&s.length>0&&s.length<=60&&s.trim()===s;
function familyIdentity(code,items){
 const sku="TD-FAM-"+hash("FBMN-VPP:"+code+":"+items.map(x=>x[0]).join(",")).slice(0,12).toUpperCase();
 return {sku,id:"fbmn-cat-product-"+hash(sku).slice(0,32)};
}
function insert(table,row){
 const cols=Object.keys(row);
 return {sql:"INSERT INTO "+table+" ("+cols.map(c=>'"'+c+'"').join(",")+") VALUES ("+cols.map(()=>"?").join(",")+")",args:cols.map(c=>row[c])};
}
export function planRegroup(before,map=VPP_MAP,now=new Date().toISOString()){
 const after=structuredClone(before), queries=[], moved=[], used=new Set();
 const groups=new Map(before.product_groups.map(g=>[g.id,g]));
 const products=new Map(before.products.map(p=>[p.id,p]));
 const details=new Map(before.product_details.map(d=>[d.productId,d]));
 const packIds=new Set(before.product_packs.map(p=>p.cartonProductId));
 const base=before.products.filter(p=>groups.get(p.groupId)?.line==="STATIONERY"&&!packIds.has(p.id));
 const baseBySku=new Map(base.map(p=>[p.sku,p]));
 const allCodes=new Set();
 for(const p of [...before.products,...before.product_variants]){
  const s=canon(p.sku);need(!allCodes.has(s),"regroup_duplicate_existing_sku");allCodes.add(s);
 }
 const groupIds=new Set(base.map(p=>p.groupId));
 need(!before.product_variants.some(v=>groupIds.has(products.get(v.productId)?.groupId)),"regroup_already_or_partial");
 need(base.length===map.reduce((n,f)=>n+f[2].length,0)&&baseBySku.size===base.length,"regroup_catalog_shape");
 let families=0,media=0,packCount=0;
 const existingIds=new Set(before.products.map(p=>p.id));
 const existingVariantIds=new Set(before.product_variants.map(v=>v.id));
 for(const [code,name,items] of map){
  need(Array.isArray(items)&&items.length>=1&&items.length<=40,"regroup_map");
  const members=items.map(([sku,label])=>{
   const p=baseBySku.get(sku),g=groups.get(p?.groupId),d=details.get(p?.id);
   need(skuValid(sku)&&!used.has(sku)&&p&&g?.code===code&&g.active===1&&p.active===1&&d&&d.optionName1===null&&d.optionName2===null,"regroup_map_source");
   need(typeof p.priceVnd==="number"&&Number.isSafeInteger(p.priceVnd)&&p.priceVnd>0&&p.priceVnd<=1_000_000_000_000,"regroup_price");
   need(items.length===1?label==="":labelValid(label),"regroup_map_label");
   used.add(sku);
   if(p.imageKey!==null||p.galleryJson!=="[]")media++;
   const links=before.product_packs.filter(x=>x.baseProductId===p.id);
   need(links.length===(sku==="W079"||items.length===1&&!links.length?0:1),"regroup_pack_shape");
   for(const link of links){
    const c=products.get(link.cartonProductId);
    need(c&&c.groupId===p.groupId&&link.baseVariantId===null&&Number.isSafeInteger(link.unitsPerCarton)&&link.unitsPerCarton>0&&link.unitsPerCarton<=1_000_000,"regroup_pack_shape");
    packCount++;
   }
   return {p,d,label,links};
  });
  families++;
  if(members.length===1){need(name==="","regroup_singleton");continue;}
  const first=members[0].p;
  need(typeof name==="string"&&name.length>0&&name.length<=160&&new Set(members.map(m=>m.label.toLowerCase())).size===members.length,"regroup_map_name");
  need(members.every(({p})=>p.groupId===first.groupId&&p.unit===first.unit&&p.retailEnabled===first.retailEnabled&&p.showUnitPrice===first.showUnitPrice),"regroup_mixed_policy");
  const {sku:familySku,id:familyId}=familyIdentity(code,items);
  need(!allCodes.has(familySku)&&!existingIds.has(familyId),"regroup_family_conflict");
  allCodes.add(familySku);existingIds.add(familyId);
  // A null variant image inherits its parent image for pack previews. Do not
  // give a photo-less SKU a sibling's image via that existing fallback.
  const familyImage=members.every(m=>m.p.imageKey!==null)?first.imageKey:null;
  const family={...first,id:familyId,sku:familySku,name,priceVnd:Math.min(...members.map(m=>m.p.priceVnd)),imageKey:familyImage,galleryJson:"[]",createdAt:now,updatedAt:now};
  // The existing schema has a family description, not a per-variant description.
  // Keep each full original description verbatim, explicitly keyed by old SKU.
  const description=members.map(({p,d})=>p.sku+": "+d.description).join("\n");
  need(description.length<=1000,"regroup_description_limit");
  const detail={productId:familyId,description,optionName1:"Chủ đề",optionName2:null};
  after.products.push(family);after.product_details.push(detail);
  queries.push(insert("products",family),insert("product_details",detail));
  for(const [sortOrder,{p,label,links}] of members.entries()){
   need(!existingVariantIds.has(p.id),"regroup_variant_id_conflict");
   existingVariantIds.add(p.id);
   const variant={id:p.id,productId:familyId,sku:p.sku,value1:label,value2:"",priceVnd:p.priceVnd,imageKey:p.imageKey,active:p.active,sortOrder,galleryJson:p.galleryJson};
   after.product_variants.push(variant);queries.push(insert("product_variants",variant));
   for(const link of links){
    const target=after.product_packs.find(l=>l.cartonProductId===link.cartonProductId);
    Object.assign(target,{baseProductId:familyId,baseVariantId:variant.id});
    queries.push({sql:"UPDATE product_packs SET baseProductId=?,baseVariantId=? WHERE cartonProductId=? AND baseProductId=? AND baseVariantId IS NULL",args:[familyId,variant.id,link.cartonProductId,p.id]});
   }
   after.product_details=after.product_details.filter(d=>d.productId!==p.id);
   after.products=after.products.filter(x=>x.id!==p.id);
   queries.push({sql:"DELETE FROM product_details WHERE productId=?",args:[p.id]},{sql:"DELETE FROM products WHERE id=?",args:[p.id]});
   moved.push(p.id);
  }
 }
 need(used.size===base.length,"regroup_map_incomplete");
 for(const [table,key] of Object.entries(keys))sorted(after[table],key);
 // Check the final global uniqueness and the exact conservation of sellable SKU data.
 const finalCodes=new Set();
 for(const p of [...after.products,...after.product_variants]){
  const s=canon(p.sku);need(!finalCodes.has(s),"regroup_duplicate_final_sku");finalCodes.add(s);
 }
 return {after,queries,moved,report:{sourceSku:base.length,families,variants:moved.length,packs:packCount,media}};
}
async function assertNoReferences(tx,moved){
 if(!moved.length)return;
 const result=await tx.execute({sql:"WITH moved(id) AS (SELECT value FROM json_each(?)) SELECT (SELECT COUNT(*) FROM order_items WHERE productId IN (SELECT id FROM moved)) + (SELECT COUNT(*) FROM customer_carts c WHERE EXISTS(SELECT 1 FROM moved WHERE instr(c.linesJson,moved.id)>0)) + (SELECT COUNT(*) FROM home_content h WHERE EXISTS(SELECT 1 FROM moved WHERE instr(h.draftJson,moved.id)>0 OR instr(COALESCE(h.publishedJson,''),moved.id)>0)) + (SELECT COUNT(*) FROM order_checkouts o WHERE EXISTS(SELECT 1 FROM moved WHERE instr(o.snapshotJson,moved.id)>0)) + (SELECT COUNT(*) FROM order_revisions o WHERE EXISTS(SELECT 1 FROM moved WHERE instr(o.beforeJson,moved.id)>0 OR instr(o.afterJson,moved.id)>0)) AS n",args:[JSON.stringify(moved)]});
 need(Number(result.rows[0]?.n)===0,"regroup_existing_references");
}
export async function checkRegroup(client,plan,map=VPP_MAP,now=new Date().toISOString()){
 const tx=await client.transaction("read");
 try{
  const before=await state(tx,plan),p=planRegroup(before,map,now);
  await assertNoReferences(tx,p.moved);await tx.commit();return {before,report:p.report};
 }finally{tx.close();}
}
// A completed-looking shape alone does not prove price/media conservation.
 // The receipt below compares the exact catalog fingerprint computed before
 // commit with the live read-only fingerprint, including all media and prices.
export function groupedShape(s,map=VPP_MAP){
 const groups=new Map(s.product_groups.map(g=>[g.id,g]));
 const products=new Map(s.products.map(p=>[p.id,p]));
 const bySku=new Map(s.products.map(p=>[p.sku,p]));
 const details=new Map(s.product_details.map(d=>[d.productId,d]));
 const packIds=new Set(s.product_packs.map(p=>p.cartonProductId));
 const vpp=s.products.filter(p=>groups.get(p.groupId)?.line==="STATIONERY"&&!packIds.has(p.id));
 const vppIds=new Set(vpp.map(p=>p.id));
 const variants=s.product_variants.filter(v=>vppIds.has(v.productId));
 const expected=new Set();
 if(vpp.length!==map.length||variants.length!==map.filter(f=>f[2].length>1).reduce((n,f)=>n+f[2].length,0))return false;
 for(const [code,name,items] of map){
  if(items.length===1){
   const p=bySku.get(items[0][0]);
   if(!p||!vppIds.has(p.id)||groups.get(p.groupId)?.code!==code||variants.some(v=>v.productId===p.id))return false;
   expected.add(p.id);continue;
  }
  const {sku,id}=familyIdentity(code,items),p=products.get(id),d=details.get(id);
  if(!p||p.sku!==sku||p.name!==name||!vppIds.has(id)||groups.get(p.groupId)?.code!==code||d?.optionName1!=="Chủ đề"||d.optionName2!==null)return false;
  const children=variants.filter(v=>v.productId===id);
  if(children.length!==items.length)return false;
  for(const [sortOrder,[childSku,label]] of items.entries()){
   const child=children.find(v=>v.sku===childSku);
   if(!child||child.value1!==label||child.value2!==""||child.sortOrder!==sortOrder||bySku.has(childSku)||products.has(child.id))return false;
   const links=s.product_packs.filter(l=>l.baseVariantId===child.id);
   if(links.length!==1||links[0].baseProductId!==id||products.get(links[0].cartonProductId)?.groupId!==p.groupId)return false;
  }
  if(s.product_packs.some(l=>l.baseProductId===id&&!children.some(v=>v.id===l.baseVariantId)))return false;
  expected.add(id);
 }
 return expected.size===vpp.length;
}
export async function inspectRegroup(client,plan,map=VPP_MAP,now=new Date().toISOString()){
 const tx=await client.transaction("read");
 try{
  const current=await state(tx,plan,false);
  const result={catalogFingerprint:catalogFingerprint(current),paused:current.access[0].paused===1};
  if(groupedShape(current,map)){
   await tx.commit();return {...result,status:"grouped_shape",written:false};
  }
  let p;
  try{
   p=planRegroup(current,map,now);
   await assertNoReferences(tx,p.moved);
  }catch(e){
   if(!/^regroup_[a-z_]+$/.test(e?.message??""))throw e;
   await tx.commit();return {...result,status:"reconciliation_required",reason:e.message,written:false};
  }
  await tx.commit();return {...result,...p.report,status:"unapplied",written:false};
 }finally{tx.close();}
}
export async function applyRegroup(client,plan,expected,map=VPP_MAP,now=new Date().toISOString(),onPrepared=()=>{}){
 const tx=await client.transaction("write");let committed=false,expectedAfter;
 try{
  const before=await state(tx,plan);
  need(fingerprint(before)===expected,"regroup_changed_since_backup");
  const p=planRegroup(before,map,now);
  await assertNoReferences(tx,p.moved);
  // Keep the entire operation in one transaction, but batch remote calls.
  for(let i=0;i<p.queries.length;i+=50){
   const batch=p.queries.slice(i,i+50),results=await tx.batch(batch);
   need(results.length===batch.length&&results.every(result=>result.rowsAffected===1),"regroup_write_count");
  }
  const after=await state(tx,plan);
  need(equal(p.after,after),"regroup_transaction_readback");
  // Emit only hashes, not source data, before the possibly ambiguous commit.
  // The protected read-only check can later confirm the exact committed state.
  onPrepared({before:catalogFingerprint(before),expectedAfter:catalogFingerprint(p.after)});
  await tx.commit();committed=true;expectedAfter=p.after;
  need(catalogFingerprint(expectedAfter)===catalogFingerprint(await readState(client,plan,false)),"regroup_postcommit_readback");
  return p.report;
 }catch(e){if(!committed){try{await tx.rollback();}catch{}}throw e;}finally{tx.close();}
}
export async function runRegroup(env,command,{provider,platform,readToken,recheck,baselinePlan}){
 need(command.digest===regroupDigest&&["check","publish"].includes(command.mode),"regroup_command");
 const plan=baselinePlan(),{createClient}=await import("@libsql/client");
 let p,source,token;
 if(command.mode==="check"){
  need(!env.FBMN_TURSO_PLATFORM_TOKEN,"regroup_credential");
  token=readToken(env.FBMN_CATALOG_READ_TOKEN);
 }else{
  need(!env.FBMN_CATALOG_READ_TOKEN,"regroup_credential");
  p=await provider(platform(env.FBMN_TURSO_PLATFORM_TOKEN));
  source=await p.info(DB);token=await p.jwt(DB,true);
 }
 const ro=createClient({url:URL,authToken:token});
 let before,report;
 try{
  if(command.mode==="check"){console.log("FBMN VPP regroup "+JSON.stringify(await inspectRegroup(ro,plan)));return;}
  ({before,report}=await checkRegroup(ro,plan));
 }finally{ro.close();}
 need(report.sourceSku===136&&report.families===52&&report.packs===135,"regroup_catalog_shape");
 need(/^[0-9]{1,20}$/.test(env.GITHUB_RUN_ID??""),"regroup_command");
 const backupName="fbmn-order-cat-backup-"+env.GITHUB_RUN_ID;
 const backup=await p.backup(backupName,source);
 console.log("FBMN VPP backup created "+backupName);
 const copy=createClient({url:"libsql://"+backup.hostname,authToken:await p.jwt(backup.name,true)});
 try{need(equal(before,await readState(copy,plan)),"regroup_backup_mismatch");}finally{copy.close();}
 need(equal(recheck(env),command),"regroup_command");
 const rw=createClient({url:URL,authToken:await p.jwt(DB,false)});
 try{
  const result=await applyRegroup(rw,plan,fingerprint(before),VPP_MAP,new Date().toISOString(),receipt=>console.log("FBMN VPP prepared "+JSON.stringify({...receipt,backup:backupName,mapping:regroupDigest})));
  console.log("FBMN VPP regroup "+JSON.stringify({...result,written:true,backup:backupName}));
 }finally{rw.close();}
}
