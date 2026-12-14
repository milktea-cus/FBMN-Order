import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createDb } from "../src/db";
import { readConfig, readImageOrigin } from "../src/config";
import { createApi } from "../src/server";
import { createAuthRoutes } from "../src/auth-routes";
import { catalogRoutes, verifyImages } from "../src/catalog-routes";
import { homeRoutes } from "../src/home-routes";
import { emptyHome, parseHome, type HomeContent } from "../src/home-content";
import { ApiError, NeonAuth } from "../src/neon-auth";
import { provisionOwnerIdentity, setNppPaused } from "../src/admin-access";

const image="12345678-1234-4123-8123-123456789abc.jpg";
const start=Date.parse("2026-12-02T10:00:00.000Z");
const at=(ms:number)=>new Date(ms).toISOString();
const schedule={enabled:true,startAt:null,endAt:null};
test("home parser rejects malformed schedules, unsafe images, unknown actions and duplicate IDs",()=>{
  const base=emptyHome();
  const banner={...schedule,id:"b",title:"Synthetic",imageKey:image,action:{type:"none"}};
  for(const input of [
    {...base,banners:[{...banner,startAt:"2026-02-30T00:00:00Z"}]},
    {...base,banners:[{...banner,startAt:at(start),endAt:at(start)}]},
    {...base,banners:[{...banner,imageKey:"https://example.invalid/x.jpg"}]},
    {...base,banners:[{...banner,action:{type:"external",targetId:"https://example.invalid"}}]},
    {...base,banners:[{...banner,action:{type:"promotion",targetId:"missing"}}]},
    {...base,banners:[banner,banner]},
    {...base,heroSlideSeconds:0},
    {...base,popupSlideSeconds:0},
    {...base,popupSlideSeconds:null},
    {...base,blocks:[...base.blocks.slice(1),base.blocks[1]]},
    {...base,popups:[{...schedule,id:"x",title:"x",description:"x",imageKey:null,buttonLabel:"",action:{type:"none"},cooldownSeconds:0}]},
  ])assert.throws(()=>parseHome(input),ApiError);
  assert.deepEqual(parseHome(base),base);
  const {popupSlideSeconds: _omitted, ...legacy}=base;
  assert.deepEqual(parseHome(legacy),base);
});

test("image verification uses a fresh deadline for each bounded batch of 100 images",async t=>{
  const signals:AbortSignal[]=[];
  const images=Array.from({length:100},(_,i)=>"12345678-1234-4123-8123-"+i.toString(16).padStart(12,"0")+".jpg");
  t.mock.method(globalThis,"fetch",async (input:unknown,init?:RequestInit)=>{
    assert.ok(String(input).startsWith("https://images-a.example.invalid/v1/images/"));
    const signal=init?.signal;
    assert.ok(signal);
    assert.equal(init?.method,"HEAD");
    assert.equal(init?.redirect,"manual");
    signals.push(signal);
    return new Response(null,{status:200,headers:{"content-type":"image/jpeg"}});
  });
  await verifyImages(images,"https://images-a.example.invalid");
  assert.equal(signals.length,100);
  assert.equal(new Set(signals).size,13);
  for(let i=0;i<signals.length;i+=8)assert.ok(signals.slice(i,i+8).every(signal=>signal===signals[i]));
});

test("home draft/publish, roles, schedule boundaries, account cooldown and catalog invalidation",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config);
  let now=start,verified:string[][]=[];
  let duringVerification:(()=>Promise<void>)|undefined;
  const prefix="LOT09BTEST";
  const neon=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const key=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!key||!["admin","one","two"].includes(key))return Response.json(null);
    return Response.json({user:{id:prefix+key,email:key+"@lot09b.example.invalid",name:key,emailVerified:true},
      session:{userId:prefix+key,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const home=homeRoutes(db,neon,{now:()=>now,verify:async keys=>{
    verified.push(keys.filter((k):k is string=>typeof k==="string"));
    const pending=duringVerification;duringVerification=undefined;
    if(pending)await pending();
  }});
  const categoryVerified:string[]=[];
  const catalog=catalogRoutes(db,neon,home.invalidate,async keys=>{
    categoryVerified.push(...keys.filter((key):key is string=>typeof key==="string"));
  });
  const fallback=createAuthRoutes(db,neon);
  const server=createApi(async()=>{},async(req,res,send)=>{
    if(req.url?.startsWith("/api/v1/admin/catalog/"))return catalog(req,res,send);
    if(await home.route(req,res,send))return true;
    return fallback(req,res,send);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const root="http://127.0.0.1:"+address.port+"/api/v1";
  const admin="/admin/settings/home",customer="/me/home";
  async function call(path:string,key?:string,method="GET",body?:object,hiddenPrices=false){
    const response=await fetch(root+path,{method,headers:{"X-Tando-Client":"android",...(hiddenPrices?{"X-Tando-Price-View":"1"}:{}),...(key?{Authorization:"Bearer "+key+".signed"}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    assert.equal(response.headers.get("cache-control"),"no-store");
    return {status:response.status,data:await response.json()};
  }
  try{
    const owner=await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot09b.example.invalid",role:"ADMIN"}});
    const group=await db.productGroup.create({data:{name:prefix,active:true}});
    const p=await db.product.create({data:{groupId:group.id,sku:prefix+"-A",name:"Synthetic A",unit:"Chai",active:true,priceVnd:1000n}});
    const hidden=await db.product.create({data:{groupId:group.id,sku:prefix+"-B",name:"Synthetic B",unit:"Chai",active:false,priceVnd:2000n}});
    assert.equal((await call(customer)).status,401);
    assert.equal((await call(admin,"one")).status,403);
    assert.equal((await call(customer,"admin")).status,403);
    assert.equal((await call(admin,"admin")).data.revision,0);
    assert.deepEqual((await call(customer,"one")).data.blocks,[]);
    await call(customer,"two");
    for(const who of ["one","two"]){
      const buyer=await db.customer.findFirstOrThrow({where:{user:{authSubject:prefix+who}}});
      await db.customerPriceAccess.create({data:{customerId:buyer.id,approved:true}});
    }
    const content:HomeContent={...emptyHome(),blocks:[
      {kind:"featuredCategories",enabled:true},{kind:"hero",enabled:true},{kind:"promotions",enabled:true},
      {kind:"featuredProducts",enabled:true},{kind:"popup",enabled:true}],
      banners:[{...schedule,id:"banner",title:"Synthetic",imageKey:image,action:{type:"promotion",targetId:"promo"}},
        {...schedule,id:"future",title:"Future",imageKey:image,startAt:at(start+1000),action:{type:"none"}}],
      promotions:[{...schedule,id:"promo",title:"Synthetic",imageKey:image,album:[image],description:"Fixture",endAt:at(start+1000)}],
      popupSlideSeconds:3,
      popups:[{...schedule,id:"campaign",title:"Synthetic",imageKey:null,description:"Fixture",buttonLabel:"Shop",action:{type:"product",targetId:p.id},cooldownSeconds:60},
        {...schedule,id:"second",title:"Second",imageKey:image,description:"",buttonLabel:"",action:{type:"none"},cooldownSeconds:60}],
      featuredProductIds:[hidden.id,p.id],featuredCategoryIds:[group.id]};
    assert.equal((await call(admin,"admin","PUT",{revision:0,content:{...content,featuredProductIds:["missing"]}})).status,200);
    assert.equal((await call(admin+"/publish","admin","POST",{revision:1})).status,400);
    assert.equal((await call(admin,"admin","PUT",{revision:0,content})).status,409);
    const legacy={...content} as Partial<HomeContent>;
    delete legacy.popupSlideSeconds;
    assert.equal((await call(admin,"admin","PUT",{revision:1,content:legacy})).status,200);
    assert.equal((await call(admin,"admin")).data.draft.popupSlideSeconds,3);
    assert.equal((await call(customer,"one")).data.popup,null);
    assert.equal((await call(admin+"/publish","one","POST",{revision:2})).status,403);
    assert.equal((await call(admin+"/publish","admin","POST",{revision:1})).status,409);
    // A successful image check cannot authorize a write after a pause.
    const beforePause=await db.nppAccessState.findUniqueOrThrow({where:{id:"local"}});
    duringVerification=async()=>{await setNppPaused(db,true,prefix,beforePause.revision);};
    assert.deepEqual(await call(admin+"/publish","admin","POST",{revision:2}),{status:503,data:{error:"npp_paused"}});
    assert.equal((await db.homeContent.findUniqueOrThrow({where:{id:"home"}})).revision,2);
    const paused=await db.nppAccessState.findUniqueOrThrow({where:{id:"local"}});
    await setNppPaused(db,false,prefix,paused.revision);
    assert.equal((await call(admin+"/publish","admin","POST",{revision:2})).data.revision,3);
    assert.deepEqual(verified.at(-1),[image]);
    const live=(await call(customer,"one")).data;
    const categoryKey="12345678-1234-4123-8123-123456789abc.png";
    const groupPath="/admin/catalog/groups/"+group.id;
    const iconEdit={name:prefix,sortOrder:0,active:true};
    assert.equal(live.featuredCategories[0].iconKey,null);
    assert.equal((await call(groupPath,"one","PUT",{...iconEdit,iconKey:categoryKey,expectedIconKey:null})).status,403);
    assert.equal((await call(groupPath,"admin","PUT",{...iconEdit,iconKey:"https://evil.example/icon.png",expectedIconKey:null})).status,400);
    assert.equal((await call(groupPath,"admin","PUT",{...iconEdit,iconKey:categoryKey,expectedIconKey:null})).data.group.iconKey,categoryKey);
    assert.deepEqual(categoryVerified,[categoryKey]);
    assert.equal((await call(groupPath,"admin")).data.group.iconKey,categoryKey);
    assert.equal((await call(groupPath,"one")).status,403);
    assert.equal((await call("/admin/catalog/groups/missing-category","admin")).status,404);
    assert.equal((await call(customer,"one")).data.featuredCategories[0].iconKey,categoryKey);
    assert.equal((await call("/catalog/groups","one")).data.groups.find((g:{id:string})=>g.id===group.id).iconKey,categoryKey);
    // Old clients omit the field, and unchanged images do not require HEAD.
    assert.equal((await call(groupPath,"admin","PUT",iconEdit)).data.group.iconKey,categoryKey);
    assert.equal((await call(groupPath,"admin","PUT",{...iconEdit,iconKey:categoryKey,expectedIconKey:categoryKey})).status,200);
    assert.deepEqual(categoryVerified,[categoryKey]);
    assert.equal((await call(groupPath,"admin","PUT",{...iconEdit,name:"Must roll back",iconKey:null,expectedIconKey:null})).status,409);
    assert.equal((await db.productGroup.findUniqueOrThrow({where:{id:group.id}})).name,prefix);
    assert.equal((await call(groupPath,"admin","PUT",{...iconEdit,iconKey:null,expectedIconKey:categoryKey})).data.group.iconKey,null);
    assert.equal((await call(customer,"one")).data.featuredCategories[0].iconKey,null);
    assert.deepEqual(live.blocks,["featuredCategories","hero","promotions","featuredProducts","popup"]);
    assert.equal(live.nextChangeAt,at(start+1000));
    assert.equal(live.banners.length,1);
    assert.equal(live.promotions.length,1);
    assert.deepEqual(live.featuredProducts.map((x:{id:string})=>x.id),[p.id]);
    assert.equal(live.featuredProducts[0].priceVnd,1000);
    assert.equal(live.featuredProducts[0].minUnitPriceVnd,1000);
    const secondBuyer=await db.customer.findFirstOrThrow({where:{user:{authSubject:prefix+"two"}}});
    await db.customerPriceAccess.update({where:{customerId:secondBuyer.id},data:{approved:false,revision:{increment:1}}});
    const pendingHome=(await call(customer,"two","GET",undefined,true)).data;
    assert.equal(pendingHome.canViewPrice,false);
    assert.deepEqual(pendingHome.blocks,live.blocks);
    assert.equal(pendingHome.featuredProducts[0].priceVnd,null);
    assert.equal(pendingHome.featuredProducts[0].minUnitPriceVnd,null);
    assert.equal(pendingHome.featuredProducts[0].maxUnitPriceVnd,null);
    assert.equal(pendingHome.featuredProducts[0].minPriceVnd,null);
    assert.equal(pendingHome.featuredProducts[0].maxPriceVnd,null);
    assert.equal(pendingHome.featuredProducts[0].packPrices,undefined);
    assert.deepEqual(pendingHome.banners,live.banners);
    assert.deepEqual(pendingHome.promotions,live.promotions);
    assert.deepEqual(pendingHome.popups,live.popups);
    assert.deepEqual(pendingHome.popup,live.popup);
    const legacyPending=(await call(customer,"two")).data;
    assert.deepEqual(legacyPending.featuredProducts,[]);
    assert.deepEqual(legacyPending.blocks,live.blocks.filter((kind:string)=>kind!=="featuredProducts"));
    assert.deepEqual(legacyPending.banners,live.banners);
    assert.deepEqual(legacyPending.promotions,live.promotions);
    await db.customerPriceAccess.update({where:{customerId:secondBuyer.id},data:{approved:true,revision:{increment:1}}});
    assert.equal(live.popup.id,"campaign");
    assert.equal(live.popupSlideSeconds,3);
    assert.deepEqual(live.popups.map((x:{id:string})=>x.id),["campaign","second"]);
    assert.equal(live.draft,undefined);
    assert.equal((await call(customer+"/popup/dismiss","one","POST",{campaignId:"unknown"})).status,404);
    assert.equal((await call(customer+"/popup/dismiss","one","POST",{campaignId:"campaign",userId:"two"})).status,400);
    assert.equal((await call(customer+"/popup/dismiss","one","POST",{campaignId:"campaign"})).status,200);
    assert.deepEqual((await call(customer,"one")).data.popups.map((x:{id:string})=>x.id),["second"]);
    assert.equal((await call(customer+"/popup/dismiss","one","POST",{campaignId:"second"})).status,200);
    const dismissed=(await call(customer,"one")).data;
    assert.equal(dismissed.nextChangeAt,at(start+1000));
    assert.equal(dismissed.popup,null);
    assert.deepEqual(dismissed.popups,[]);
    assert.ok(!dismissed.blocks.includes("popup"));
    const other=(await call(customer,"two")).data;
    assert.equal(other.popup.id,"campaign");
    assert.ok(other.blocks.includes("popup"));
    now+=1000;
    const boundary=(await call(customer,"two")).data;
    assert.equal(boundary.banners.length,2);
    assert.deepEqual(boundary.promotions,[]);
    assert.deepEqual(boundary.banners[0].action,{type:"none"});
    assert.equal((await call(customer+"/popup/dismiss","one","POST",{campaignId:"campaign"})).status,200);
    now=start+59999;
    const cooling=(await call(customer,"one")).data;
    assert.equal(cooling.nextChangeAt,at(start+60000));
    assert.equal(cooling.popup,null);
    assert.ok(!cooling.blocks.includes("popup"));
    now=start+60000;
    const eligible=(await call(customer,"one")).data;
    assert.equal(eligible.popup.id,"campaign");
    assert.ok(eligible.blocks.includes("popup"));
    assert.equal((await call("/admin/catalog/groups/"+group.id,"admin","PUT",{name:prefix,sortOrder:0,active:false})).status,200);
    const filtered=(await call(customer,"two")).data;
    assert.deepEqual(filtered.featuredProducts,[]);
    assert.deepEqual(filtered.featuredCategories,[]);
    assert.deepEqual(filtered.popup.action,{type:"none"});
    assert.equal(filtered.popup.buttonLabel,"");
    assert.equal((await call(admin,"admin","PUT",{revision:3,content:emptyHome()})).status,200);
    assert.equal((await call(customer,"two")).data.popup.id,"campaign");
    assert.equal((await call(admin+"/unpublish","admin","POST",{revision:4})).status,200);
    assert.equal((await call(customer,"two")).data.popup,null);
    assert.deepEqual((await call(admin,"admin")).data.draft,emptyHome());
    assert.equal((await call(admin,"admin")).data.published,null);
    // Revoke the original Owner through the real transfer transaction while
    // a publish is awaiting HEAD. The previous draft revision is unchanged.
    assert.equal((await call(admin,"admin","PUT",{revision:5,content})).status,200);
    duringVerification=async()=>{
      await db.$transaction(tx=>provisionOwnerIdentity(tx,{subject:prefix+"successor",
        email:"successor@lot09b.example.invalid",name:"Successor"},owner.id,prefix));
    };
    assert.equal((await call(admin+"/publish","admin","POST",{revision:6})).status,403);
    const retained=await db.homeContent.findUniqueOrThrow({where:{id:"home"}});
    assert.equal(retained.revision,6);assert.equal(retained.publishedJson,null);
    assert.equal((await call(admin,"admin","PUT",{revision:6,content:emptyHome()})).status,403);
  }finally{
    server.close();await once(server,"close");
    await db.nppAccessState.updateMany({where:{id:"local",paused:true},data:{paused:false,revision:{increment:1}}});
    await db.accessAudit.deleteMany({where:{actorId:prefix}});
    await db.homePopupDismissal.deleteMany({where:{user:{authSubject:{startsWith:prefix}}}});
    const testGroups=await db.productGroup.findMany({where:{name:prefix},select:{id:true}});
    await db.homeContent.deleteMany({where:{id:{in:["home",...testGroups.map(g=>"category-icon:"+g.id)]}}});
    await db.product.deleteMany({where:{sku:{startsWith:prefix}}});
    await db.productGroup.deleteMany({where:{name:prefix}});
    await db.customer.deleteMany({where:{user:{authSubject:{startsWith:prefix}}}});
    await db.adminGrant.deleteMany({where:{user:{authSubject:{startsWith:prefix}}}});
    await db.user.deleteMany({where:{authSubject:{startsWith:prefix}}});
    await db.$disconnect();
  }
});

test("main auth router recognizes all homepage endpoints before touching storage",async()=>{
  const db=createDb(readConfig(process.env));
  const neon=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"});
  const server=createApi(async()=>{},createAuthRoutes(db,neon));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  try{
    for(const path of ["/admin/settings/home","/admin/settings/home/publish","/admin/settings/home/unpublish","/me/home","/me/home/popup/dismiss"]){
      const response:Response=await fetch("http://127.0.0.1:"+address.port+"/api/v1"+path,{headers:{"X-Tando-Client":"android"}});
      assert.equal(response.status,401);assert.deepEqual(await response.json(),{error:"unauthorized"});
    }
  }finally{server.close();await once(server,"close");await db.$disconnect();}
});

test("transparent popup references accept PNG only for popups and verify the matching MIME",async t=>{
  const png=image.replace(/\.jpg$/,".png");
  const base=emptyHome();
  const popup={...schedule,id:"alpha",title:"Transparent",description:"",imageKey:png,buttonLabel:"",action:{type:"none"},cooldownSeconds:60};
  assert.equal(parseHome({...base,popups:[popup]}).popups[0]?.imageKey,png);
  assert.throws(()=>parseHome({...base,banners:[{...schedule,id:"b",title:"b",imageKey:png,action:{type:"none"}}]}),ApiError);
  assert.throws(()=>parseHome({...base,popups:[{...popup,imageKey:png+"\n"}]}),ApiError);
  let wrong=false;
  t.mock.method(globalThis,"fetch",async (input:unknown)=>{
    const type=String(input).endsWith(".png")&&!wrong?"image/png":"image/jpeg";
    return new Response(null,{status:200,headers:{"content-type":type}});
  });
  await verifyImages([image,png],"https://images-b.example.invalid");
  wrong=true;
  await assert.rejects(verifyImages([png],"https://images-b.example.invalid"),ApiError);
  await assert.rejects(verifyImages(["../private.png"]),ApiError);
});

test("image verification rejects missing, legacy and mismatched origin before network access",async t=>{
  const a="https://images-a.example.invalid", b="https://images-b.example.invalid";
  assert.equal(readImageOrigin({NODE_ENV:"production",FBMN_IMAGE_ORIGIN:a,FBMN_EXPECTED_IMAGE_ORIGIN:a}),a);
  assert.throws(()=>readImageOrigin({NODE_ENV:"production",FBMN_IMAGE_ORIGIN:a,FBMN_EXPECTED_IMAGE_ORIGIN:b}));
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{calls++;throw Error("must not fetch");});
  await verifyImages([null,undefined]);
  for(const origin of [undefined,"https://tando-catalog-images.tando-release-vn.workers.dev","https://user@images.example.invalid","https://127.0.0.1","https://images.example.invalid/path","HTTPS://images.example.invalid"]){
    await assert.rejects(verifyImages([image],origin),(e:unknown)=>e instanceof ApiError&&e.status===503);
  }
  assert.equal(calls,0);
});
