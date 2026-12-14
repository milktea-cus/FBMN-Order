import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {listPacks,stagePack,assertLegacyProductEdit,editPack,discardPack,activateStagedPack} from "../src/product-packs";
import {quote} from "../src/ordering-routes";

test("SKU-01 independent carton price/unit, exact base variant, staging and zero-price protection",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);const prefix="TEST-PACK-"+randomUUID().slice(0,8).toUpperCase();
  try{
    const g=await db.productGroup.create({data:{name:prefix}});
    const base=await db.product.create({data:{groupId:g.id,sku:prefix+"-BASE",name:"Synthetic",unit:"Chai",priceVnd:100n}});
    const family=await db.product.create({data:{groupId:g.id,sku:prefix+"-FAMILY",name:"Synthetic family",unit:"Chai",priceVnd:200n}});
    const v=await db.productVariant.create({data:{productId:family.id,sku:prefix+"-V",value1:"A",priceVnd:250n}});
    const input={sku:prefix+"-C",baseVariantId:null,unitsPerCarton:6,priceVnd:550};
    const pack=await db.$transaction(tx=>stagePack(tx,base.id,input));
    assert.equal(pack.active,false);
    assert.deepEqual(await db.$transaction(tx=>stagePack(tx,base.id,input)),pack);
    await assert.rejects(db.$transaction(tx=>stagePack(tx,base.id,{...input,unitsPerCarton:7})));
    assert.deepEqual(await db.$transaction(tx=>listPacks(tx,base.id,false)),[]);
    assert.equal((await db.$transaction(tx=>listPacks(tx,base.id,true)))[0]?.baseSku,base.sku);
    await assert.rejects(db.$transaction(tx=>stagePack(tx,family.id,{...input,sku:prefix+"-BAD"})));
    await assert.rejects(db.$transaction(tx=>stagePack(tx,base.id,{...input,sku:prefix+"-BAD",baseVariantId:v.id})));
    await assert.rejects(db.$transaction(tx=>stagePack(tx,base.id,{...input,sku:v.sku})));
    await assert.rejects(db.$transaction(tx=>stagePack(tx,base.id,{...input,sku:prefix+"-BAD",unitsPerCarton:0})));
    await assert.rejects(db.$transaction(tx=>stagePack(tx,pack.productId,{...input,sku:prefix+"-BAD"})));
    const vp=await db.$transaction(tx=>stagePack(tx,family.id,{...input,sku:prefix+"-VC",baseVariantId:v.id,priceVnd:1400}));
    assert.equal((await db.$transaction(tx=>listPacks(tx,family.id,true)))[0]?.baseSku,v.sku);
    const refs=[{productId:base.id,variantId:null,quantity:2},{productId:pack.productId,variantId:null,quantity:1}];
    await assert.rejects(db.$transaction(tx=>quote(tx,refs)));
    const activation={baseProductId:base.id,cartonProductId:pack.productId,baseVariantId:null,
      sku:pack.sku,unit:"Thùng",unitsPerCarton:6,priceVnd:550};
    await assert.rejects(db.$transaction(tx=>activateStagedPack(tx,{...activation,priceVnd:0})));
    await assert.rejects(db.$transaction(tx=>activateStagedPack(tx,{...activation,priceVnd:551})));
    await assert.rejects(db.$transaction(tx=>activateStagedPack(tx,{...activation,unitsPerCarton:7})));
    await db.$transaction(tx=>activateStagedPack(tx,activation));
    await assert.rejects(db.$transaction(tx=>activateStagedPack(tx,activation)));
    const lines=await db.$transaction(tx=>quote(tx,refs));
    assert.deepEqual(lines.map(x=>[x.sku,x.unit,x.unitPriceVnd,x.quantity]),[[base.sku,"Chai",100,2],[pack.sku,"Thùng",550,1]]);
    assert.equal((await db.$transaction(tx=>listPacks(tx,base.id,false)))[0]?.unitsPerCarton,6);
    await db.product.update({where:{id:pack.productId},data:{priceVnd:0n}});
    assert.deepEqual(await db.$transaction(tx=>listPacks(tx,base.id,false)),[]);
    assert.equal((await db.$transaction(tx=>quote(tx,refs,lines)))[1]?.available,false);
    await assert.rejects(db.$transaction(tx=>quote(tx,refs)));
    await db.product.update({where:{id:vp.productId},data:{active:true}});
    await db.productVariant.update({where:{id:v.id},data:{active:false}});
    await assert.rejects(db.$transaction(tx=>quote(tx,[{productId:vp.productId,variantId:null,quantity:1}])));
    await assert.rejects(db.$transaction(tx=>assertLegacyProductEdit(tx,{...base,variants:[]},{groupId:g.id,unit:"Hộp"},0)));
    assert.equal((await db.product.findUniqueOrThrow({where:{id:base.id}})).priceVnd,100n);
  }finally{await db.$disconnect();}
});


test("Admin explicitly opens and stops pack sale, rejects stale state, and discards only unused inactive packs",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);const prefix="TEST-PACK-ADMIN-"+randomUUID().slice(0,8).toUpperCase();
  try{
    const g=await db.productGroup.create({data:{name:prefix}});
    const base=await db.product.create({data:{groupId:g.id,sku:prefix+"-BASE",name:"Synthetic",unit:"Chai",priceVnd:100n}});
    const other=await db.product.create({data:{groupId:g.id,sku:prefix+"-OTHER",name:"Other",unit:"Chai",priceVnd:200n}});
    const input={sku:prefix+"-C",baseVariantId:null,unitsPerCarton:6,priceVnd:550,unit:"Bao"};
    const pack=await db.$transaction(tx=>stagePack(tx,base.id,input));
    const edit={priceVnd:600,expectedPriceVnd:550,active:false,expectedActive:false};
    await assert.rejects(db.$transaction(tx=>editPack(tx,other.id,pack.productId,edit)));
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,{...edit,priceVnd:0,active:true})));
    assert.equal((await db.$transaction(tx=>editPack(tx,base.id,pack.productId,edit))).priceVnd,600);
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,edit)));
    const stored=(await db.$transaction(tx=>listPacks(tx,base.id,true)))[0];
    assert.equal(stored?.unit,"Bao");assert.equal(stored?.priceVnd,600);assert.equal(stored?.unitsPerCarton,6);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:base.id}})).priceVnd,100n);
    await assert.rejects(db.$transaction(tx=>discardPack(tx,base.id,pack.productId,550)));
    assert.deepEqual(await db.$transaction(tx=>listPacks(tx,base.id,false)),[]);
    const open={priceVnd:600,expectedPriceVnd:600,active:true,expectedActive:false};
    await db.product.update({where:{id:base.id},data:{active:false}});
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,open)));
    await db.product.update({where:{id:base.id},data:{active:true}});
    await db.productGroup.update({where:{id:g.id},data:{active:false}});
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,open)));
    await db.productGroup.update({where:{id:g.id},data:{active:true}});
    await db.$transaction(tx=>editPack(tx,base.id,pack.productId,open));
    assert.equal((await db.$transaction(tx=>listPacks(tx,base.id,false)))[0]?.priceVnd,600);
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,open)));
    await assert.rejects(db.$transaction(tx=>discardPack(tx,base.id,pack.productId,600)));
    assert.equal((await db.$transaction(tx=>quote(tx,[{productId:pack.productId,variantId:null,quantity:1}])))[0]?.unit,"Bao");
    await db.$transaction(tx=>editPack(tx,base.id,pack.productId,{priceVnd:600,expectedPriceVnd:600,active:false,expectedActive:true}));
    const customer=await db.customer.create({data:{name:prefix}});
    await db.customerCart.create({data:{customerId:customer.id,version:randomUUID(),linesJson:JSON.stringify([{productId:pack.productId,sku:pack.sku}])}});
    await assert.rejects(db.$transaction(tx=>discardPack(tx,base.id,pack.productId,600)));
    await db.customerCart.delete({where:{customerId:customer.id}});
    const order=await db.order.create({data:{customerId:customer.id,code:prefix,idempotencyKey:prefix,totalVnd:600n,recipient:"Synthetic",phone:"0900000000",addressSnapshot:"Synthetic",
      items:{create:{productId:pack.productId,skuSnapshot:pack.sku,nameSnapshot:"Synthetic",unitSnapshot:"Bao",quantity:1,unitPriceVnd:600n,lineTotalVnd:600n}}}});
    await assert.rejects(db.$transaction(tx=>discardPack(tx,base.id,pack.productId,600)));
    assert.equal((await db.orderItem.findFirstOrThrow({where:{orderId:order.id}})).unitPriceVnd,600n);
    const draft=await db.$transaction(tx=>stagePack(tx,base.id,{...input,sku:prefix+"-D"}));
    await db.$transaction(tx=>discardPack(tx,base.id,draft.productId,550));
    assert.equal(await db.product.findUnique({where:{id:draft.productId}}),null);
    const corrected=await db.$transaction(tx=>stagePack(tx,other.id,{...input,sku:draft.sku}));
    assert.notEqual(corrected.productId,draft.productId);
    assert.equal((await db.$transaction(tx=>listPacks(tx,other.id,true)))[0]?.baseSku,other.sku);
  }finally{await db.$disconnect();}
});

test("Admin can price and activate a staged variant carton in one write only when its linked variant is sellable",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);const prefix="TEST-PACK-OPEN-"+randomUUID().slice(0,8).toUpperCase();
  try{
    const g=await db.productGroup.create({data:{name:prefix}});
    const base=await db.product.create({data:{groupId:g.id,sku:prefix+"-BASE",name:"Synthetic",unit:"Gói",priceVnd:100n}});
    const variant=await db.productVariant.create({data:{productId:base.id,sku:prefix+"-V",value1:"A",priceVnd:120n,active:false}});
    const pack=await db.$transaction(tx=>stagePack(tx,base.id,{sku:prefix+"-C",baseVariantId:variant.id,unitsPerCarton:6,priceVnd:0}));
    const open={priceVnd:650,expectedPriceVnd:0,active:true,expectedActive:false};
    await assert.rejects(db.$transaction(tx=>editPack(tx,base.id,pack.productId,open)));
    const unchanged=await db.product.findUniqueOrThrow({where:{id:pack.productId}});
    assert.equal(unchanged.priceVnd,0n);assert.equal(unchanged.active,false);
    await db.productVariant.update({where:{id:variant.id},data:{active:true}});
    await db.$transaction(tx=>editPack(tx,base.id,pack.productId,open));
    const visible=await db.$transaction(tx=>listPacks(tx,base.id,false));
    assert.equal(visible.length,1);assert.equal(visible[0]?.sku,pack.sku);assert.equal(visible[0]?.priceVnd,650);
    assert.equal((await db.productVariant.findUniqueOrThrow({where:{id:variant.id}})).priceVnd,120n);
    await db.$transaction(tx=>editPack(tx,base.id,pack.productId,{priceVnd:650,expectedPriceVnd:650,active:false,expectedActive:true}));
    assert.deepEqual(await db.$transaction(tx=>listPacks(tx,base.id,false)),[]);
    await db.$transaction(tx=>editPack(tx,base.id,pack.productId,{priceVnd:650,expectedPriceVnd:650,active:true,expectedActive:false}));
    assert.equal((await db.$transaction(tx=>quote(tx,[{productId:pack.productId,variantId:null,quantity:1}])))[0]?.unitPriceVnd,650);
  }finally{await db.$disconnect();}
});


test("VPP Hộp packs are independently quoted, whole boxes retain their unit price, and notebooks reject Hộp",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);const prefix="TEST-PACK-BOX-"+randomUUID().slice(0,8).toUpperCase();
  try{
    const g=await db.productGroup.create({data:{name:prefix,line:"STATIONERY"}});
    const nb=await db.productGroup.create({data:{name:prefix+"-NB",line:"NOTEBOOK"}});
    const base=await db.product.create({data:{groupId:g.id,sku:prefix+"-BASE",name:"Synthetic",unit:"Cái",priceVnd:5000n,retailEnabled:false}});
    const notebook=await db.product.create({data:{groupId:nb.id,sku:prefix+"-NB",name:"Synthetic notebook",unit:"Quyển",priceVnd:5000n,retailEnabled:false}});
    const whole=await db.product.create({data:{groupId:g.id,sku:prefix+"-WHOLE",name:"Synthetic whole box",unit:"Hộp",priceVnd:318000n}});
    const input={sku:prefix+"-BOX",baseVariantId:null,unitsPerCarton:12,priceVnd:54000,unit:"Hộp"};
    await assert.rejects(db.$transaction(tx=>stagePack(tx,notebook.id,input)),/invalid_pack_unit/);
    const staged=await db.$transaction(tx=>stagePack(tx,base.id,input));
    await db.$transaction(tx=>editPack(tx,base.id,staged.productId,{priceVnd:54000,expectedPriceVnd:54000,active:true,expectedActive:false}));
    const lines=await db.$transaction(tx=>quote(tx,[{productId:staged.productId,variantId:null,quantity:3},{productId:whole.id,variantId:null,quantity:1}]));
    assert.deepEqual(lines.map(l=>[l.unit,l.quantity,l.unitPriceVnd,l.unitsPerCarton]),[["Hộp",3,54000,12],["Hộp",1,318000,undefined]]);
    await assert.rejects(db.$transaction(tx=>quote(tx,[{productId:base.id,variantId:null,quantity:1}])));
    assert.equal((await db.$transaction(tx=>listPacks(tx,base.id,false)))[0]?.unit,"Hộp");
  }finally{
    await db.productPack.deleteMany({where:{cartonProduct:{sku:{startsWith:prefix}}}});
    await db.product.deleteMany({where:{sku:{startsWith:prefix}}});
    await db.productGroup.deleteMany({where:{name:{startsWith:prefix}}});
    await db.$disconnect();
  }
});

test("BB-02 legacy standalone references resolve only to their exact migrated variant",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);const key=randomUUID().replaceAll("-","");
  const legacy="old-"+key, familyId="td-bbp-"+key, variantId="td-bbv-"+legacy;
  try{
    const g=await db.productGroup.create({data:{name:"Synthetic BB "+key}});
    const family=await db.product.create({data:{id:familyId,groupId:g.id,sku:"TD-FAM-"+key.slice(0,12).toUpperCase(),
      name:"Synthetic family",unit:"Bịch",priceVnd:100n,variants:{create:[
        {id:variantId,sku:"BB-"+key+"-A",value1:"Phi 6",priceVnd:300n},
        {sku:"BB-"+key+"-B",value1:"Phi 8",priceVnd:500n}
      ]}}});
    const original={productId:legacy,variantId:null,quantity:2};
    const current={productId:family.id,variantId,quantity:2};
    const [line]=await db.$transaction(tx=>quote(tx,[original]));
    assert.deepEqual(line&&[line.productId,line.variantId,line.sku,line.unitPriceVnd,line.quantity],
      [family.id,variantId,"BB-"+key+"-A",300,2]);
    await assert.rejects(db.$transaction(tx=>quote(tx,[original,current])),/product_unavailable/);
    await assert.rejects(db.$transaction(tx=>quote(tx,[{...original,variantId:"wrong"}])),/product_unavailable/);
    await db.productVariant.update({where:{id:variantId},data:{active:false}});
    await assert.rejects(db.$transaction(tx=>quote(tx,[original])),/product_unavailable/);
    await db.productVariant.update({where:{id:variantId},data:{active:true}});
    // An existing standalone product is authoritative, never an alias.
    await db.product.create({data:{id:legacy,groupId:g.id,sku:"BB-"+key+"-C",name:"Real",unit:"Bịch",priceVnd:700n}});
    const [real]=await db.$transaction(tx=>quote(tx,[original]));
    assert.equal(real?.sku,"BB-"+key+"-C");
  }finally{await db.$disconnect();}
});
