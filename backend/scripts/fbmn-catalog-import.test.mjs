import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {createClient} from "@libsql/client";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {baselinePlan,initializeEmptyBaseline} from "./fbmn-baseline.mjs";
import {decodePayload,desired,readCatalog,catalogDigest,operate,provider,readToken,verifyPayloadImages,verifyPendingImages} from "./fbmn-catalog-import.mjs";

const plan=baselinePlan();
const row={line:"NOTEBOOK",groupCode:"FTEST",groupName:"Test",sku:"FBMN-TEST",name:"Test notebook",unit:"Quyển",priceVnd:"1200",retailEnabled:"0",active:"1",theme:"Theme A",themeSku:"BASE-001",themePriceVnd:"",themeActive:"1",packSku:"001",packUnit:"Thùng",unitsPerCarton:"100",packPriceVnd:"120000",packActive:"1",imageKey:"",galleryKeys:"",themeImageKey:"",themeGalleryKeys:"",description:"Test"};
const payload={format:1,effectiveDate:"2027-01-01",rows:[row,{...row,theme:"Theme B",themeSku:"BASE-002",packSku:"002"}]};
const now=new Date("2027-01-02T00:00:00+07:00");
const local=async()=>{const dir=mkdtempSync(join(tmpdir(),"fbmn-cat-test-"));const db=createClient({url:"file:"+join(dir,"db.sqlite")});try{await initializeEmptyBaseline(db,plan);await db.execute("UPDATE npp_access_state SET paused=0,revision=revision+1 WHERE id='local'");return {db,close:()=>{db.close();rmSync(dir,{recursive:true,force:true});}};}catch(e){db.close();rmSync(dir,{recursive:true,force:true});throw e;}};
test("check credential accepts only an explicit read-only database JWT",()=>{
 const jwt=claims=>Buffer.from(JSON.stringify({alg:"EdDSA"})).toString("base64url")+"."+Buffer.from(JSON.stringify(claims)).toString("base64url")+".fixture";
 const ro=jwt({a:"ro",exp:2000000000});
 assert.equal(readToken(ro),ro);
 for(const token of [undefined,"","turso_pat_fixture1234567890",jwt({a:"rw"}),jwt({}),jwt({a:"ro",p:{rw:true}}),jwt({a:"ro",permissions:{write:true}}),jwt({a:"ro",access:"full-access"}),"a.eA.b"]){
  assert.throws(()=>readToken(token),/read_token_missing_or_invalid/);
 }
});
test("private payload format and digest",()=>{
 const raw=JSON.stringify(payload),digest=createHash("sha256").update(raw).digest("hex"),encoded=gzipSync(raw).toString("base64");
 assert.deepEqual(decodePayload(encoded,digest),payload);
 assert.throws(()=>decodePayload(encoded,"0".repeat(64)),/payload_digest/);
});
test("check is read-only, publish only on effective date, exact retry never changes data",async()=>{
 const {db,close}=await local();
 try{
  const before=await readCatalog(db,plan);
  assert.equal(desired(payload,before,"check").cartons,2);
  assert.deepEqual(await readCatalog(db,plan),before);
  await assert.rejects(operate(db,payload,"stage",plan,{expectedCatalogDigest:catalogDigest(before),now}),/invalid_mode/);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now:new Date("2026-12-31T23:59:59+07:00")}),/before_effective_date/);
  assert.deepEqual(await readCatalog(db,plan),before);
  const published=await operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now:new Date("2027-01-01T00:00:00+07:00")});
  assert.equal(published.cartons,2);
  const snap=await readCatalog(db,plan);
  assert.equal(snap.products.length,3);assert.equal(snap.product_variants.length,2);assert.equal(snap.product_packs.length,2);
  const parent=snap.products.find(p=>p.sku==="FBMN-TEST");
  assert.equal(parent.retailEnabled,0);
  for(const [cartonSku,themeSku] of [["001","BASE-001"],["002","BASE-002"]]){
   const carton=snap.products.find(p=>p.sku===cartonSku),variant=snap.product_variants.find(p=>p.sku===themeSku);
   assert.equal(carton.active,1);assert.equal(carton.priceVnd,120000);
   const link=snap.product_packs.find(p=>p.cartonProductId===carton.id);
   assert.equal(link.baseVariantId,variant.id);assert.equal(link.baseProductId,parent.id);assert.equal(link.unitsPerCarton,100);
  }
  const repeated=await operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(snap),now});
  assert.equal(repeated.newRows,0);assert.deepEqual(await readCatalog(db,plan),snap);
  await db.execute("UPDATE products SET active=0 WHERE sku='001'");
  const stopped=await readCatalog(db,plan);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(stopped),now}),/existing_conflict/);
  assert.deepEqual(await readCatalog(db,plan),stopped);
 }finally{close();}
});
test("invalid data, duplicate source, wrong backup and edited existing data fail closed",async()=>{
 const {db,close}=await local();
 try{
  let before=await readCatalog(db,plan);
  for(const r of [{...row,packPriceVnd:"119999"},{...row,retailEnabled:"1"},{...row,net:"900"},{...row,themeImageKey:"catalog/anything.jpg"}]){
   assert.throws(()=>desired({rows:[r]},before,"publish"),/payload_/);
  }
  assert.throws(()=>desired({rows:[row,row]},before,"publish"),/payload_duplicate_sku/);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:"0".repeat(64),now}),/catalog_changed_since_backup/);
  assert.equal((await readCatalog(db,plan)).products.length,0);
  await operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now});
  await db.execute("UPDATE products SET priceVnd=123 WHERE sku='001'");
  before=await readCatalog(db,plan);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now}),/existing_conflict/);
  assert.equal((await readCatalog(db,plan)).products.find(p=>p.sku==="001").priceVnd,123);
 }finally{close();}
});
test("Control pause blocks publication and lifecycle revision invalidates a stale backup",async()=>{
 const {db,close}=await local();
 try{
  const running=await readCatalog(db,plan);
  await db.execute("UPDATE npp_access_state SET paused=1,revision=revision+1 WHERE id='local'");
  const paused=await readCatalog(db,plan);
  assert.equal(paused.nppAccess.paused,1);
  assert.equal(desired(payload,paused,"check").cartons,2);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(paused),now}),/npp_paused/);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(running),now}),/npp_paused/);
  assert.deepEqual(await readCatalog(db,plan),paused);
  await db.execute("UPDATE npp_access_state SET paused=0,revision=revision+1 WHERE id='local'");
  const resumed=await readCatalog(db,plan);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(running),now}),/catalog_changed_since_backup/);
  assert.deepEqual(await readCatalog(db,plan),resumed);
  const receipt=await operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(resumed),now});
  assert.equal(receipt.cartons,2);
  await db.execute("UPDATE npp_access_state SET paused=1,revision=revision+1 WHERE id='local'");
  const stopped=await readCatalog(db,plan);
  await assert.rejects(operate(db,payload,"publish",plan,{expectedCatalogDigest:catalogDigest(stopped),now}),/npp_paused/);
  assert.deepEqual(await readCatalog(db,plan),stopped);
 }finally{close();}
});
const mediaKey="12345678-1234-4123-8123-123456789abc.jpg";
const galleryKey="12345678-1234-4123-8123-123456789abd.jpg";
const vpp={...row,line:"STATIONERY",groupCode:"VPPTEST",groupName:"Synthetic stationery",
 sku:"SYNTH-1",name:"Synthetic SKU",unit:"Túi",retailEnabled:"1",priceVnd:"5000",
 theme:"",themeSku:"",themePriceVnd:"",themeActive:"",packSku:"SYNTH-1-HOP",packUnit:"Hộp",
 unitsPerCarton:"12",packPriceVnd:"60000",imageKey:mediaKey,galleryKeys:galleryKey};
const whole={...vpp,sku:"SYNTH-WHOLE",unit:"Hộp",priceVnd:"12000",packSku:"",packUnit:"",
 unitsPerCarton:"",packPriceVnd:"",packActive:""};
const vppPayload={format:2,effectiveDate:"2027-01-01",rows:[vpp,whole,
 {...vpp,sku:"SYNTH-2",packSku:"SYNTH-2-BAO",packUnit:"Bao",packActive:"0"},
 {...vpp,sku:"SYNTH-BOOK",line:"NOTEBOOK",groupCode:"SYNTHBOOK",groupName:"Synthetic notebook",
 unit:"Quyển",retailEnabled:"0",packSku:"SYNTH-BOOK-THUNG",packUnit:"Thùng"}]};
test("format 2 atomically imports independent VPP packs, media and whole-box units without weakening format 1",async()=>{
 const raw=JSON.stringify(vppPayload),encoded=gzipSync(raw).toString("base64");
 assert.deepEqual(decodePayload(encoded,createHash("sha256").update(raw).digest("hex")),vppPayload);
 const {db,close}=await local();
 try{
  const before=await readCatalog(db,plan);
  assert.throws(()=>desired({...vppPayload,format:1},before,"publish"),/payload_sale_policy/);
  for(const bad of [
   {...vpp,line:"NOTEBOOK"},{...vpp,unit:"Thùng"},{...vpp,packUnit:"Carton"},
   {...whole,retailEnabled:"0"},{...whole,packPriceVnd:"12000"},
   {...vpp,retailEnabled:"0",packActive:"0"},{...vpp,packPriceVnd:"59999"},
   {...vpp,theme:"Fake cover",themeSku:"FAKE",themeActive:"1"},
   {...vpp,imageKey:"https://example.invalid/image.jpg"},{...vpp,galleryKeys:mediaKey},
   {...vpp,imageKey:"",galleryKeys:galleryKey},
   {...vpp,imageKey:mediaKey.replace(/\.jpg$/,".png")},
   {...vpp,galleryKeys:galleryKey.replace(/\.jpg$/,".png")},
   {...vpp,galleryKeys:galleryKey+"|"+galleryKey}
  ])assert.throws(()=>desired({...vppPayload,rows:[bad]},before,"publish"),/payload_/);
  await assert.rejects(operate(db,vppPayload,"publish",plan,{expectedCatalogDigest:"0".repeat(64),now}),/catalog_changed_since_backup/);
  assert.deepEqual(await readCatalog(db,plan),before);
  for(const mode of ["check","publish"]){
   await assert.rejects(verifyPendingImages(vppPayload,desired(vppPayload,before,mode),async()=>new Response(null,{status:404})),/payload_image_unavailable/);
  }
  assert.deepEqual(await readCatalog(db,plan),before);
  const receipt=await operate(db,vppPayload,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now});
  assert.equal(receipt.families,4);assert.equal(receipt.cartons,3);
  const after=await readCatalog(db,plan),bySku=sku=>after.products.find(x=>x.sku===sku);
  assert.equal(bySku("SYNTH-1").retailEnabled,1);
  assert.equal(bySku("SYNTH-1").imageKey,mediaKey);
  assert.equal(bySku("SYNTH-1").galleryJson,JSON.stringify([galleryKey]));
  assert.equal(bySku("SYNTH-1-HOP").unit,"Hộp");assert.equal(bySku("SYNTH-1-HOP").priceVnd,60000);
  assert.equal(bySku("SYNTH-2-BAO").active,0);
  assert.equal(bySku("SYNTH-BOOK").retailEnabled,0);
  assert.equal(bySku("SYNTH-BOOK-THUNG").unit,"Thùng");
  assert.equal(bySku("SYNTH-WHOLE").unit,"Hộp");assert.equal(bySku("SYNTH-WHOLE").priceVnd,12000);
  assert.ok(!after.product_packs.some(p=>p.baseProductId===bySku("SYNTH-WHOLE").id));
  for(const mode of ["check","publish"]){
   assert.equal(await verifyPendingImages(vppPayload,desired(vppPayload,after,mode),()=>assert.fail("exact no-op must reconcile without media access")),"not_needed");
  }
  assert.equal((await operate(db,vppPayload,"publish",plan,{expectedCatalogDigest:catalogDigest(after),now})).newRows,0);
  await db.execute("UPDATE products SET imageKey=NULL WHERE sku='SYNTH-1'");
  const edited=await readCatalog(db,plan);
  await assert.rejects(operate(db,vppPayload,"publish",plan,{expectedCatalogDigest:catalogDigest(edited),now}),/existing_conflict/);
 }finally{close();}
});
test("format 2 accepts explicitly imageless products, while checking all supplied media",async()=>{
 const imageless={...vppPayload,rows:vppPayload.rows.map(r=>({...r,imageKey:"",galleryKeys:""}))};
 const {db,close}=await local();
 try{
  const before=await readCatalog(db,plan);
  for(const mode of ["check","publish"]){
   const proposed=desired(imageless,before,mode);
   assert.equal(await verifyPendingImages(imageless,proposed,()=>assert.fail("no image request for empty media")),"not_needed");
  }
  await verifyPayloadImages(imageless,()=>assert.fail("no image request for empty media"));
  const mixed={...imageless,rows:[vpp,...imageless.rows.slice(1)]};
  await assert.rejects(verifyPendingImages(mixed,desired(mixed,before,"publish"),async()=>new Response(null,{status:404})),/payload_image_unavailable/);
  const receipt=await operate(db,imageless,"publish",plan,{expectedCatalogDigest:catalogDigest(before),now});
  assert.equal(receipt.families,4);assert.equal(receipt.cartons,3);
  const after=await readCatalog(db,plan);
  for(const r of imageless.rows){
   const product=after.products.find(p=>p.sku===r.sku);
   assert.equal(product.imageKey,null);assert.equal(product.galleryJson,"[]");
  }
  assert.equal((await operate(db,imageless,"publish",plan,{expectedCatalogDigest:catalogDigest(after),now})).newRows,0);
 }finally{close();}
});
test("format 2 requires all supplied immutable image references on the fixed Order origin",async()=>{
 const calls=[];
 await verifyPayloadImages(vppPayload,async(url,init)=>{
  calls.push([url,init.method,init.redirect]);
  return new Response(null,{status:200,headers:{"content-type":"image/jpeg","content-length":"1234"}});
 });
 assert.equal(calls.length,2);
 assert.ok(calls.every(([url,method,redirect])=>url.startsWith("https://fbmn-order-images.milktea-cus.workers.dev/v1/images/")&&method==="HEAD"&&redirect==="error"));
 await assert.rejects(verifyPayloadImages(vppPayload,async()=>new Response(null,{status:404})),/payload_image_unavailable/);
 await assert.rejects(verifyPayloadImages(vppPayload,async()=>new Response(null,{status:200,headers:{"content-type":"text/html"}})),/payload_image_unavailable/);
 await assert.rejects(verifyPayloadImages(vppPayload,async()=>new Response(null,{status:200,headers:{"content-type":"image/png"}})),/payload_image_unavailable/);
 await assert.rejects(verifyPayloadImages(vppPayload,async()=>new Response(null,{status:200,headers:{"content-type":"image/jpeg","content-length":"3000000"}})),/payload_image_unavailable/);
 await verifyPayloadImages(payload,()=>assert.fail("format 1 has no media request"));
});
test("provider pins host and backup source and refuses mismatched target",async()=>{
 const calls=[];
 const mock=async(url,init)=>{calls.push([url,init.method,init.body]);const name=url.split("/").pop();
  return new Response(JSON.stringify(init.method==="POST"?{database:{Name:"backup"}}:{database:{Name:name,Hostname:name+"-milktea.aws-ap-southeast-1.turso.io",group:"primary"}}),{status:200});
 };
 const p=await provider("mock",mock);
 const source=await p.info("fbmn-order");
 await p.backup("fbmn-order-cat-backup-1",source);
 assert.deepEqual(JSON.parse(calls[1][2]).seed,{type:"database",name:"fbmn-order"});
 const bad=await provider("mock",async()=>new Response(JSON.stringify({database:{Name:"fbmn-order",Hostname:"wrong",group:"primary"}})));
 await assert.rejects(bad.info("fbmn-order"),/provider_target_mismatch/);
});

import {VPP_MAP} from "./fbmn-vpp-regroup-map.mjs";
import {readState,checkRegroup,applyRegroup,planRegroup,fingerprint,regroupDigest,catalogFingerprint,inspectRegroup} from "./fbmn-vpp-regroup.mjs";
test("VPP reviewed mapping has 136 unique source SKUs in 52 cards",()=>{
 const skus=VPP_MAP.flatMap(f=>f[2].map(row=>row[0]));
 assert.equal(VPP_MAP.length,52);assert.equal(skus.length,136);assert.equal(new Set(skus).size,136);
 assert.match(regroupDigest,/^[a-f0-9]{64}$/);
});
test("regroup reuses native variants, preserves photos, prices, pack identity and inactive state, rejects stale and repeated writes",async()=>{
 const {db,close}=await local();
 try{
  const fixture={...vppPayload,rows:vppPayload.rows.map(r=>r.sku==="SYNTH-2"?{...r,priceVnd:"7000",packPriceVnd:"84000",imageKey:"",galleryKeys:""}:r)};
  await operate(db,fixture,"publish",plan,{expectedCatalogDigest:catalogDigest(await readCatalog(db,plan)),now});
  const map=[["VPPTEST","Synthetic family",[["SYNTH-1","One"],["SYNTH-2","Two"]]],["VPPTEST","",[["SYNTH-WHOLE",""]]]];
  const before=await readState(db,plan);
  assert.equal((await checkRegroup(db,plan,map)).report.variants,2);
  await assert.rejects(applyRegroup(db,plan,"0".repeat(64),map),/regroup_changed_since_backup/);
  assert.deepEqual(await readState(db,plan),before);
  const expected=planRegroup(before,map,now.toISOString());
  const preflight=await inspectRegroup(db,plan,map);
  assert.equal(preflight.status,"unapplied");assert.equal(preflight.catalogFingerprint,catalogFingerprint(before));
  // Simulate a saved Home draft referencing an old retail product after a rollback.
  const oldId=before.products.find(p=>p.sku==="SYNTH-1").id;
  await db.execute({sql:"INSERT INTO home_content (id,revision,draftJson,updatedAt) VALUES (?,?,?,?)",args:["regroup-test",1,JSON.stringify({productId:oldId}),now.toISOString()]});
  const blocked=await inspectRegroup(db,plan,map);
  assert.equal(blocked.status,"reconciliation_required");
  assert.equal(blocked.reason,"regroup_existing_references");
  assert.equal(blocked.catalogFingerprint,preflight.catalogFingerprint);
  await assert.rejects(checkRegroup(db,plan,map),/regroup_existing_references/);
  await assert.rejects(applyRegroup(db,plan,fingerprint(before),map),/regroup_existing_references/);
  assert.deepEqual(await readState(db,plan),before);
  await db.execute("DELETE FROM home_content WHERE id='regroup-test'");
  let prepared;
  const report=await applyRegroup(db,plan,fingerprint(before),map,now.toISOString(),receipt=>{prepared=receipt;});
  assert.equal(report.families,2);assert.deepEqual(await readState(db,plan),expected.after);
  const after=await readState(db,plan),family=after.products.find(p=>p.name==="Synthetic family");
  assert.equal(family.imageKey,null); // no sibling image may leak through pack fallback
  assert.equal(prepared.before,catalogFingerprint(before));
  assert.equal(prepared.expectedAfter,catalogFingerprint(after));
  const checked=await inspectRegroup(db,plan,map);
  assert.equal(checked.status,"grouped_shape");assert.equal(checked.catalogFingerprint,prepared.expectedAfter);
  for(const sku of ["SYNTH-1","SYNTH-2"]){
   const old=before.products.find(p=>p.sku===sku),v=after.product_variants.find(p=>p.sku===sku);
   for(const key of ["sku","priceVnd","imageKey","galleryJson","active"])assert.equal(v[key],old[key]);
   assert.equal(v.id,old.id);assert.equal(v.productId,family.id);
   const link=before.product_packs.find(p=>p.baseProductId===old.id),newLink=after.product_packs.find(p=>p.cartonProductId===link.cartonProductId);
   assert.equal(newLink.baseVariantId,v.id);assert.equal(newLink.unitsPerCarton,link.unitsPerCarton);
   assert.deepEqual(after.products.find(p=>p.id===link.cartonProductId),before.products.find(p=>p.id===link.cartonProductId));
  }
  await assert.rejects(applyRegroup(db,plan,fingerprint(after),map),/regroup_already_or_partial/);
  assert.deepEqual(await readState(db,plan),after);
  await db.execute("UPDATE npp_access_state SET paused=1,revision=revision+1 WHERE id='local'");
  const paused=await inspectRegroup(db,plan,map);
  assert.equal(paused.paused,true);assert.equal(paused.status,"grouped_shape");assert.equal(paused.catalogFingerprint,prepared.expectedAfter);
  await db.execute("UPDATE product_variants SET priceVnd=priceVnd+1 WHERE sku='SYNTH-2'");
  assert.notEqual((await inspectRegroup(db,plan,map)).catalogFingerprint,prepared.expectedAfter);
  await db.execute("UPDATE product_variants SET value1='Changed' WHERE sku='SYNTH-2'");
  assert.equal((await inspectRegroup(db,plan,map)).status,"reconciliation_required");
 }finally{close();}
});
