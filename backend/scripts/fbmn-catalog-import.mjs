// Protected, create-only FBMN catalog maintenance. No legacy target, arbitrary SQL
// or provider credential/data logging. Existing business/API paths are unchanged.
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";
import {baselinePlan,inspectBaseline} from "./fbmn-baseline.mjs";
import {regroupDigest,runRegroup} from "./fbmn-vpp-regroup.mjs";

const HOST="fbmn-order-milktea.aws-ap-southeast-1.turso.io";
const URL="libsql://"+HOST, ORG="milktea", DB="fbmn-order";
const PATH="/v1/organizations/"+ORG+"/databases";
const MAX_PRICE=1_000_000_000_000;
const IMAGE_ORIGIN="https://fbmn-order-images.milktea-cus.workers.dev";
// Match the existing Order product read/write media contract (JPEG only).
const MEDIA=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const SHA=/^[a-f0-9]{64}$/;
const SKU=/^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const FIELDS=["line","groupCode","groupName","sku","name","unit","priceVnd","retailEnabled","active","theme","themeSku","themePriceVnd","themeActive","packSku","packUnit","unitsPerCarton","packPriceVnd","packActive","imageKey","galleryKeys","themeImageKey","themeGalleryKeys","description"];
const TABLES={
 product_groups:["id","code","name","line","active","sortOrder"],
 products:["id","groupId","sku","name","unit","priceVnd","imageKey","galleryJson","retailEnabled","active"],
 product_details:["productId","description","optionName1","optionName2"],
 product_variants:["id","productId","sku","value1","value2","priceVnd","imageKey","galleryJson","active","sortOrder"],
 product_packs:["cartonProductId","baseProductId","baseVariantId","unitsPerCarton"]
};
const PK={product_groups:"id",products:"id",product_details:"productId",product_variants:"id",product_packs:"cartonProductId"};
const hash=s=>createHash("sha256").update(s).digest("hex");
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const need=(ok,code)=>{if(!ok)throw new Error(code);};
const canon=v=>String(v).trim().toUpperCase();
const id=(kind,key)=>"fbmn-cat-"+kind+"-"+hash(key).slice(0,32);
const clean=(s,max,min=1)=>typeof s==="string"&&s.length>=min&&s.length<=max&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
function amount(s,min=1,max=MAX_PRICE){
 need(typeof s==="string"&&/^[0-9]{1,13}$/.test(s),"payload_amount");
 const n=Number(s);need(Number.isSafeInteger(n)&&n>=min&&n<=max,"payload_amount");return n;
}
function sku(s){need(typeof s==="string"&&SKU.test(s),"payload_sku");return s;}
function bool(s){need(s==="0"||s==="1","payload_flag");return Number(s);}
export function decodePayload(encoded,digest){
 need(typeof encoded==="string"&&encoded.length>0&&encoded.length<=48000&&/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)&&SHA.test(digest),"payload_missing_or_invalid");
 let raw;try{raw=gunzipSync(Buffer.from(encoded,"base64"),{maxOutputLength:262144});}catch{throw Error("payload_invalid");}
 need(hash(raw)===digest,"payload_digest");
 let p;try{p=JSON.parse(raw.toString("utf8"));}catch{throw Error("payload_invalid");}
 need(p&&equal(Object.keys(p).sort(),["effectiveDate","format","rows"])&&[1,2].includes(p.format)&&/^\d{4}-\d{2}-\d{2}$/.test(p.effectiveDate)&&!isNaN(Date.parse(p.effectiveDate+"T00:00:00+07:00"))&&new Date(Date.parse(p.effectiveDate+"T00:00:00Z")).toISOString().slice(0,10)===p.effectiveDate&&Array.isArray(p.rows)&&p.rows.length>=1&&p.rows.length<=300,"payload_invalid");
 return p;
}
function normal(row,columns){return Object.fromEntries(columns.map(k=>[k,typeof row[k]==="bigint"?Number(row[k]):row[k]]));}
function ordered(rows,table){const cols=TABLES[table];return rows.map(r=>normal(r,cols)).sort((a,b)=>String(a[PK[table]]).localeCompare(String(b[PK[table]]),"en"));}
async function readNppAccess(db){
 const rows=(await db.execute("SELECT id,paused,revision FROM npp_access_state")).rows;
 const state=rows[0];
 need(rows.length===1&&state.id==="local"&&(state.paused===0||state.paused===1||state.paused===0n||state.paused===1n)&&
  Number.isSafeInteger(Number(state.revision))&&Number(state.revision)>=1,"npp_state_invalid");
 return {paused:Number(state.paused),revision:Number(state.revision)};
}
function requireNppRunning(snapshot){
 need(snapshot.nppAccess?.paused===0,"npp_paused");
}
export async function snapshot(db){
 // Bind the backup and subsequent write to the lifecycle revision as well
 // as the catalog. A pause/resume during backup must not silently authorize
 // a write under an obsolete Control decision.
 const result={nppAccess:await readNppAccess(db)};
 for(const [table,columns] of Object.entries(TABLES)){
  result[table]=ordered((await db.execute("SELECT "+columns.join(",")+" FROM "+table)).rows,table);
 }
 return result;
}
export const catalogDigest=s=>hash(JSON.stringify(s));
function media(row){
 const key=row.imageKey;
 const gallery=row.galleryKeys?row.galleryKeys.split("|"):[];
 // Explicitly empty media is allowed; a gallery without a primary image is not.
 if(key===""&&row.galleryKeys==="")return {imageKey:null,galleryJson:"[]"};
 need(typeof key==="string"&&MEDIA.exec(key)?.[0]===key&&gallery.length<=12&&
  gallery.every(k=>MEDIA.exec(k)?.[0]===k)&&new Set(gallery).size===gallery.length&&
  !gallery.includes(key),"payload_image");
 return {imageKey:key,galleryJson:JSON.stringify(gallery)};
}
// Verify only immutable references at the fixed Order image origin.
export async function verifyPayloadImages(payload,request=fetch){
 if(payload.format!==2)return;
 const keys=[...new Set(payload.rows.flatMap(row=>{
  const m=media(row);return m.imageKey===null?[]:[m.imageKey,...JSON.parse(m.galleryJson)];
 }))];
 for(let i=0;i<keys.length;i+=8){
  await Promise.all(keys.slice(i,i+8).map(async key=>{
   let response;
   try{
    response=await request(IMAGE_ORIGIN+"/v1/images/"+key,{method:"HEAD",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
    const length=response.headers.get("content-length");
    need(response.status===200&&!response.redirected&&response.headers.get("content-type")==="image/jpeg"&&
      (length===null||/^[1-9][0-9]{0,6}$/.test(length)&&Number(length)<=2*1024*1024),"payload_image_unavailable");
   }catch{throw Error("payload_image_unavailable");}
   finally{await response?.body?.cancel().catch(()=>{});}
  }));
 }
}
export function desired(payload,current,mode){
 need(["check","publish"].includes(mode),"invalid_mode");
 const modern=payload.format===2;
 need(modern||payload.format===1||payload.format===undefined,"payload_invalid");
 const groups=new Map(),families=new Map(),codes=new Set();
 const reserve=s=>{need(!codes.has(s),"payload_duplicate_sku");codes.add(s);};
 const desired=Object.fromEntries(Object.keys(TABLES).map(t=>[t,[]]));
 for(const row of payload.rows){
  need(row&&typeof row==="object"&&!Array.isArray(row)&&equal(Object.keys(row).sort(),[...FIELDS].sort())&&Object.values(row).every(x=>typeof x==="string"),"payload_columns");
  // Format 1 keeps the original notebook contract. Format 2 imports
  // independent source SKUs; no variant identity is inferred from photos.
  const hasPack=!!row.packSku;
  let parentMedia={imageKey:null,galleryJson:"[]"};
  if(modern){
   need(["NOTEBOOK","STATIONERY"].includes(row.line)&&clean(row.unit,40)&&row.unit!=="Thùng"&&
    row.active==="1"&&[row.theme,row.themeSku,row.themePriceVnd,row.themeActive,row.themeImageKey,row.themeGalleryKeys].every(x=>x===""),"payload_sale_policy");
   const retail=bool(row.retailEnabled);
   if(row.line==="NOTEBOOK")need(row.unit==="Quyển"&&retail===0&&hasPack&&row.packUnit==="Thùng"&&row.packActive==="1","payload_sale_policy");
   else{
    need(hasPack||retail===1,"payload_sale_policy");
    if(hasPack)need(["Thùng","Cây","Bao","Hộp"].includes(row.packUnit)&&
      ["0","1"].includes(row.packActive)&&(retail===1||row.packActive==="1"),"payload_sale_policy");
   }
   if(!hasPack)need([row.packUnit,row.unitsPerCarton,row.packPriceVnd,row.packActive].every(x=>x===""),"payload_sale_policy");
   parentMedia=media(row);
  }else{
   need(row.line==="NOTEBOOK"&&row.unit==="Quyển"&&row.retailEnabled==="0"&&row.active==="1"&&row.packUnit==="Thùng"&&row.packActive==="1"&&[row.imageKey,row.galleryKeys,row.themeImageKey,row.themeGalleryKeys].every(x=>x===""),"payload_sale_policy");
  }
  need(/^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(row.groupCode)&&clean(row.groupName,120)&&clean(row.name,160)&&clean(row.description,1000,0),"payload_text");
  const g={code:row.groupCode,name:row.groupName,line:row.line};
  const previous=groups.get(g.code);
  if(previous)need(equal(previous,g),"payload_group_conflict");
  else{need(![...groups.values()].some(x=>canon(x.name)===canon(g.name)),"payload_group_conflict");groups.set(g.code,g);}
  const baseSku=sku(row.sku),basePrice=amount(row.priceVnd);
  const parent={sku:baseSku,groupCode:g.code,name:row.name,unit:row.unit,priceVnd:basePrice,description:row.description,retailEnabled:bool(row.retailEnabled),...parentMedia};
  const hasTheme=!!row.theme;
  let f=families.get(baseSku);
  if(f){need(hasTheme&&f.hasTheme&&equal(f.parent,parent),"payload_family_conflict");}
  else{reserve(baseSku);f={parent,hasTheme,children:[],packs:[]};families.set(baseSku,f);}
  let child=null;
  if(hasTheme){
   need(clean(row.theme,60)&&bool(row.themeActive)===1,"payload_theme");
   const ts=sku(row.themeSku);reserve(ts);
   need(!f.children.some(v=>canon(v.value1)===canon(row.theme))&&f.children.length<40,"payload_theme");
   child={id:id("variant",ts),sku:ts,value1:row.theme,value2:"",priceVnd:row.themePriceVnd?amount(row.themePriceVnd):null,imageKey:null,galleryJson:"[]",active:1,sortOrder:f.children.length};
   f.children.push(child);
  }else need([row.themeSku,row.themePriceVnd,row.themeActive].every(x=>x===""),"payload_theme");
  if(!modern||hasPack){
   const ps=sku(row.packSku);reserve(ps);
   const count=amount(row.unitsPerCarton,1,1_000_000),price=amount(row.packPriceVnd);
   need(price===(child?.priceVnd??basePrice)*count,"payload_carton_price");
   const name=[parent.name,child?.value1].filter(Boolean).join(" · ");
   need(clean(name,160),"payload_pack_name");
   f.packs.push({id:id("product",ps),sku:ps,name,unit:row.packUnit,active:bool(row.packActive),priceVnd:price,unitsPerCarton:count,baseVariantId:child?.id??null});
  }
 }
 // Reuse only exact existing active group identities. Never rename or reclassify.
 const groupIds=new Map();
 for(const g of groups.values()){
  const matches=current.product_groups.filter(x=>canon(x.code)===canon(g.code)||canon(x.name)===canon(g.name));
  need(matches.length<=1,"group_conflict");
  const prior=matches[0];
  if(prior)need(prior.code===g.code&&prior.name===g.name&&prior.line===g.line&&Number(prior.active)===1,"group_conflict");
  const row=prior??{id:id("group",g.code),...g,active:1,sortOrder:0};
  groupIds.set(g.code,row.id);desired.product_groups.push(row);
 }
 const makeProduct=(productId,groupId,sku,name,unit,priceVnd,retailEnabled,active,imageKey=null,galleryJson="[]")=>({id:productId,groupId,sku,name,unit,priceVnd,imageKey,galleryJson,retailEnabled,active});
 for(const f of families.values()){
  const p=f.parent,g=groupIds.get(p.groupCode),pid=id("product",p.sku);
  desired.products.push(makeProduct(pid,g,p.sku,p.name,p.unit,p.priceVnd,p.retailEnabled,1,p.imageKey,p.galleryJson));
  desired.product_details.push({productId:pid,description:p.description,optionName1:f.hasTheme?"Chủ đề":null,optionName2:null});
  for(const c of f.children)desired.product_variants.push({...c,productId:pid});
  for(const c of f.packs){
   // Same carton representation as stagePack in product-packs.ts.
   desired.products.push(makeProduct(c.id,g,c.sku,c.name,c.unit,c.priceVnd,1,c.active));
   desired.product_packs.push({cartonProductId:c.id,baseProductId:pid,baseVariantId:c.baseVariantId,unitsPerCarton:c.unitsPerCarton});
  }
 }
 // Cross-table SKU collision and deterministic-ID collision checks include
 // inactive rows. No partial application of a previous import is accepted.
 const skuOwners=new Map();
 for(const t of ["products","product_variants"])for(const r of current[t]){
  const key=canon(r.sku);if(!codes.has(key))continue;
  const owners=skuOwners.get(key)??[];owners.push([t,r.id]);skuOwners.set(key,owners);
 }
 const inserts={};
 let present=0,missing=0;
 for(const table of Object.keys(TABLES)){
  const old=new Map(current[table].map(r=>[r[PK[table]],r]));
  inserts[table]=[];
  for(const item of desired[table]){
   const row=normal(item,TABLES[table]),prior=old.get(row[PK[table]]);
   if(table==="products"||table==="product_variants"){
    const matches=skuOwners.get(canon(row.sku))??[];
    need(matches.length===(prior?1:0)&&(!prior||(matches[0][0]===table&&matches[0][1]===row.id)),"sku_conflict");
   }
   if(!prior){inserts[table].push(row);if(table!=="product_groups")missing++;continue;}
   if(table!=="product_groups")present++;
   // An exact retry is harmless. Never reopen a stopped carton or modify any existing row.
   need(equal(normal(prior,TABLES[table]),row),"existing_conflict");
  }
 }
 need(!present||!missing,"partial_catalog_conflict");
 // Reused exact catalog must not have extra children/packs linked to imported parents.
 if(present){
  const parents=new Set([...families.keys()].map(s=>id("product",s)));
  const variants=new Set(desired.product_variants.map(v=>v.id));
  const links=new Set(desired.product_packs.map(v=>v.cartonProductId));
  need(current.product_variants.every(v=>!parents.has(v.productId)||variants.has(v.id))&&current.product_packs.every(v=>!parents.has(v.baseProductId)||links.has(v.cartonProductId)),"existing_conflict");
 }
 return {inserts,groups:groups.size,families:families.size,variants:desired.product_variants.length,cartons:desired.product_packs.length};
}
const pending=p=>Object.values(p.inserts).reduce((n,a)=>n+a.length,0);
// A fully matching catalog is a verified no-op, even if an image is temporarily
// unavailable. Supplied media must pass the image gate before backup.
export async function verifyPendingImages(payload,proposed,request=fetch){
 if(payload.format!==2||pending(proposed)===0)return "not_needed";
 await verifyPayloadImages(payload,request);return payload.rows.some(row=>row.imageKey!=="")?"verified":"not_needed";
}
const report=p=>({groups:p.groups,families:p.families,variants:p.variants,cartons:p.cartons,newRows:Object.values(p.inserts).reduce((n,a)=>n+a.length,0)});
async function checkSchema(db,plan){need((await inspectBaseline(db,plan)).state==="INITIALIZED","schema_unverified");}
export async function readCatalog(client,plan){
 const tx=await client.transaction("read");
 try{await checkSchema(tx,plan);const s=await snapshot(tx);await tx.commit();return s;}
 finally{tx.close();}
}
function statements(p,now){
 const out=[];
 for(const table of Object.keys(TABLES)){
  const rows=p.inserts[table];if(!rows.length)continue;
  const cols=[...TABLES[table]];
  const stamped=table==="product_groups"||table==="products";
  if(stamped)cols.push("createdAt","updatedAt");
  const marks="("+cols.map(()=>"?").join(",")+")";
  for(let i=0;i<rows.length;i+=20){
   const batch=rows.slice(i,i+20);
   out.push({sql:"INSERT INTO "+table+" ("+cols.join(",")+") VALUES "+batch.map(()=>marks).join(","),args:batch.flatMap(r=>cols.map(k=>k==="createdAt"||k==="updatedAt"?now:r[k]))});
  }
 }
 return out;
}
export async function operate(client,payload,mode,plan,{expectedCatalogDigest,now=new Date()}={}){
 need(mode==="publish","invalid_mode");
 need(now.getTime()>=Date.parse(payload.effectiveDate+"T00:00:00+07:00"),"before_effective_date");
 need(SHA.test(expectedCatalogDigest??""),"backup_unverified");
 const tx=await client.transaction("write");let committed=false;
 try{
  await checkSchema(tx,plan);
  const before=await snapshot(tx);
  requireNppRunning(before);
  need(catalogDigest(before)===expectedCatalogDigest,"catalog_changed_since_backup");
  const p=desired(payload,before,mode),queries=statements(p,now.toISOString());
  if(queries.length)await tx.batch(queries);
  const after=await snapshot(tx);
  requireNppRunning(after);
  need(equal(before.nppAccess,after.nppAccess),"catalog_changed_since_backup");
  need(pending(desired(payload,after,mode))===0,"transaction_readback_failed");
  await checkSchema(tx,plan);
  await tx.commit();committed=true;
  need(pending(desired(payload,await readCatalog(client,plan),mode))===0,"postcommit_readback_failed");
  return report(p);
 }catch(e){if(!committed){try{await tx.rollback();}catch{}}throw e;}finally{tx.close();}
}
// Provider-signed database JWTs enforce read-only access on the server.
// Reject accidentally substituted platform/full-access tokens before connecting.
// The local claim check is defense in depth, not signature verification; Turso
// authenticates the JWT and enforces its permissions.
export function readToken(raw){
 need(typeof raw==="string"&&raw.length<=8192&&/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw),"read_token_missing_or_invalid");
 let claims;
 try{claims=JSON.parse(Buffer.from(raw.split(".")[1],"base64url").toString("utf8"));}catch{throw Error("read_token_missing_or_invalid");}
 need(claims?.a==="ro"&&!Object.hasOwn(claims,"p")&&!Object.hasOwn(claims,"permissions")&&!Object.hasOwn(claims,"access"),"read_token_missing_or_invalid");
 return raw;
}
function platform(raw){
 need(typeof raw==="string"&&raw.length>=24&&raw.length<=8192&&raw.trim()===raw&&/^(?:turso_(?:pat|api)_[A-Za-z0-9_-]{16,}|[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.test(raw),"platform_token_missing");
 return raw;
}
export async function provider(token,request=fetch){
 async function call(path,method="GET",body){
  const response=await request("https://api.turso.tech"+path,{method,redirect:"error",signal:AbortSignal.timeout(20000),headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  need(response.ok,"provider_request_failed");
  return response.json();
 }
 const info=async(name)=>{
  const db=(await call(PATH+"/"+name)).database;
  const group=db?.group??db?.Group;
  const hostname=db?.Hostname??db?.hostname;
  need((db?.Name??db?.name)===name&&hostname===name+"-"+ORG+".aws-ap-southeast-1.turso.io"&&typeof group==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(group),"provider_target_mismatch");
  return {name,hostname,group};
 };
 const jwt=async(name,readOnly)=>{
  const v=(await call(PATH+"/"+name+"/auth/tokens?expiration=1h&authorization="+(readOnly?"read-only":"full-access"),"POST")).jwt;
  need(typeof v==="string"&&v.length<=8192&&/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v),"provider_token_invalid");return v;
 };
 return {info,jwt,backup:async(name,source)=>{
  need(/^fbmn-order-cat-backup-[0-9]{1,20}$/.test(name)&&source.name===DB&&source.hostname===HOST,"provider_target_mismatch");
  // No automatic retry of a creation with an ambiguous response.
  await call(PATH,"POST",{name,group:source.group,seed:{type:"database",name:DB}});
  const actual=await info(name);need(actual.group===source.group,"provider_backup_mismatch");return actual;
 }};
}
const safeCodes=new Set(["payload_missing_or_invalid","payload_invalid","payload_digest","payload_columns","payload_amount","payload_sku","payload_flag","payload_sale_policy","payload_text","payload_duplicate_sku","payload_group_conflict","payload_family_conflict","payload_theme","payload_carton_price","payload_pack_name","payload_image","payload_image_unavailable","group_conflict","sku_conflict","existing_conflict","partial_catalog_conflict","invalid_mode","schema_unverified","npp_state_invalid","npp_paused","before_effective_date","backup_unverified","catalog_changed_since_backup","transaction_readback_failed","postcommit_readback_failed","platform_token_missing","read_token_missing_or_invalid","credential_scope_mismatch","provider_request_failed","provider_target_mismatch","provider_token_invalid","provider_backup_mismatch","policy_refused","payload_transfer_failed"]);
function recheck(env){
 const child={PATH:env.PATH,GITHUB_WORKSPACE:env.GITHUB_WORKSPACE,GITHUB_EVENT_PATH:env.GITHUB_EVENT_PATH,GITHUB_REPOSITORY:env.GITHUB_REPOSITORY,GITHUB_REPOSITORY_ID:env.GITHUB_REPOSITORY_ID,GITHUB_REPOSITORY_OWNER_ID:env.GITHUB_REPOSITORY_OWNER_ID,GITHUB_ACTOR:env.GITHUB_ACTOR,GITHUB_ACTOR_ID:env.GITHUB_ACTOR_ID,GITHUB_REF:env.GITHUB_REF,GITHUB_HEAD_REF:env.GITHUB_HEAD_REF??"",GITHUB_RUN_ATTEMPT:env.GITHUB_RUN_ATTEMPT,GITHUB_EVENT_NAME:env.GITHUB_EVENT_NAME,GITHUB_SHA:env.GITHUB_SHA,GH_TOKEN:env.GH_TOKEN,FBMN_POLICY_READ_TOKEN:env.FBMN_POLICY_READ_TOKEN};
 const r=spawnSync("python3",[env.GITHUB_WORKSPACE+"/infra/instance/catalog_import_policy.py"],{env:child,encoding:"utf8",timeout:120000});
 need(r.status===0,"policy_refused");
 return JSON.parse(r.stdout);
}
async function privatePayload(env){
 if(env.FBMN_CATALOG_PAYLOAD)return env.FBMN_CATALOG_PAYLOAD;
 // Optional operator-managed, exact-run OIDC protected input. No payload or
 // credentials in issue comments, source, artifacts, or console logs.
 const u=new globalThis.URL(env.ACTIONS_ID_TOKEN_REQUEST_URL??"");
 need(u.protocol==="https:"&&u.hostname.endsWith(".actions.githubusercontent.com")&&!u.username&&!u.password,"payload_transfer_failed");
 u.searchParams.set("audience","fbmn-catalog-import");
 const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{Authorization:"Bearer "+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
 need(r.ok,"payload_transfer_failed");
 const jwt=(await r.json()).value;
 need(typeof jwt==="string"&&jwt.length<=12000,"payload_transfer_failed");
 // Operator can bind the exact run ID after dispatch. Only wait on the
 // fixed private input endpoint, and only for a bounded authorization window.
 const deadline=Date.now()+120000;
 do{
  const response=await fetch("https://fbmn-catalog-input.milktea-cus.workers.dev/v1/payload",{redirect:"error",signal:AbortSignal.timeout(10000),headers:{Authorization:"Bearer "+jwt}});
  if(response.ok)return (await response.text()).trim();
  if(response.status!==403&&response.status!==503)break;
  await new Promise(resolve=>setTimeout(resolve,5000));
 }while(Date.now()<deadline);
 throw Error("payload_transfer_failed");
}
async function main(env){
 const command=recheck(env);
 // The owner command digest may authorize this exact reviewed data-only mapping.
 if(command.digest===regroupDigest)return runRegroup(env,command,{provider,platform,readToken,recheck,baselinePlan});
 const payload=decodePayload(await privatePayload(env),command.digest);
 if(command.mode==="publish")need(Date.now()>=Date.parse(payload.effectiveDate+"T00:00:00+07:00"),"before_effective_date");
 // Validate shape before requesting any provider credential.
 const empty=Object.fromEntries(Object.keys(TABLES).map(t=>[t,[]]));
 desired(payload,empty,command.mode);
 const plan=baselinePlan();
 const {createClient}=await import("@libsql/client");
 // The check environment receives no platform credential and cannot mint tokens
 // or create backups. Publication performs its own independent live preflight.
 let p,source,authToken;
 if(command.mode==="check"){
  need(!env.FBMN_TURSO_PLATFORM_TOKEN,"credential_scope_mismatch");
  authToken=readToken(env.FBMN_CATALOG_READ_TOKEN);
 }else{
  need(command.mode==="publish"&&!env.FBMN_CATALOG_READ_TOKEN,"credential_scope_mismatch");
  p=await provider(platform(env.FBMN_TURSO_PLATFORM_TOKEN));
  source=await p.info(DB);
  authToken=await p.jwt(DB,true);
 }
 const ro=createClient({url:URL,authToken});
 let before;
 try{before=await readCatalog(ro,plan);}finally{ro.close();}
 const proposed=desired(payload,before,command.mode);
 if(command.mode==="publish")requireNppRunning(before);
 const mediaCheck=await verifyPendingImages(payload,proposed);
 if(command.mode==="check"||pending(proposed)===0){
  console.log("FBMN catalog "+JSON.stringify({mode:command.mode,...report(proposed),nppPaused:before.nppAccess.paused===1,mediaCheck,written:false}));return;
 }
 need(/^[0-9]{1,20}$/.test(env.GITHUB_RUN_ID??""),"policy_refused");
 const backupName="fbmn-order-cat-backup-"+env.GITHUB_RUN_ID;
 const backup=await p.backup(backupName,source);
 console.log("FBMN backup created "+backupName);
 const copy=createClient({url:"libsql://"+backup.hostname,authToken:await p.jwt(backup.name,true)});
 let restored;
 try{restored=await readCatalog(copy,plan);}finally{copy.close();}
 const fingerprint=catalogDigest(before);
 need(catalogDigest(restored)===fingerprint,"provider_backup_mismatch");
 console.log("FBMN backup schema and catalog readback verified "+backupName);
 await verifyPayloadImages(payload);
 const again=recheck(env);need(equal(again,command),"policy_refused");
 const rw=createClient({url:URL,authToken:await p.jwt(DB,false)});
 try{
  const result=await operate(rw,payload,command.mode,plan,{expectedCatalogDigest:fingerprint});
  console.log("FBMN catalog "+JSON.stringify({mode:command.mode,...result,written:true,backup:backupName}));
 }finally{rw.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main(process.env).catch(e=>{console.error("FBMN catalog stopped: "+((safeCodes.has(e?.message)||/^regroup_[a-z_]+$/.test(e?.message??""))?e.message:"provider_or_database_error"));process.exitCode=1;});
}
