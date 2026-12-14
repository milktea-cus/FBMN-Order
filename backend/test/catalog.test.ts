import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {once} from "node:events";
import {test} from "node:test";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
import {stagePack} from "../src/product-packs";
import {catalogImportColumns} from "../src/catalog-routes";

test("catalog enforces roles, independent variant pricing, stable SKUs and customer visibility",async()=>{
  const runtime=readConfig(process.env); assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);
  const prefix="LOT04TEST";
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const key=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(key!=="admin"&&key!=="customer") return Response.json(null);
    return Response.json({user:{id:prefix+key,email:key+"@lot04.example.invalid",name:key,emailVerified:true},
      session:{userId:prefix+key,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const server=createApi(async()=>{},createAuthRoutes(db,provider));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const root="http://127.0.0.1:"+address.port+"/api/v1";
  async function call(path:string,key:string|undefined,method="GET",body?:object,hidden=false){
    return fetch(root+path,{method,headers:{"X-Tando-Client":"android",...(hidden?{"X-Tando-Price-View":"1"}:{}),...(key?{Authorization:"Bearer "+key+".signed"}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  }
  try{
    await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot04.example.invalid",role:"ADMIN"}});
    assert.equal((await call("/catalog/groups",undefined)).status,401);
    assert.equal((await call("/admin/catalog/groups","customer")).status,403);
    assert.equal(await db.user.findUnique({where:{authSubject:prefix+"customer"}}),null);
    assert.equal((await call("/me","customer")).status,200);
    const buyer=await db.customer.findFirstOrThrow({where:{user:{authSubject:prefix+"customer"}}});
    const pending=await (await call("/me","customer")).json();
    assert.equal(pending.user.canViewPrice,false);
    assert.equal(pending.user.priceAccessRevision,0);
    const access="/admin/customers/"+buyer.id+"/price-access";
    assert.equal((await call(access,"customer","POST",{approved:true,revision:0})).status,403);
    assert.equal((await call(access,"admin","POST",{approved:"true",revision:0})).status,400);
    const pendingList=await (await call("/admin/customers/search","admin","POST",{query:buyer.name,filter:"PENDING_PRICE",offset:0})).json();
    assert.ok(pendingList.customers.some((c:{id:string;canViewPrice:boolean})=>c.id===buyer.id&&!c.canViewPrice));
    const approved=await call(access,"admin","POST",{approved:true,revision:0});
    assert.equal(approved.status,200);
    assert.equal((await approved.json()).customer.canViewPrice,true);
    assert.equal((await call(access,"admin","POST",{approved:false,revision:0})).status,409);
    const group=await call("/admin/catalog/groups","admin","POST",{name:prefix,code:prefix,line:"STATIONERY",active:true,sortOrder:0});
    assert.equal(group.status,201);const gid=(await group.json()).group.id;
    const duplicate=await call("/admin/catalog/groups","admin","POST",{name:prefix,code:prefix,line:"STATIONERY",active:true,sortOrder:0});
    assert.equal(duplicate.status,400);
    assert.deepEqual(await duplicate.json(),{error:"duplicate_group"});
    const other=await call("/admin/catalog/groups","admin","POST",{name:prefix+"-OTHER",code:prefix+"-OTHER",line:"STATIONERY",active:true,sortOrder:1});
    assert.equal(other.status,201);
    const otherId=(await other.json()).group.id;
    const rename=await call("/admin/catalog/groups/"+otherId,"admin","PUT",{name:prefix,active:true,sortOrder:1});
    assert.equal(rename.status,400);
    assert.deepEqual(await rename.json(),{error:"duplicate_group"});
    assert.equal((await db.productGroup.findUniqueOrThrow({where:{id:otherId}})).name,prefix+"-OTHER");
    const input={groupId:gid,sku:prefix+"-P",name:"Synthetic syrup",unit:"Chai",priceVnd:95000,active:true,description:"Synthetic",optionName1:"Flavor",optionName2:null,variants:[
      {sku:prefix+"-A",value1:"A",value2:"",priceOverrideVnd:null,active:true},
      {sku:prefix+"-B",value1:"B",value2:"",priceOverrideVnd:110000,active:true},
      {sku:prefix+"-C",value1:"C",value2:"",priceOverrideVnd:120000,active:false},
    ]};
    assert.equal((await call("/admin/catalog/products","customer","POST",input)).status,403);
    assert.equal((await call("/admin/catalog/products","admin","POST",{...input,priceVnd:1.5})).status,400);
    assert.equal((await call("/admin/catalog/products","admin","POST",{...input,imageKey:"https://example.invalid/a.jpg"})).status,400);
    const created=await call("/admin/catalog/products","admin","POST",input);
    assert.equal(created.status,201);const saved=(await created.json()).product;
    const search=await call("/catalog/products/search","customer","POST",{query:"",groupId:gid,offset:0});
    assert.equal(search.status,200);const p=(await search.json()).products[0];
    assert.equal(p.minPriceVnd,95000);assert.equal(p.maxPriceVnd,110000);
    assert.equal((await call("/catalog/search-index",undefined,"POST",{cursor:null})).status,401);
    assert.equal((await call("/admin/catalog/search-index","customer","POST",{cursor:null})).status,403);
    assert.equal((await call("/catalog/search-index","customer","POST",{cursor:"invalid cursor"})).status,400);
    const customerIndex=await call("/catalog/search-index","customer","POST",{cursor:null});
    assert.equal(customerIndex.status,200);
    const customerPage=await customerIndex.json();
    const indexed=customerPage.products.find((v:{id:string})=>v.id===saved.id);
    assert.ok(indexed);
    assert.equal(indexed.groupActive,true);
    assert.deepEqual(indexed.searchVariants.map((v:{sku:string})=>v.sku).sort(),
      [prefix+"-A",prefix+"-B"]);
    assert.equal(indexed.sellableMaxPriceVnd,110000);
    assert.deepEqual(indexed.searchVariants.map((v:{id:string})=>v.id).sort(),
      saved.variants.filter((v:{active:boolean})=>v.active).map((v:{id:string})=>v.id).sort());
    assert.equal(indexed.searchVariants.find((v:{sku:string})=>v.sku===prefix+"-B").priceVnd,110000);
    const adminIndex=await call("/admin/catalog/search-index","admin","POST",{cursor:null});
    assert.equal(adminIndex.status,200);
    const adminProduct=(await adminIndex.json()).products.find((v:{id:string})=>v.id===saved.id);
    assert.ok(adminProduct);
    assert.equal(adminProduct.searchVariants.length,3);
    assert.equal(adminProduct.sellableMaxPriceVnd,110000);
    const fallback=await call("/admin/catalog/products/search","admin","POST",{query:prefix,groupId:gid,offset:0,sellableOnly:true});
    assert.equal(fallback.status,200);
    const pack=await db.$transaction(tx=>stagePack(tx,saved.id,{sku:prefix+"-CARTON",baseVariantId:saved.variants[0].id,
      priceVnd:420000,unitsPerCarton:6,unit:"Thùng"}));
    await db.product.update({where:{id:pack.productId},data:{active:true}});
    const query=async(key:string,sellableOnly?:boolean)=>(await (await call(
      key==="customer"?"/catalog/products/search":"/admin/catalog/products/search",key,"POST",
      {query:pack.sku,groupId:gid,offset:0,...(sellableOnly?{sellableOnly}:{} )})).json()).products;
    for(const products of [await query("customer"),await query("admin",true)]){
      assert.deepEqual(products.map((x:{id:string})=>x.id),[saved.id]);
      assert.equal(products[0].packs[0].productId,pack.productId);
      assert.equal(products[0].packs[0].baseVariantId,saved.variants[0].id);
    }
    assert.equal((await call("/catalog/products/"+pack.productId,"customer")).status,404);
    const packedDetail=(await (await call("/catalog/products/"+saved.id,"customer")).json()).product;
    assert.equal(packedDetail.packs[0].priceVnd,420000);
    const revoked=await call(access,"admin","POST",{approved:false,revision:1});
    assert.equal(revoked.status,200);
    assert.equal((await revoked.json()).customer.priceAccessRevision,2);
    assert.equal((await call("/catalog/products/"+saved.id,"customer")).status,403);
    assert.equal((await call("/catalog/groups","customer")).status,200);
    for(const [path,method,body] of [
      ["/catalog/products/"+saved.id,"GET",undefined],
      ["/catalog/products/"+saved.id+"/packs","GET",undefined],
      ["/catalog/products/search","POST",{query:pack.sku,groupId:gid,offset:0}],
      ["/catalog/search-index","POST",{cursor:null}],
    ] as const){
      const response=await call(path,"customer",method,body,true);
      assert.equal(response.status,200);
      const data=await response.json();
      assert.equal(data.canViewPrice,false);assert.equal(data.priceAccessRevision,2);
      let checked=0;
      const inspect=(value:unknown)=>{
        if(Array.isArray(value)){value.forEach(inspect);return;}
        if(value&&typeof value==="object")for(const [key,entry] of Object.entries(value)){
          if(/price.*vnd$/i.test(key)){assert.equal(entry,null,key);checked++;}
          else inspect(entry);
        }
      };
      inspect(data);assert.ok(checked>0,path);
    }
    const redacted=(await (await call("/catalog/products/"+saved.id,"customer","GET",undefined,true)).json()).product;
    assert.equal(redacted.name,saved.name);
    assert.equal(redacted.variants.length,2);
    assert.equal(redacted.packs[0].productId,pack.productId);
    assert.equal((await (await call("/admin/catalog/products/"+saved.id,"admin")).json()).product.packs[0].priceVnd,420000);
    const granted=await call(access,"admin","POST",{approved:true,revision:2});
    assert.equal(granted.status,200);
    assert.equal((await granted.json()).customer.priceAccessRevision,3);
    assert.equal(await db.customerChange.count({where:{customerId:buyer.id,kind:"PRICE_APPROVAL"}}),3);
    const packedIndex=(await (await call("/catalog/search-index","customer","POST",{cursor:null})).json()).products;
    assert.equal(packedIndex.find((x:{id:string})=>x.id===pack.productId),undefined);
    assert.equal(packedIndex.find((x:{id:string})=>x.id===saved.id)?.packs[0].sku,pack.sku);
    // Page over grouped bases, not carton rows, including multiple packs
    // matching one base and a disabled pack with the same search prefix.
    const pageGroup=await db.productGroup.create({data:{name:prefix+"-PACK-PAGE"}});
    const pageBases=[];
    for(let i=0;i<32;i++){
      const suffix=String(i).padStart(2,"0");
      const base=await db.product.create({data:{groupId:pageGroup.id,sku:prefix+"-PAGE-BASE-"+suffix,
        name:"Synthetic "+suffix,unit:"Chai",priceVnd:100n}});
      pageBases.push(base.id);
      const staged=await db.$transaction(tx=>stagePack(tx,base.id,{sku:prefix+"-MATCH-"+suffix,
        baseVariantId:null,unitsPerCarton:6,priceVnd:500}));
      await db.product.update({where:{id:staged.productId},data:{active:i!==31}});
    }
    const pageSearch=async(offset:number)=>(await (await call("/catalog/products/search","customer","POST",
      {query:prefix+"-MATCH-",groupId:pageGroup.id,offset})).json());
    const firstPage=await pageSearch(0),nextPage=await pageSearch(30);
    assert.deepEqual(firstPage.products.map((x:{id:string})=>x.id),pageBases.slice(0,30));
    assert.equal(firstPage.nextOffset,30);
    assert.deepEqual(nextPage.products.map((x:{id:string})=>x.id),pageBases.slice(30,31));
    assert.equal(nextPage.nextOffset,null);
    await db.product.update({where:{id:pack.productId},data:{priceVnd:0n}});
    assert.deepEqual(await query("customer"),[]);
    // Remove the synthetic link so the original legacy editor assertions below
    // still exercise products without packs.
    await db.productPack.delete({where:{cartonProductId:pack.productId}});
    await db.product.delete({where:{id:pack.productId}});
    const fallbackProduct=(await fallback.json()).products.find((v:{id:string})=>v.id===saved.id);
    assert.ok(fallbackProduct);
    assert.equal(fallbackProduct.maxPriceVnd,110000);
    const badFlag=await call("/admin/catalog/products/search","admin","POST",{query:"",groupId:gid,offset:0,sellableOnly:"true"});
    assert.equal(badFlag.status,400);
    const hiddenVariant=await call("/admin/catalog/products/search","admin","POST",{query:prefix+"-C",groupId:gid,offset:0,sellableOnly:true});
    assert.equal(hiddenVariant.status,200);
    assert.equal((await hiddenVariant.json()).products.length,0);
    const subsequent=await call("/catalog/search-index","customer","POST",{cursor:saved.id});
    assert.equal(subsequent.status,200);
    assert.ok((await subsequent.json()).products.every((v:{id:string})=>v.id>saved.id));
    const detail=await call("/catalog/products/"+saved.id,"customer");
    const detailed=(await detail.json()).product;
    assert.equal(detailed.groupActive,true);
    const variants=detailed.variants;
    assert.equal(variants.length,2);assert.equal(variants[0].priceVnd,95000);assert.equal(variants[1].priceVnd,110000);
    assert.equal((await call("/admin/catalog/products/"+saved.id,"admin","PUT",{...input,variants:[]})).status,400);
    const updated={...input,priceVnd:99000,variants:input.variants.map((v,i)=>({...v,id:saved.variants[i].id,active:false}))};
    assert.equal((await call("/admin/catalog/products/"+saved.id,"admin","PUT",updated)).status,200);
    assert.equal((await call("/catalog/products/"+saved.id,"customer")).status,404);
    const disabledPage=await call("/catalog/search-index","customer","POST",{cursor:null});
    assert.equal(disabledPage.status,200);
    assert.ok(!(await disabledPage.json()).products.some((v:{id:string})=>v.id===saved.id));
    const disabledFallback=await call("/admin/catalog/products/search","admin","POST",{query:"",groupId:gid,offset:0,sellableOnly:true});
    assert.equal(disabledFallback.status,200);
    assert.ok(!(await disabledFallback.json()).products.some((v:{id:string})=>v.id===saved.id));
    assert.equal((await call("/admin/catalog/products","admin","POST",{...input,sku:prefix+"-A",optionName1:null,variants:[]})).status,400);
    const single=await call("/admin/catalog/products","admin","POST",{...input,sku:prefix+"-S",optionName1:null,variants:[]});
    assert.equal(single.status,201);
    // A baseline-schema product can predate the uppercase/format rules.
    // Editing price or availability cannot rewrite its stable SKU.
    const legacySku=prefix+"-legacy";
    const legacy=await db.product.create({data:{groupId:gid,sku:legacySku,name:"Legacy product",unit:"Chai",priceVnd:123n}});
    const legacyInput={...input,sku:legacySku,name:"Legacy product",priceVnd:456,
      optionName1:null,optionName2:null,variants:[],active:false};
    const legacyUpdate=await call("/admin/catalog/products/"+legacy.id,"admin","PUT",legacyInput);
    assert.equal(legacyUpdate.status,200);
    assert.equal((await legacyUpdate.json()).product.sku,legacySku);
    const unchangedSku=await db.product.findUniqueOrThrow({where:{id:legacy.id}});
    assert.equal(unchangedSku.sku,legacySku);
    assert.equal(unchangedSku.priceVnd,456n);
    assert.equal(unchangedSku.active,false);
    const changedSku=await call("/admin/catalog/products/"+legacy.id,"admin","PUT",{...legacyInput,sku:legacySku.toUpperCase()});
    assert.equal(changedSku.status,400);
    assert.deepEqual(await changedSku.json(),{error:"sku_immutable"});
    assert.equal((await db.product.findUniqueOrThrow({where:{id:legacy.id}})).sku,legacySku);
    // New identities must not collide with any stored ASCII casing, even
    // when the legacy row is disabled or the request adds a variant.
    const legacyCount=await db.product.count({where:{groupId:gid}});
    for(const candidate of [legacySku,legacySku.toUpperCase()]) {
      const collision=await call("/admin/catalog/products","admin","POST",{...legacyInput,sku:candidate});
      assert.equal(collision.status,400);
      assert.deepEqual(await collision.json(),{error:"duplicate_sku"});
    }
    const newVariant={sku:legacySku.toUpperCase(),value1:"Legacy",value2:"",priceOverrideVnd:null,active:true};
    const variantCollision=await call("/admin/catalog/products","admin","POST",{
      ...input,sku:prefix+"-COLLISION",variants:[newVariant],
    });
    assert.equal(variantCollision.status,400);
    assert.deepEqual(await variantCollision.json(),{error:"duplicate_sku"});
    assert.equal(await db.product.count({where:{groupId:gid}}),legacyCount);
    const appendCollision=await call("/admin/catalog/products/"+saved.id,"admin","PUT",{
      ...updated,variants:[...updated.variants,newVariant],
    });
    assert.equal(appendCollision.status,400);
    assert.deepEqual(await appendCollision.json(),{error:"duplicate_sku"});
    assert.equal(await db.productVariant.count({where:{productId:saved.id}}),3);
    const selfCollision=await call("/admin/catalog/products/"+legacy.id,"admin","PUT",{
      ...legacyInput,optionName1:"Flavor",variants:[newVariant],
    });
    assert.equal(selfCollision.status,400);
    assert.deepEqual(await selfCollision.json(),{error:"duplicate_sku"});
    const oldVariantCollision=await call("/admin/catalog/products","admin","POST",{
      ...legacyInput,sku:prefix+"-a",
    });
    assert.equal(oldVariantCollision.status,400);
    assert.deepEqual(await oldVariantCollision.json(),{error:"duplicate_sku"});
    const spaced=await db.product.create({data:{groupId:gid,sku:prefix+"- spaced",name:"Legacy spaced",unit:"Chai",priceVnd:1n}});
    const paddedSku=prefix+"-pad\t";
    await db.product.create({data:{groupId:gid,sku:paddedSku,name:"Legacy padded",unit:"Chai",priceVnd:1n}});
    const padded=await call("/admin/catalog/products","admin","POST",{...legacyInput,sku:prefix+"-PAD"});
    assert.equal(padded.status,400);
    assert.deepEqual(await padded.json(),{error:"duplicate_sku"});
    const spacedEdit=await call("/admin/catalog/products/"+spaced.id,"admin","PUT",{...legacyInput,sku:spaced.sku});
    assert.equal(spacedEdit.status,200);
    assert.equal((await spacedEdit.json()).product.sku,spaced.sku);
    const normalized=await call("/admin/catalog/products","admin","POST",{...legacyInput,sku:prefix+"-new",active:true});
    assert.equal(normalized.status,201);
    assert.equal((await normalized.json()).product.sku,prefix+"-NEW");
    assert.equal((await call("/admin/catalog/groups/"+gid,"admin","PUT",{name:prefix,active:false,sortOrder:0})).status,200);
    assert.deepEqual((await (await call("/catalog/products/search","customer","POST",{query:"",groupId:gid,offset:0})).json()).products,[]);
    const pricePath="/admin/catalog/prices/import";
    const batch=[{sku:prefix+"-P",priceVnd:150000},{sku:prefix+"-a",priceVnd:123000}];
    assert.equal((await call(pricePath,undefined,"POST",{mode:"preview",rows:batch})).status,401);
    assert.equal((await call(pricePath,"customer","POST",{mode:"preview",rows:batch})).status,403);
    const preview=await (await call(pricePath,"admin","POST",{mode:"preview",rows:batch})).json();
    assert.equal(preview.valid,true);
    assert.equal(preview.updated,0);
    assert.equal(preview.rows[0].kind,"PRODUCT");
    assert.equal(preview.rows[1].kind,"VARIANT");
    assert.equal((await db.product.findUniqueOrThrow({where:{id:saved.id}})).priceVnd,99000n);
    const invalid=[...batch,{sku:"MISSING-LOT07",priceVnd:1}];
    const badPreview=await (await call(pricePath,"admin","POST",{mode:"preview",rows:invalid})).json();
    assert.equal(badPreview.valid,false);
    assert.equal(badPreview.rows[2].status,"NOT_FOUND");
    assert.equal((await call(pricePath,"admin","POST",{mode:"apply",rows:invalid,preview:preview.preview})).status,400);
    assert.equal((await call(pricePath,"admin","POST",{mode:"preview",rows:[batch[0],batch[0]]})).status,400);
    assert.equal((await call(pricePath,"admin","POST",{mode:"preview",rows:[{sku:prefix+"-P",priceVnd:-1}]})).status,400);
    await db.product.update({where:{id:saved.id},data:{priceVnd:99999n}});
    const stale=await call(pricePath,"admin","POST",{mode:"apply",rows:batch,preview:preview.preview});
    assert.equal(stale.status,400);
    assert.deepEqual(await stale.json(),{error:"price_import_changed"});
    const fresh=await (await call(pricePath,"admin","POST",{mode:"preview",rows:batch})).json();
    const applied=await call(pricePath,"admin","POST",{mode:"apply",rows:batch,preview:fresh.preview});
    assert.equal(applied.status,200);assert.equal((await applied.json()).updated,2);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:saved.id}})).priceVnd,150000n);
    assert.equal((await db.productVariant.findUniqueOrThrow({where:{id:saved.variants[0].id}})).priceVnd,123000n);
    // SKU-02: exercise actual authenticated management routes and existing price import.
    const baseId=(await single.json()).product.id as string;
    const packsPath="/admin/catalog/products/"+baseId+"/packs";
    const packInput={sku:prefix+"-CARTON",baseVariantId:null,unit:"Thùng",unitsPerCarton:6,priceVnd:550000};
    assert.equal((await call(packsPath,undefined)).status,401);
    assert.equal((await call(packsPath,"customer","POST",packInput)).status,403);
    const createdPack=await call(packsPath,"admin","POST",packInput);
    assert.equal(createdPack.status,201);
    const cartonId=(await createdPack.json()).pack.productId as string;
    const cartonDetail=(await (await call("/admin/catalog/products/"+cartonId,"admin")).json()).product;
    assert.equal(cartonDetail.packBaseProductId,baseId);
    const packPath=packsPath+"/"+cartonId;
    const updatePack={priceVnd:560000,expectedPriceVnd:550000,active:false,expectedActive:false};
    assert.equal((await call(packPath,"customer","PUT",updatePack)).status,403);
    assert.equal((await call(packPath,"admin","PUT",{...updatePack,active:true})).status,400);
    assert.equal((await call(packPath,"admin","PUT",updatePack)).status,200);
    assert.equal((await call(packPath,"admin","PUT",updatePack)).status,409);
    const packPrices=[{sku:packInput.sku,priceVnd:570000}];
    const packPreview=await (await call(pricePath,"admin","POST",{mode:"preview",rows:packPrices})).json();
    assert.equal(packPreview.valid,true);
    assert.equal((await call(pricePath,"admin","POST",{mode:"apply",rows:packPrices,preview:packPreview.preview})).status,200);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:baseId}})).priceVnd,95000n);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:cartonId}})).priceVnd,570000n);
    assert.equal((await call(packPath,"customer","DELETE",{expectedPriceVnd:570000})).status,403);
    assert.equal((await call(packPath,"admin","DELETE",{expectedPriceVnd:570000})).status,200);
    assert.equal(await db.product.findUnique({where:{id:cartonId}}),null);

    // LOT 03: create-only catalog import, preview fingerprint, actual theme SKU,
    // explicit carton prices, no writes on bad rows, and notebook retail denial.
    const importPath="/admin/catalog/catalog/import";
    const baseImport={...Object.fromEntries(catalogImportColumns.map(k=>[k,""])),
      line:"NOTEBOOK",groupCode:prefix+"-BOOK",groupName:prefix+" notebooks",sku:prefix+"-NB",
      name:"Synthetic notebook",unit:"Quyển",priceVnd:"1000",retailEnabled:"0",active:"1",
      theme:"Ocean",themeSku:prefix+"-OCEAN",themeActive:"1",packSku:prefix+"-BOX",
      packUnit:"Thùng",unitsPerCarton:"60",packPriceVnd:"50000",packActive:"1"};
    const imp=async(mode:string,rows:object[],preview?:string,role="admin")=>
      call(importPath,role,"POST",{mode,rows,...(preview?{preview}:{})});
    const importedRows=[baseImport,{...baseImport,theme:"Forest",themeSku:prefix+"-FOREST",
      packSku:prefix+"-BOX2",packPriceVnd:"60000"}];
    assert.equal((await imp("preview",importedRows,undefined,"customer")).status,403);
    for(const invalid of [{...baseImport,retailEnabled:"1"},{...baseImport,packUnit:"Bao"},{...baseImport,packUnit:"Hộp"},
      {...baseImport,unitsPerCarton:"0"},{...baseImport,packPriceVnd:"1.5"},{...baseImport,galleryKeys:"https://example.invalid/a.jpg"}]){
      assert.equal((await imp("preview",[invalid])).status,400);
    }
    assert.equal((await imp("preview",[baseImport,baseImport])).status,400);
    const importPreview=await (await imp("preview",importedRows)).json();
    assert.equal(importPreview.valid,true);assert.equal(importPreview.updated,0);
    assert.equal(await db.product.findUnique({where:{sku:baseImport.sku}}),null);
    assert.equal((await imp("apply",[{...baseImport,packPriceVnd:"99999"}],importPreview.preview)).status,409);
    assert.equal(await db.productGroup.findUnique({where:{code:baseImport.groupCode}}),null);
    assert.equal((await imp("apply",importedRows,importPreview.preview)).status,200);
    const imported=await db.product.findUniqueOrThrow({where:{sku:baseImport.sku},include:{variants:true,group:true,basePacks:true}});
    assert.equal(imported.group.line,"NOTEBOOK");assert.equal(imported.variants.length,2);assert.equal(imported.basePacks.length,2);
    assert.equal((await imp("apply",importedRows,importPreview.preview)).status,409);
    const dupPreview=await (await imp("preview",importedRows)).json();
    assert.equal(dupPreview.valid,false);assert.equal(dupPreview.rows[0].status,"DUPLICATE_SKU");
    const groupConflict=await (await imp("preview",[{...baseImport,sku:prefix+"-OTHER-NB",themeSku:prefix+"-OTHER-THEME",
      packSku:prefix+"-OTHER-PACK",groupName:prefix+" conflicting group"}])).json();
    assert.equal(groupConflict.valid,false);assert.equal(groupConflict.rows[0].status,"GROUP_CONFLICT");
    const bookDetail=(await (await call("/catalog/products/"+imported.id,"customer")).json()).product;
    assert.equal(bookDetail.retailOrderable,false);assert.equal(bookDetail.priceVnd,null);
    assert.equal(bookDetail.showUnitPrice,true);assert.equal(bookDetail.minUnitPriceVnd,1000);assert.equal(bookDetail.maxUnitPriceVnd,1000);
    assert.ok(bookDetail.variants.every((v:{unitPriceVnd:number})=>v.unitPriceVnd===1000));
    assert.equal(bookDetail.minPriceVnd,50000);assert.equal(bookDetail.maxPriceVnd,60000);
    assert.ok(bookDetail.variants.every((v:{priceVnd:number|null;retailOrderable:boolean})=>v.priceVnd===null&&!v.retailOrderable));
    const bookSearch=await (await call("/catalog/products/search","customer","POST",{query:baseImport.groupCode,groupId:null,offset:0,productLine:"NOTEBOOK"})).json();
    assert.deepEqual(bookSearch.products.map((v:{id:string})=>v.id),[imported.id]);
    assert.equal(bookSearch.products[0].minUnitPriceVnd,1000);assert.equal(bookSearch.products[0].minPriceVnd,50000);
    const bookIndex=await (await call("/catalog/search-index","customer","POST",{cursor:null})).json();
    const bookEntry=bookIndex.products.find((v:{id:string})=>v.id===imported.id);
    assert.ok(bookEntry);assert.equal(bookEntry.sellableAvailable,true);
    assert.ok(bookEntry.searchVariants.every((v:{retailOrderable:boolean;unitPriceVnd:number})=>v.retailOrderable===false&&v.unitPriceVnd===1000));
    const bookAdmin={groupId:imported.groupId,sku:imported.sku,name:imported.name,unit:imported.unit,priceVnd:1000,
      retailEnabled:false,active:true,description:"",optionName1:"Chủ đề",optionName2:null,
      variants:imported.variants.map(v=>({id:v.id,sku:v.sku,value1:v.value1,value2:v.value2,priceOverrideVnd:null,active:true}))};
    const bookPath="/admin/catalog/products/"+imported.id;
    const initialRevision=(await (await call(bookPath,"admin")).json()).product.priceRevision;
    assert.match(initialRevision,/^[a-f0-9]{64}$/);
    assert.equal(bookDetail.priceRevision,undefined);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,showUnitPrice:"false"})).status,400);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,showUnitPrice:false,expectedShowUnitPrice:true})).status,400);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,showUnitPrice:false,expectedShowUnitPrice:true,expectedPriceRevision:initialRevision})).status,200);
    const hiddenUnit=(await (await call("/catalog/products/"+imported.id,"customer")).json()).product;
    assert.equal(hiddenUnit.minUnitPriceVnd,null);assert.equal(hiddenUnit.maxUnitPriceVnd,null);
    assert.ok(hiddenUnit.variants.every((v:{unitPriceVnd:number|null})=>v.unitPriceVnd===null));
    assert.equal(hiddenUnit.packs.length,2);assert.equal(hiddenUnit.minPriceVnd,50000);
    assert.equal((await call(bookPath,"admin","PUT",bookAdmin)).status,200);
    const hiddenAdmin=(await (await call(bookPath,"admin")).json()).product;
    assert.equal(hiddenAdmin.showUnitPrice,false);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,showUnitPrice:true,expectedShowUnitPrice:true,expectedPriceRevision:hiddenAdmin.priceRevision})).status,409);
    // Another admin changes the hidden price without touching the switch.
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,priceVnd:1250,expectedPriceRevision:hiddenAdmin.priceRevision})).status,200);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,showUnitPrice:true,expectedShowUnitPrice:false,expectedPriceRevision:hiddenAdmin.priceRevision})).status,409);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,expectedPriceRevision:hiddenAdmin.priceRevision})).status,409);
    const latest=(await (await call(bookPath,"admin")).json()).product;
    assert.equal(latest.priceVnd,1250);assert.equal(latest.showUnitPrice,false);
    assert.notEqual(latest.priceRevision,hiddenAdmin.priceRevision);
    assert.equal((await call(bookPath,"admin","PUT",{...bookAdmin,priceVnd:1250,showUnitPrice:true,expectedShowUnitPrice:false,expectedPriceRevision:latest.priceRevision})).status,200);
    const visibleAgain=(await (await call("/catalog/products/"+imported.id,"customer")).json()).product;
    assert.equal(visibleAgain.minUnitPriceVnd,1250);assert.equal(visibleAgain.retailOrderable,false);
    const visibleSearch=(await (await call("/catalog/products/search","customer","POST",{query:baseImport.groupCode,groupId:null,offset:0,productLine:"NOTEBOOK"})).json()).products;
    assert.equal(visibleSearch[0].minUnitPriceVnd,1250);
    const visibleIndex=(await (await call("/catalog/search-index","customer","POST",{cursor:null})).json()).products.find((v:{id:string})=>v.id===imported.id);
    assert.equal(visibleIndex.minUnitPriceVnd,1250);
    assert.ok(visibleIndex.searchVariants.every((v:{unitPriceVnd:number})=>v.unitPriceVnd===1250));
    assert.equal((await call(access,"admin","POST",{approved:false,revision:3})).status,200);
    const redactedBook=(await (await call("/catalog/products/"+imported.id,"customer","GET",undefined,true)).json()).product;
    assert.equal(redactedBook.minUnitPriceVnd,null);assert.equal(redactedBook.maxUnitPriceVnd,null);
    assert.ok(redactedBook.variants.every((v:{unitPriceVnd:number|null})=>v.unitPriceVnd===null));
    assert.ok(redactedBook.packs.every((v:{priceVnd:number|null})=>v.priceVnd===null));
    assert.equal((await call(access,"admin","POST",{approved:true,revision:4})).status,200);
    assert.equal((await call("/me/contact",undefined)).status,401);
    assert.equal((await call("/admin/settings/contact","customer","PUT",{phone:"0900000000"})).status,403);
    assert.equal((await call("/admin/settings/contact","admin","PUT",{phone:"https://example.invalid"})).status,400);
    assert.equal((await call("/admin/settings/contact","admin","PUT",{phone:"+84900000000"})).status,200);
    assert.deepEqual(await (await call("/me/contact","customer")).json(),{phone:"0900000000"});
    assert.equal((await call("/me/contact","customer","PUT",{phone:"0910000000"})).status,405);
    assert.equal((await call("/admin/settings/contact","admin","PUT",{phone:""})).status,200);
    assert.deepEqual(await (await call("/me/contact","customer")).json(),{phone:""});
    // VPP import keeps a pack SKU separate from a retail unit named Hộp.
    const boxImport={...baseImport,line:"STATIONERY",groupCode:prefix+"-VPPBOX",groupName:prefix+" boxes",
      sku:prefix+"-BOXBASE",name:"Synthetic stationery",unit:"Cái",retailEnabled:"0",
      theme:"",themeSku:"",themeActive:"",packSku:prefix+"-HOP",packUnit:"Hộp",unitsPerCarton:"12",packPriceVnd:"17000"};
    const wholeBox={...boxImport,sku:prefix+"-WHOLEBOX",unit:"Hộp",name:"Synthetic whole box",priceVnd:"318000",
      retailEnabled:"1",packSku:"",packUnit:"",unitsPerCarton:"",packPriceVnd:"",packActive:""};
    const boxRows=[boxImport,wholeBox];
    const previewBoxes=await (await imp("preview",boxRows)).json();
    assert.equal(previewBoxes.valid,true);
    assert.equal((await imp("apply",boxRows,previewBoxes.preview)).status,200);
    const boxBase=await db.product.findUniqueOrThrow({where:{sku:boxImport.sku}});
    const boxPack=await db.product.findUniqueOrThrow({where:{sku:boxImport.packSku}});
    const whole=await db.product.findUniqueOrThrow({where:{sku:wholeBox.sku}});
    assert.equal(boxPack.unit,"Hộp");assert.equal(boxPack.priceVnd,17000n);
    assert.equal(whole.unit,"Hộp");assert.equal(whole.priceVnd,318000n);
    const importedBox=(await (await call("/catalog/products/"+boxBase.id,"customer")).json()).product;
    assert.equal(importedBox.retailOrderable,false);
    assert.equal(importedBox.packs[0].productId,boxPack.id);
    assert.equal(importedBox.packs[0].unitsPerCarton,12);
    const wholeDetail=(await (await call("/catalog/products/"+whole.id,"customer")).json()).product;
    assert.equal(wholeDetail.retailOrderable,true);assert.equal(wholeDetail.priceVnd,318000);
    assert.deepEqual(wholeDetail.packs??[],[]);
    // New theme and independent pack are saved atomically, using existing
    // pack guards. An invalid pack or stale edit rolls back the entire write.
    const atomicGroup=await call("/admin/catalog/groups","admin","POST",
      {name:prefix+"-ATOMIC",code:prefix+"-ATOMIC",line:"STATIONERY",active:true,sortOrder:0});
    assert.equal(atomicGroup.status,201);
    const atomic={...input,groupId:(await atomicGroup.json()).group.id,sku:prefix+"-ATOMIC",
      retailEnabled:false,showUnitPrice:true,variants:[{...input.variants[0]!,sku:prefix+"-ATOMIC-A"}]};
    const atomicPack={kind:"create",sku:prefix+"-ATOMIC-BOX",baseVariantSku:prefix+"-ATOMIC-A",
      unit:"Hộp",unitsPerCarton:6,priceVnd:420000,active:true};
    assert.equal((await call("/admin/catalog/products","admin","POST",{...atomic,
      packChanges:[{...atomicPack,priceVnd:0}]})).status,400);
    assert.equal(await db.product.findUnique({where:{sku:atomic.sku}}),null);
    assert.equal((await call("/admin/catalog/products","admin","POST",{...atomic,
      packChanges:[{...atomicPack,baseVariantSku:prefix+"-UNKNOWN"}]})).status,400);
    assert.equal(await db.product.findUnique({where:{sku:atomic.sku}}),null);
    const atomicResponse=await call("/admin/catalog/products","admin","POST",{...atomic,packChanges:[atomicPack]});
    assert.equal(atomicResponse.status,201);
    const atomicSaved=(await atomicResponse.json()).product;
    const atomicPath="/admin/catalog/products/"+atomicSaved.id;
    const atomicDetail=(await (await call(atomicPath,"admin")).json()).product;
    assert.equal(atomicDetail.adminPacks.length,1);
    const independent=atomicDetail.adminPacks[0];
    assert.equal(independent.active,true);assert.equal(independent.available,true);
    assert.equal(independent.baseVariantId,atomicSaved.variants[0].id);
    const customerAtomic=(await (await call("/catalog/products/"+atomicSaved.id,"customer")).json()).product;
    assert.equal(customerAtomic.retailOrderable,false);assert.equal(customerAtomic.minUnitPriceVnd,95000);
    assert.equal(customerAtomic.packs[0].priceVnd,420000);
    assert.equal(customerAtomic.packs[0].unit,"Hộp");
    const boxSearch=await (await call("/catalog/products/search","customer","POST",{query:atomicPack.sku,groupId:null,offset:0,productLine:"STATIONERY"})).json();
    assert.deepEqual(boxSearch.products.map((v:{id:string})=>v.id),[atomicSaved.id]);
    assert.equal(boxSearch.products[0].packs[0].unit,"Hộp");
    const boxIndex=(await (await call("/catalog/search-index","customer","POST",{cursor:null})).json()).products.find((v:{id:string})=>v.id===atomicSaved.id);
    assert.ok(boxIndex);assert.equal(boxIndex.packs[0].unit,"Hộp");
    assert.equal(customerAtomic.adminPacks,undefined);
    const editAtomic={...atomic,variants:[{...atomic.variants[0]!,id:atomicSaved.variants[0].id}],
      expectedPriceRevision:atomicDetail.priceRevision};
    const editChange={kind:"edit",productId:independent.productId,priceVnd:430000,expectedPriceVnd:420000,
      active:true,expectedActive:true,unitsPerCarton:8,expectedUnitsPerCarton:6};
    assert.equal((await call(atomicPath,"admin","PUT",{...editAtomic,showUnitPrice:undefined,
      name:"Must roll back",packChanges:[{...editChange,expectedPriceVnd:1}]})).status,409);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:atomicSaved.id}})).name,atomic.name);
    assert.equal((await call(atomicPath,"admin","PUT",{...editAtomic,showUnitPrice:undefined,
      retailEnabled:true,packChanges:[editChange]})).status,200);
    const both=(await (await call("/catalog/products/"+atomicSaved.id,"customer")).json()).product;
    assert.equal(both.retailOrderable,true);assert.equal(both.packs[0].priceVnd,430000);
    assert.equal(both.packs[0].unitsPerCarton,8);
    // A create-and-activate request cannot adopt a matching inactive SKU.
    // This preserves another admin's explicit pack-level stop-sale.
    const beforePackStop=(await (await call(atomicPath,"admin")).json()).product;
    await db.product.update({where:{id:independent.productId},data:{active:false}});
    const staleCreate={...editAtomic,showUnitPrice:undefined,retailEnabled:true,
      expectedPriceRevision:beforePackStop.priceRevision,name:"Must not reopen",
      packChanges:[{...atomicPack,priceVnd:430000,unitsPerCarton:8}]};
    const duplicatePack=await call(atomicPath,"admin","PUT",staleCreate);
    assert.equal(duplicatePack.status,400);
    assert.deepEqual(await duplicatePack.json(),{error:"duplicate_sku"});
    assert.equal((await db.product.findUniqueOrThrow({where:{id:independent.productId}})).active,false);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:atomicSaved.id}})).name,atomic.name);
    // Existing mixed-case variant identities must be echoed, not normalized
    // while editing independent pack prices; new SKUs still normalize.
    const legacyVariantSku=prefix+"-atomic-a";
    await db.productVariant.update({where:{id:atomicSaved.variants[0].id},data:{sku:legacyVariantSku}});
    const legacyDetail=(await (await call(atomicPath,"admin")).json()).product;
    const legacyEdit={...editAtomic,showUnitPrice:undefined,retailEnabled:true,
      expectedPriceRevision:legacyDetail.priceRevision,
      variants:[{...editAtomic.variants[0]!,sku:legacyVariantSku}],
      packChanges:[{...editChange,expectedActive:false,expectedPriceVnd:430000,expectedUnitsPerCarton:8}]};
    const badSpelling=await call(atomicPath,"admin","PUT",{...legacyEdit,
      variants:[{...legacyEdit.variants[0]!,sku:legacyVariantSku.toUpperCase()}]});
    assert.equal(badSpelling.status,400);
    assert.deepEqual(await badSpelling.json(),{error:"variant_identity_immutable"});
    assert.equal((await call(atomicPath,"admin","PUT",legacyEdit)).status,200);
    assert.equal((await db.productVariant.findUniqueOrThrow({where:{id:atomicSaved.variants[0].id}})).sku,legacyVariantSku);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:independent.productId}})).active,true);
    const beforeStop=(await (await call(atomicPath,"admin")).json()).product;
    const freshPack={...editChange,expectedPriceVnd:430000,expectedUnitsPerCarton:8};
    const staleBody={...legacyEdit,expectedPriceRevision:beforeStop.priceRevision,packChanges:[freshPack]};
    assert.equal((await call(atomicPath,"admin","PUT",{...staleBody,expectedPriceRevision:undefined})).status,400);
    // Another admin stops just the theme, then the product itself. A stale
    // pack edit must not restore either selling flag or modify the pack.
    const variantId=atomicSaved.variants[0].id;
    await db.productVariant.update({where:{id:variantId},data:{active:false}});
    assert.equal((await call(atomicPath,"admin","PUT",staleBody)).status,409);
    assert.equal((await db.productVariant.findUniqueOrThrow({where:{id:variantId}})).active,false);
    await db.productVariant.update({where:{id:variantId},data:{active:true}});
    await db.product.update({where:{id:atomicSaved.id},data:{active:false}});
    assert.equal((await call(atomicPath,"admin","PUT",staleBody)).status,409);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:atomicSaved.id}})).active,false);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:independent.productId}})).priceVnd,430000n);
    // This test server intentionally has no configured image origin. Existing
    // stored media must not prevent a pack stop, but new references still fail.
    const imageA="11111111-1111-4111-8111-111111111111.jpg";
    const imageB="22222222-2222-4222-8222-222222222222.jpg";
    const imageC="33333333-3333-4333-8333-333333333333.jpg";
    await db.product.update({where:{id:atomicSaved.id},data:{active:true,imageKey:imageA,galleryJson:JSON.stringify([imageB])}});
    await db.productVariant.update({where:{id:variantId},data:{imageKey:imageB,galleryJson:JSON.stringify([imageA])}});
    const mediaDetail=(await (await call(atomicPath,"admin")).json()).product;
    const stopWithMedia={...legacyEdit,imageKey:imageA,galleryKeys:[imageB],
      variants:[{...legacyEdit.variants[0]!,imageKey:imageB,galleryKeys:[imageA]}],
      expectedPriceRevision:mediaDetail.priceRevision,
      packChanges:[{...freshPack,active:false}]};
    const invalidMedia=await call(atomicPath,"admin","PUT",{...stopWithMedia,imageKey:imageC});
    assert.equal(invalidMedia.status,503);
    assert.deepEqual(await invalidMedia.json(),{error:"image_unavailable"});
    assert.equal((await db.product.findUniqueOrThrow({where:{id:independent.productId}})).active,true);
    assert.equal((await call(atomicPath,"admin","PUT",stopWithMedia)).status,200);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:independent.productId}})).active,false);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:atomicSaved.id}})).imageKey,imageA);
    assert.equal((await db.productVariant.findUniqueOrThrow({where:{id:variantId}})).imageKey,imageB);
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    await db.productPack.deleteMany({where:{cartonProduct:{sku:{startsWith:prefix}}}});
    await db.productVariant.deleteMany({where:{sku:{startsWith:prefix}}});
    await db.product.deleteMany({where:{sku:{startsWith:prefix}}});
    await db.productGroup.deleteMany({where:{name:{startsWith:prefix}}});
    await db.customerChange.deleteMany({where:{customer:{user:{authSubject:{startsWith:prefix}}}}});
    await db.customer.deleteMany({where:{user:{authSubject:{startsWith:prefix}}}});
    await db.adminGrant.deleteMany({where:{user:{authSubject:{startsWith:prefix}}}});
    await db.user.deleteMany({where:{authSubject:{startsWith:prefix}}});
    await db.$disconnect();
  }
});
