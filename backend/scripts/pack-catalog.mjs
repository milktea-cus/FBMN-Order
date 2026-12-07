// Only a pinned, private source payload can authorize this one-time data import.
// No HTTP endpoint. The exact reviewed production revision must be explicitly armed.
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {inspect,reviewedPlan,PACK_CATALOG_DIGEST,PACK_CATALOG_STAGE,PACK_CATALOG_ACTIVATE} from "./turso-production.mjs";
const production=Object.freeze({sha256:PACK_CATALOG_DIGEST,count:647,active:638,positiveActive:185});
const hash=value=>createHash("sha256").update(value).digest("hex");
const sku=s=>typeof s==="string"&&/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(s);
const canonical=s=>String(s).replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,"").replace(/[a-z]/g,c=>c.toUpperCase());
const unit=s=>typeof s==="string"&&s.length>0&&s.length<=40&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
const packUnits=new Set(["Thùng","Cây","Bao"]);
const price=n=>Number.isSafeInteger(n)&&n>=0&&n<=1_000_000_000_000;
const require=(ok,message)=>{if(!ok)throw new Error(message);};
export function decodePackCommand(raw,revision,expected=production){
  require(typeof raw==="string"&&raw.length<=8192,"Invalid private pack catalog configuration.");
  // Storing the compressed payload is NOT permission to write. An unarmed
  // payload and disabled setting are no-ops; stale SHA-bound commands cannot
  // write on future deployments.
  if(raw==="disabled"||/^H4sI[A-Za-z0-9+/=]+$/.test(raw))return null;
  const match=/^(stage|activate):([a-f0-9]{40}):([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  require(match,"Invalid private pack import command.");
  if(match[2]!==revision)return null;
  let bytes;
  try{bytes=gunzipSync(Buffer.from(match[3],"base64"),{maxOutputLength:100_000});}
  catch{throw new Error("Invalid compressed pack catalog.");}
  require(hash(bytes)===expected.sha256,"Private pack catalog digest mismatch.");
  let data;
  try{data=JSON.parse(bytes.toString("utf8"));}catch{throw new Error("Invalid private pack catalog JSON.");}
  require(data?.format===1&&Array.isArray(data.rows)&&data.rows.length===expected.count,"Invalid pack catalog shape.");
  const bases=new Set(),cartons=new Set();
  let active=0,positiveActive=0;
  for(const row of data.rows){
    require(Array.isArray(row)&&row.length===7,"Invalid pack catalog row.");
    const [base,carton,baseUnit,packUnit,factor,p,enabled]=row;
    require(sku(base)&&sku(carton)&&base!==carton&&!bases.has(base)&&!cartons.has(carton)&&unit(baseUnit)&&
      packUnits.has(packUnit)&&Number.isInteger(factor)&&factor>=1&&factor<=1_000_000&&
      (p===null||price(p))&&typeof enabled==="boolean","Invalid or duplicate pack catalog row.");
    bases.add(base);cartons.add(carton);
    if(enabled){active++;if((p??0)>0)positiveActive++;}
  }
  require([...bases].every(s=>!cartons.has(s))&&active===expected.active&&positiveActive===expected.positiveActive,
    "Pack catalog counts or identities mismatch.");
  return {mode:match[1],digest:expected.sha256,rows:data.rows};
}
async function snapshot(db){
  const r=await db.batch([
    "SELECT id,groupId,sku,name,unit,priceVnd,imageKey,active FROM products",
    "SELECT id,productId,sku,value1,value2,imageKey,active FROM product_variants",
    "SELECT id,active FROM product_groups",
    "SELECT cartonProductId,baseProductId,baseVariantId,unitsPerCarton FROM product_packs"
  ]);
  return r.map(x=>x.rows);
}
function indexes([products,variants,groups,links]){
  const byId=new Map(products.map(p=>[p.id,p])),groupById=new Map(groups.map(g=>[g.id,g])),
    byCarton=new Map(links.map(l=>[l.cartonProductId,l])),children=new Map(),bySku=new Map(),packCounts=new Map();
  for(const p of products){const key=canonical(p.sku);const list=bySku.get(key)??[];list.push({product:p,variant:null});bySku.set(key,list);}
  for(const v of variants){
    const list=children.get(v.productId)??[];list.push(v);children.set(v.productId,list);
    const key=canonical(v.sku);const matches=bySku.get(key)??[];matches.push({product:byId.get(v.productId),variant:v});bySku.set(key,matches);
  }
  for(const l of links)packCounts.set(l.baseProductId,(packCounts.get(l.baseProductId)??0)+1);
  return {byId,groupById,byCarton,children,bySku,packCounts};
}
const equal=(a,b)=>a&&Object.keys(b).every(k=>typeof b[k]==="number"?Number(a[k])===b[k]:a[k]===b[k]);
function candidate(ix,row,digest){
  const [baseSku,cartonSku,baseUnit,unit,factor,rawPrice,sourceActive]=row;
  const hits=ix.bySku.get(baseSku)??[];
  if(hits.length!==1)return {skip:hits.length?"ambiguousBase":"missingBase"};
  const {product:p,variant:v}=hits[0],g=p&&ix.groupById.get(p.groupId);
  if(!p||!g||ix.byCarton.has(p.id)||(!v&&(ix.children.get(p.id)?.length??0)>0)||
     (v?v.sku:p.sku)!==baseSku)return {skip:"invalidBase"};
  // Never reinterpret a source case factor when the live retail unit differs.
  if(p.unit!==baseUnit)return {skip:"unitMismatch"};
  const name=[p.name,v?.value1,v?.value2].filter(Boolean).join(" · ");
  if(!name||name.length>160)return {skip:"invalidName"};
  const id="td-pack-"+hash(JSON.stringify([digest,p.id,v?.id??null,cartonSku])).slice(0,32);
  const product={id,groupId:p.groupId,sku:cartonSku,name,unit,priceVnd:rawPrice??0,imageKey:v?.imageKey??p.imageKey,active:0};
  const link={cartonProductId:id,baseProductId:p.id,baseVariantId:v?.id??null,unitsPerCarton:factor};
  return {product,link,eligible:sourceActive&&product.priceVnd>0&&Number(g.active)===1&&Number(p.active)===1&&(!v||Number(v.active)===1)};
}
function insert(table,rows,stamp){
  if(!rows.length)return [];
  const cols=Object.keys(rows[0]);if(stamp)cols.push("updatedAt");
  const sql="INSERT INTO "+table+" ("+cols.map(c=>'"'+c+'"').join(",")+") VALUES ";
  const marks="("+cols.map(()=>"?").join(",")+")";
  const steps=[];
  for(let i=0;i<rows.length;i+=40){
    const batch=rows.slice(i,i+40);
    steps.push({sql:sql+batch.map(()=>marks).join(","),args:batch.flatMap(r=>cols.map(c=>c==="updatedAt"?stamp:r[c]))});
  }
  return steps;
}
function planRows(current,command){
  const ix=indexes(current),products=[],links=[],activate=[];
  const counts={source:command.rows.length,staged:0,eligible:0,activated:0,missingBase:0,ambiguousBase:0,invalidBase:0,unitMismatch:0,invalidName:0,conflict:0,limit:0,notEligible:0};
  for(const row of command.rows){
    const c=candidate(ix,row,command.digest);
    if(c.skip){counts[c.skip]++;continue;}
    const {product:p,link:l,eligible}=c;
    const hits=ix.bySku.get(p.sku)??[];
    if(command.mode==="stage"){
      // No adoption of pre-existing SKU or ID, no update, even if it looks
      // identical. Only our freshly inserted rows can later activate.
      if(hits.length||ix.byId.has(p.id)){counts.conflict++;continue;}
      const n=ix.packCounts.get(l.baseProductId)??0;
      if(n>=200){counts.limit++;continue;}
      ix.packCounts.set(l.baseProductId,n+1);
      products.push(p);links.push(l);counts.staged++;if(eligible)counts.eligible++;
    }else{
      if(!eligible){counts.notEligible++;continue;}
      // The exact deterministic one-time ID and inactive staged price, link,
      // current group/name/unit and image must still agree. No re-link/recreate.
      if(hits.length!==1||hits[0].variant||!equal(hits[0].product,p)||
        !equal(ix.byCarton.get(p.id),l)||(ix.children.get(p.id)?.length??0)>0){counts.conflict++;continue;}
      activate.push(p);counts.eligible++;
    }
  }
  return {products,links,activate,counts};
}
async function state(db,plan){
  const s=await inspect(db,plan);
  require(s.state==="INITIALIZED"&&s.packs===true,"Verified pack migration receipt required.");
  require((await db.execute("PRAGMA foreign_key_check")).rows.length===0,"Existing foreign-key violation.");
  return s;
}
export async function importPackCatalog(client,command,plan=reviewedPlan()){
  require(command&&(command.mode==="stage"||command.mode==="activate")&&
    command.digest===(plan.packCatalogDigest??PACK_CATALOG_DIGEST),"Unreviewed pack catalog command.");
  const tx=await client.transaction("write");let committed=false;
  try{
    const before=await state(tx,plan);
    const done=command.mode==="stage"?before.packCatalogStaged:before.packCatalogActivated;
    if(done){await tx.rollback();return {alreadyApplied:true};}
    require(command.mode==="stage"||before.packCatalogStaged===true,"Stage receipt required before activation.");
    const p=planRows(await snapshot(tx),command);
    const stamp=new Date().toISOString();
    if(command.mode==="stage"){
      const statements=[...insert("products",p.products,stamp),...insert("product_packs",p.links)];
      if(statements.length)await tx.batch(statements);
      const after=indexes(await snapshot(tx));
      require(p.products.every(r=>equal(after.byId.get(r.id),r))&&
        p.links.every(r=>equal(after.byCarton.get(r.cartonProductId),r)),"Pack stage readback mismatch.");
    }else{
      // Bounded, parameterized updates of only the verified staged IDs. No
      // retail row or pre-existing independently created pack can be activated.
      const statements=[];
      for(let i=0;i<p.activate.length;i+=40){
        const ids=p.activate.slice(i,i+40).map(r=>r.id);
        statements.push({sql:"UPDATE products SET active=1,updatedAt=? WHERE active=0 AND id IN ("+ids.map(()=>"?").join(",")+")",args:[stamp,...ids]});
      }
      if(statements.length)await tx.batch(statements);
      const after=indexes(await snapshot(tx));
      require(p.activate.every(r=>equal(after.byId.get(r.id),{...r,active:1})),"Pack activation readback mismatch.");
      p.counts.activated=p.activate.length;
    }
    const receipt=command.mode==="stage"?PACK_CATALOG_STAGE:PACK_CATALOG_ACTIVATE;
    await tx.execute({sql:"INSERT INTO tando_schema_migrations(migration,sha256) VALUES (?,?)",args:[receipt,command.digest]});
    const after=await state(tx,plan);
    require(command.mode==="stage"?after.packCatalogStaged:after.packCatalogActivated,"Pack catalog receipt readback mismatch.");
    await tx.commit();committed=true;
    const verified=await state(client,plan);
    require(command.mode==="stage"?verified.packCatalogStaged:verified.packCatalogActivated,"Pack catalog post-commit receipt missing.");
    return p.counts;
  }catch(e){if(!committed)try{await tx.rollback();}catch{}throw e;}
  finally{tx.close();}
}
