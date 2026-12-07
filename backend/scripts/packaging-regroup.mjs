// LOT BB-02: one-time regroup of existing, audited packaging SKUs.
// All business rows remain inside the fixed database connection. No source
// workbook, private SKU list, prices or IDs are accepted as command arguments.
import {createHash} from "node:crypto";
import {classify,scopedRetail,readPackagingReferences} from "./packaging-audit.mjs";
import {inspect,reviewedPlan} from "./turso-production.mjs";

const config=Object.freeze({
  blackStraws:["Ống hút đen","Kích thước",3,2],
  whiteStraws:["Ống hút trắng","Kích thước",3,3],
  blackWrappedStraws:["Ống hút đen bọc màng","Kích thước",2,0],
  whiteWrappedStraws:["Ống hút trắng bọc màng","Kích thước",3,3],
  ukpCups:["Ly UKP","Dung tích",3,3],
  longSpoons:["Muỗng dài","Màu sắc",6,6],
  shortSpoons:["Muỗng ngắn","Màu sắc",5,5],
  doubleSpoons:["Muỗng dài đôi","Màu sắc",2,2],
  horizontalCupBags:["Bao ly ngang","Quy cách",2,0],
  sealingRolls:["Cuộn ép","Loại",2,1],
});
const columns={
  product_groups:["id","name","active","sortOrder","createdAt","updatedAt"],
  products:["id","groupId","sku","name","unit","priceVnd","imageKey","active","createdAt","updatedAt"],
  product_details:["productId","description","optionName1","optionName2"],
  product_variants:["id","productId","sku","value1","value2","priceVnd","imageKey","active","sortOrder"],
  product_packs:["cartonProductId","baseProductId","baseVariantId","unitsPerCarton"],
};
const required=(ok,reason)=>{if(!ok)throw new Error("Packaging regroup refused: "+reason);};
const hash=s=>createHash("sha256").update(s).digest("hex");
const canon=s=>String(s).replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,"").replace(/[a-z]/g,c=>c.toUpperCase());
const enabled=x=>x===1||x===1n;
const validFlag=x=>enabled(x)||x===0||x===0n;
const validPrice=x=>(typeof x==="bigint"||Number.isSafeInteger(x))&&x>=0&&x<=1_000_000_000_000;
const skuPattern=/^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const idPattern=/^[A-Za-z0-9_-]{1,100}$/;
const imagePattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const numericText=x=>typeof x==="number"||typeof x==="bigint"?String(x):x;
const ordered=(rows,key)=>[...rows].sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);

export async function packagingSnapshot(db){
  const snapshot={};
  for(const [table,fields] of Object.entries(columns)){
    const result=await db.execute("SELECT "+fields.join(",")+" FROM "+table);
    snapshot[table]=result.rows.map(row=>Object.fromEntries(fields.map(k=>[k,row[k]])));
  }
  return snapshot;
}
export function packagingDigest(snapshot){
  return hash(JSON.stringify(Object.entries(columns).map(([table,fields])=>
    ordered(snapshot[table],fields[0]).map(row=>fields.map(k=>numericText(row[k]))))));
}
function optionLabel(key,value){
  if(key.endsWith("Straws"))return "Phi "+value;
  if(key==="ukpCups")return value+" ml";
  if(key==="horizontalCupBags")return value+" ly";
  const labels={DEN:"Đen",TRANG:"Trắng",DO:"Đỏ",HONG:"Hồng",VANG:"Vàng",XANH:"Xanh",HINH:"Hình",TRONG:"Trong"};
  const label=labels[value];
  required(typeof label==="string","unrecognized option");
  return label;
}
function parentDescription(children,details){
  const notes=children.map(({product,label})=>({label,description:details.get(product.id)?.description??""}));
  required(notes.every(n=>typeof n.description==="string"&&n.description.length<=1000),"invalid existing description");
  const distinct=new Set(notes.map(n=>n.description));
  const result=distinct.size===1?notes[0].description:notes.filter(n=>n.description.length).map(n=>n.label+": "+n.description).join("\n");
  required(result.length<=1000,"combined description exceeds existing editor limit");
  return result;
}

// Pure deterministic plan. The expected counts pin the reviewed live audit;
// ambiguous, newly matched, incomplete or already converted sets fail closed.
export function buildPackagingRegroup(snapshot,stamp,expected={retail:40,matched:31,cartons:28,families:config}){
  const {product_groups:groups,products,product_details:details,product_variants:variants,product_packs:packs}=snapshot;
  const retail=scopedRetail(groups,products,packs);
  const groupIds=new Set(retail.map(p=>p.groupId));
  required(groupIds.size===1&&retail.length===expected.retail,"category inventory differs from audit");
  const groupId=retail[0]?.groupId;
  required(enabled(groups.find(g=>g.id===groupId)?.active),"category inactive");
  const productsById=new Map(products.map(p=>[p.id,p]));
  const detailById=new Map(details.map(d=>[d.productId,d]));
  const byFamily=new Map(Object.keys(expected.families).map(k=>[k,[]]));
  const retailIds=new Set(retail.map(p=>p.id));
  const scopedPacks=packs.filter(p=>retailIds.has(p.baseProductId));
  required(scopedPacks.length===expected.cartons,"pack inventory differs from audit");
  const usedIds=new Set([...products,...variants].map(p=>p.id));
  const codes=new Set();
  for(const row of [...products,...variants]){
    const c=canon(row.sku);
    required(c&&!codes.has(c),"duplicate or empty existing SKU");
    codes.add(c);
  }
  for(const p of retail){
    const match=classify(p.name);
    if(!match||!byFamily.has(match.rule.key))continue;
    required(match.option!==null&&!variants.some(v=>v.productId===p.id),"existing or ambiguous family");
    const d=detailById.get(p.id);
    required(!d||(!d.optionName1&&!d.optionName2),"source already has option metadata");
    required(idPattern.test(p.id)&&skuPattern.test(p.sku)&&validPrice(p.priceVnd)&&validFlag(p.active)&&
      (p.imageKey===null||imagePattern.test(p.imageKey)),"invalid source identity, price or image");
    const variantId="td-bbv-"+p.id;
    required(idPattern.test(variantId)&&!usedIds.has(variantId),"legacy alias identity conflict");
    usedIds.add(variantId);
    byFamily.get(match.rule.key).push({product:p,rule:match.rule,option:match.option,
      label:optionLabel(match.rule.key,match.option),variantId});
  }
  const allChildren=[...byFamily.values()].flat();
  required(allChildren.length===expected.matched,"matched SKU count differs from audit");
  const sourceIds=new Set(allChildren.map(c=>c.product.id));
  const newParents=[],newDetails=[],newVariants=[],movedPacks=[];
  for(const [key,children] of byFamily){
    const [name,optionName1,count,packCount]=expected.families[key];
    const actualPacks=scopedPacks.filter(l=>children.some(c=>c.product.id===l.baseProductId));
    required(children.length===count&&new Set(children.map(c=>c.option)).size===count&&actualPacks.length===packCount,"family options or pack count changed");
    const rule=children[0]?.rule;
    required(rule&&rule.values.every(v=>children.some(c=>c.option===v)),"incomplete reviewed options");
    children.sort((a,b)=>rule.values.indexOf(a.option)-rule.values.indexOf(b.option));
    const unit=children[0].product.unit;
    required(children.every(c=>c.product.unit===unit),"mixed exact retail units");
    // Preserve every linked carton product row and conversion. The only
    // permitted link change is its retail product/variant foreign key.
    for(const child of children){
      const p=child.product;
      for(const link of actualPacks.filter(l=>l.baseProductId===p.id)){
        const carton=productsById.get(link.cartonProductId);
        required(link.baseVariantId===null&&carton&&carton.id!==p.id&&carton.groupId===groupId&&
          !sourceIds.has(carton.id)&&!variants.some(v=>v.productId===carton.id)&&
          validPrice(carton.priceVnd)&&validFlag(carton.active)&&Number.isSafeInteger(Number(link.unitsPerCarton))&&
          Number(link.unitsPerCarton)>=1&&Number(link.unitsPerCarton)<=1_000_000,"invalid existing pack relationship");
        required(!(p.priceVnd<=0&&enabled(p.active)&&enabled(carton.active)&&carton.priceVnd>0),
          "stopping a zero retail SKU would also hide a positive active carton");
      }
    }
    const digest=hash(JSON.stringify([groupId,key]));
    const parentId="td-bbp-"+digest.slice(0,32);
    const parentSku="TD-FAM-"+digest.slice(0,12).toUpperCase();
    required(!usedIds.has(parentId)&&!codes.has(parentSku),"new parent identity conflict");
    usedIds.add(parentId);codes.add(parentSku);
    const selling=children.filter(c=>enabled(c.product.active)&&c.product.priceVnd>0);
    const priceRows=selling.length?selling:children;
    const priceVnd=priceRows.reduce((min,c)=>c.product.priceVnd<min?c.product.priceVnd:min,priceRows[0].product.priceVnd);
    // Never inherit a sibling's photo for a variant that had no photo.
    const imageKey=children.every(c=>c.product.imageKey!==null)?children[0].product.imageKey:null;
    newParents.push({id:parentId,groupId,sku:parentSku,name,unit,priceVnd,imageKey,active:1,createdAt:stamp,updatedAt:stamp});
    newDetails.push({productId:parentId,description:parentDescription(children,detailById),optionName1,optionName2:null});
    for(const [sortOrder,child] of children.entries()){
      const p=child.product;
      newVariants.push({id:child.variantId,productId:parentId,sku:p.sku,value1:child.label,value2:"",
        priceVnd:p.priceVnd,imageKey:p.imageKey,active:enabled(p.active)&&p.priceVnd>0?1:0,sortOrder});
      for(const link of actualPacks.filter(l=>l.baseProductId===p.id)){
        movedPacks.push({...link,baseProductId:parentId,baseVariantId:child.variantId,oldBaseId:p.id});
      }
    }
  }
  const replacementLinks=new Map(movedPacks.map(({oldBaseId,...p})=>[p.cartonProductId,p]));
  const after={
    product_groups:groups,
    products:[...products.filter(p=>!sourceIds.has(p.id)),...newParents],
    product_details:[...details.filter(d=>!sourceIds.has(d.productId)),...newDetails],
    product_variants:[...variants,...newVariants],
    product_packs:packs.map(p=>replacementLinks.get(p.cartonProductId)??p),
  };
  return {sourceIds:[...sourceIds],newParents,newDetails,newVariants,movedPacks,after};
}

async function verifiedSnapshot(tx,plan){
  const state=await inspect(tx,plan);
  required(state.state==="INITIALIZED"&&state.packs&&state.ordering&&state.home&&state.salesPolish,"verified schema receipts required");
  required((await tx.execute("PRAGMA foreign_key_check")).rows.length===0,"foreign key check failed");
  return packagingSnapshot(tx);
}
async function ensureNoReferences(tx,ids){
  const refs=await readPackagingReferences(tx,ids);
  required(refs.malformedDocuments===0&&refs.references.length===0,"new or unreadable order/cart/home references");
}
export async function packagingPreflight(client,plan=reviewedPlan()){
  const tx=await client.transaction("read");
  try{
    const snapshot=await verifiedSnapshot(tx,plan);
    const change=buildPackagingRegroup(snapshot,new Date().toISOString());
    await ensureNoReferences(tx,change.sourceIds);
    await tx.rollback();
    return {families:change.newParents.length,retailSkus:change.newVariants.length,cartons:change.movedPacks.length};
  }finally{tx.close();}
}
function insert(table,row){
  const keys=columns[table];
  return {sql:"INSERT INTO "+table+" ("+keys.join(",")+") VALUES ("+keys.map(()=>"?").join(",")+")",args:keys.map(k=>row[k])};
}
async function exactOne(tx,stmt){
  const result=await tx.execute(stmt);
  required(result.rowsAffected===1,"unexpected affected row count");
}

// Fresh recovery digest is supplied only by the provider-verified private
// branch or independently verified operator backup path. Source comparison,
// preconditions, writes and exact readback run under one write transaction.
export async function regroupPackaging(client,recoveryDigest,plan=reviewedPlan(),expected){
  required(typeof recoveryDigest==="string"&&/^[a-f0-9]{64}$/.test(recoveryDigest),"verified recovery snapshot required");
  const tx=await client.transaction("write");
  let committed=false,change;
  try{
    const before=await verifiedSnapshot(tx,plan);
    required(packagingDigest(before)===recoveryDigest,"catalog changed since recovery snapshot");
    change=buildPackagingRegroup(before,new Date().toISOString(),expected);
    await ensureNoReferences(tx,change.sourceIds);
    for(const p of change.newParents)await exactOne(tx,insert("products",p));
    for(const d of change.newDetails)await exactOne(tx,insert("product_details",d));
    for(const v of change.newVariants)await exactOne(tx,insert("product_variants",v));
    for(const p of change.movedPacks)await exactOne(tx,{sql:"UPDATE product_packs SET baseProductId=?,baseVariantId=? WHERE cartonProductId=? AND baseProductId=? AND baseVariantId IS NULL AND unitsPerCarton=?",
      args:[p.baseProductId,p.baseVariantId,p.cartonProductId,p.oldBaseId,p.unitsPerCarton]});
    const priorDetails=new Set(before.product_details.map(d=>d.productId));
    for(const id of change.sourceIds){
      if(priorDetails.has(id))await exactOne(tx,{sql:"DELETE FROM product_details WHERE productId=?",args:[id]});
      // No business SKU is deleted: it now exists as the exact priced variant.
      // The former standalone row can be removed only after reference checks.
      await exactOne(tx,{sql:"DELETE FROM products WHERE id=?",args:[id]});
    }
    const readback=await verifiedSnapshot(tx,plan);
    required(packagingDigest(readback)===packagingDigest(change.after),"transaction readback mismatch");
    await tx.commit();
    committed=true;
  }finally{
    if(!committed)try{await tx.rollback();}catch{/* inspect outcome before any retry */}
    tx.close();
  }
  const check=await client.transaction("read");
  try{
    const actual=await verifiedSnapshot(check,plan);
    required(packagingDigest(actual)===packagingDigest(change.after),"post-commit readback changed; inspect before retry");
    await check.rollback();
  }finally{check.close();}
  return {families:change.newParents.length,retailSkus:change.newVariants.length,cartons:change.movedPacks.length};
}
