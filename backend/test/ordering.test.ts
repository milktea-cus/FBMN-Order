import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {once} from "node:events";
import {test} from "node:test";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
import {stagePack,activateStagedPack} from "../src/product-packs";

test("customer cart, server pricing, checkout snapshots, retry and reorder are isolated",async()=>{
  const runtime=readConfig(process.env);assert.ok(runtime.url.startsWith("file:"));
  const db=createDb(runtime);
  const prefix="LOT05TEST";
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const key=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!key||!["admin","a","b"].includes(key)) return Response.json(null);
    return Response.json({user:{id:prefix+key,email:key+"@lot05.example.invalid",name:key,emailVerified:true},
      session:{userId:prefix+key,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const server=createApi(async()=>{},createAuthRoutes(db,provider));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const root="http://127.0.0.1:"+address.port+"/api/v1/me/";
  async function call(path:string,key:string|undefined,method="GET",body?:object,hidden=false){
    const response=await fetch(root+path,{method,headers:{"X-Tando-Client":"android",...(hidden?{"X-Tando-Price-View":"1"}:{}),
      ...(key?{Authorization:"Bearer "+key+".signed"}:{}),...(body?{"Content-Type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,data:await response.json()};
  }
  try {
    await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot05.example.invalid",role:"ADMIN"}});
    assert.equal((await call("cart",undefined)).status,401);
    assert.equal((await call("cart","admin")).status,403);
    for(const key of ["a","b"]){
      assert.equal((await call("cart",key)).status,403);
      const buyer=await db.customer.findFirstOrThrow({where:{user:{authSubject:prefix+key}}});
      await db.customerPriceAccess.create({data:{customerId:buyer.id,approved:true}});
    }
    const a=await call("cart","a");const b=await call("cart","b");
    assert.deepEqual(a.data.cart,{version:null,lines:[],totalVnd:0});
    assert.deepEqual(b.data.cart,a.data.cart);
    const group=await db.productGroup.create({data:{name:prefix}});
    const plain=await db.product.create({data:{groupId:group.id,sku:prefix+"P",name:"Plain",unit:"Chai",priceVnd:100n}});
    const parent=await db.product.create({data:{groupId:group.id,sku:prefix+"V",name:"Variant",unit:"Túi",priceVnd:200n,
      variants:{create:[{sku:prefix+"1",value1:"A",priceVnd:null},{sku:prefix+"2",value1:"B",priceVnd:300n}]}},include:{variants:true}});
    const v1=parent.variants.find(v=>v.sku===prefix+"1")!,v2=parent.variants.find(v=>v.sku===prefix+"2")!;
    const refs=[{productId:plain.id,variantId:null,quantity:2},{productId:parent.id,variantId:v1.id,quantity:1},
      {productId:parent.id,variantId:v2.id,quantity:3}];
    assert.equal((await call("cart/checkout","a","POST",{version:null,addressId:"no",invoice:false})).status,400);
    assert.equal((await call("cart","a","PUT",{version:null,items:[{productId:parent.id,variantId:null,quantity:1}]})).status,400);
    assert.equal((await call("cart","a","PUT",{version:null,items:[{...refs[0],quantity:1.5}]})).status,400);
    assert.equal((await call("cart","a","PUT",{version:null,items:[{...refs[0],unitPriceVnd:0}]})).status,400);
    const added=await call("cart","a","PUT",{version:null,items:refs});
    assert.equal(added.status,200);let cart=added.data.cart;
    assert.equal(cart.totalVnd,1300);
    assert.equal((await call("cart","b")).data.cart.totalVnd,0);
    assert.equal((await call("cart","a","PUT",{version:null,items:[]})).data.error,"cart_changed");
    const addr={label:"Shop",recipient:"Synthetic",phone:"000",address:"Synthetic street",latitude:9,longitude:105};
    const addressA=await call("addresses","a","POST",addr);
    const addressB=await call("addresses","b","POST",addr);
    assert.equal(addressA.status,201);assert.equal(addressB.status,201);
    let body={version:cart.version,addressId:addressA.data.address.id,invoice:true,notes:"Synthetic note"};
    assert.equal((await call("cart/checkout","a","POST",{...body,addressId:addressB.data.address.id})).data.error,"address_required");
    assert.equal((await call("cart/checkout","a","POST",body)).data.error,"invoice_required");
    assert.equal((await call("invoice","a","PUT",{legalName:"Synthetic business",taxCode:"123",billingAddress:"Synthetic billing",invoiceEmail:"billing@example.invalid"})).status,200);
    await db.product.update({where:{id:plain.id},data:{priceVnd:150n}});
    assert.equal((await call("cart/checkout","a","POST",body)).data.error,"order_price_changed");
    cart=(await call("cart","a","PUT",{version:cart.version,items:refs})).data.cart;
    assert.equal(cart.totalVnd,1400);
    body={...body,version:cart.version};
    const profile=await db.user.findUniqueOrThrow({where:{authSubject:prefix+"a"},include:{customer:true}});
    await db.customer.update({where:{id:profile.customer!.id},data:{name:"Synthetic owner",storeName:"Synthetic original store"}});
    const sent=await call("cart/checkout","a","POST",body);
    assert.equal(sent.status,200);const order=sent.data.order;
    assert.equal(order.totalVnd,1400);assert.equal(order.status,"NEW");
    assert.match(order.code,/^[0-9A-HJKMNP-TV-Z]{12}$/);
    assert.equal(order.items.length,3);assert.equal(order.invoice.taxCode,"123");
    assert.equal(order.latitude,9);
    assert.equal("customerIdentity" in order,false);
    const stored=await db.orderCheckout.findUniqueOrThrow({where:{orderId:order.id}});
    const captured={name:"Synthetic owner",storeName:"Synthetic original store"};
    assert.deepEqual(JSON.parse(stored.snapshotJson).customerIdentity,captured);
    await db.customer.update({where:{id:profile.customer!.id},data:{name:"Renamed owner",storeName:"Renamed store"}});
    const replayed=(await call("cart/checkout","a","POST",body)).data.order;
    assert.equal(replayed.id,order.id);assert.equal(replayed.code,order.code);
    assert.equal("customerIdentity" in replayed,false);
    assert.equal((await call("cart/checkout","a","POST",{...body,notes:"Different"})).data.error,"order_conflict");
    assert.equal((await call("cart","a")).data.cart.lines.length,0);
    assert.equal((await call("orders/"+order.id,"b")).status,404);
    assert.equal((await call("orders/"+order.id+"/reorder","b","POST",{version:null})).status,404);
    assert.equal((await call("orders","b")).data.orders.length,0);
    assert.equal((await call("orders","a")).data.orders.length,1);
    assert.deepEqual((await call("orders/search","a","POST",{offset:0,status:"DELIVERING"})).data.orders,[]);
    await db.order.update({where:{id:order.id},data:{status:"DELIVERING"}});
    const delivery=await call("orders/search","a","POST",{offset:0,status:"DELIVERING"});
    assert.equal(delivery.status,200);
    assert.deepEqual(delivery.data.orders.map((o:{id:string})=>o.id),[order.id]);
    assert.deepEqual((await call("orders/search","b","POST",{offset:0,status:"DELIVERING"})).data.orders,[]);
    assert.equal((await call("orders/search","a","POST",{offset:0,status:"COMPLETED"})).status,400);
    assert.equal((await call("orders/search","a","POST",{offset:0})).data.orders.length,1);
    await db.order.update({where:{id:order.id},data:{status:"NEW"}});
    await db.product.update({where:{id:plain.id},data:{priceVnd:250n,name:"Renamed"}});
    await db.productVariant.update({where:{id:v2.id},data:{active:false}});
    await call("invoice","a","PUT",{legalName:"Different",billingAddress:"Different"});
    await call("addresses/"+addressA.data.address.id,"a","DELETE");
    const historical=(await call("orders/"+order.id,"a")).data.order;
    assert.equal(historical.totalVnd,1400);
    assert.equal(historical.invoice.taxCode,"123");
    assert.equal(historical.address,addr.address);
    assert.equal("customerIdentity" in historical,false);
    assert.deepEqual(JSON.parse((await db.orderCheckout.findUniqueOrThrow({where:{orderId:order.id}})).snapshotJson).customerIdentity,captured);
    const current=(await call("cart","a")).data.cart;
    const reorder=await call("orders/"+order.id+"/reorder","a","POST",{version:current.version});
    assert.equal(reorder.status,200);
    assert.equal(reorder.data.skipped.length,1);
    assert.equal(reorder.data.cart.totalVnd,700);
    assert.equal(reorder.data.cart.lines.length,2);
    assert.equal((await call("orders","a")).data.orders.length,1);
    const purchased="orders/purchased-products";
    assert.equal((await call(purchased,"admin","POST",{offset:0})).status,403);
    assert.equal((await call(purchased,undefined,"POST",{offset:0})).status,401);
    assert.deepEqual((await call(purchased,"a","POST",{offset:0})).data.products,[]);
    await db.order.update({where:{id:order.id},data:{status:"COMPLETED",completedAt:new Date()}});
    const purchasedReply=await call(purchased,"a","POST",{offset:0});
    assert.equal(purchasedReply.status,200);
    assert.equal(purchasedReply.data.products.length,3);
    const plainHistory=purchasedReply.data.products.find((p:{sku:string})=>p.sku===plain.sku);
    assert.equal(plainHistory.name,"Renamed");
    assert.equal(plainHistory.quantity,2);
    assert.equal(plainHistory.priceVnd,250);
    const buyerId=profile.customer!.id;
    await db.customerPriceAccess.update({where:{customerId:buyerId},data:{approved:false,revision:{increment:1}}});
    const hiddenHistory=await call(purchased,"a","POST",{offset:0},true);
    assert.equal(hiddenHistory.status,200);
    assert.equal(hiddenHistory.data.canViewPrice,false);
    assert.ok(hiddenHistory.data.products.every((p:{priceVnd:number|null})=>p.priceVnd===null));
    for(const [path,method,body] of [
      ["cart","GET",undefined],["cart","PUT",{version:null,items:refs}],
      ["cart/checkout","POST",{version:reorder.data.cart.version,addressId:addressA.data.address.id,invoice:false}],
      ["orders/"+order.id+"/reorder","POST",{version:null}],
    ] as const){
      const denied=await call(path,"a",method,body,true);
      assert.equal(denied.status,403);assert.equal(denied.data.error,"price_approval_required");
    }
    assert.equal((await call("orders/"+order.id,"a")).data.order.totalVnd,1400);
    const historicalReplay=await call("cart/checkout","a","POST",body,true);
    assert.equal(historicalReplay.status,200);
    assert.equal(historicalReplay.data.order.id,order.id);
    assert.equal(historicalReplay.data.order.totalVnd,1400);
    assert.equal((await call("cart/checkout","a","POST",{...body,notes:"Different"},true)).data.error,"order_conflict");
    assert.equal((await call("orders","a")).data.orders.length,1);
    await db.customerPriceAccess.update({where:{customerId:buyerId},data:{approved:true,revision:{increment:1}}});
    const disabled=purchasedReply.data.products.find((p:{sku:string})=>p.sku===v2.sku);
    assert.equal(disabled.available,false);assert.equal(disabled.priceVnd,null);
    assert.deepEqual((await call(purchased,"b","POST",{offset:0})).data.products,[]);
    assert.deepEqual((await call(purchased,"a","POST",{offset:30})).data.products,[]);
    await db.order.update({where:{id:order.id},data:{status:"CANCELLED",completedAt:null}});
    assert.deepEqual((await call(purchased,"a","POST",{offset:0})).data.products,[]);
    const pack=await db.$transaction(tx=>stagePack(tx,parent.id,{sku:prefix+"PACK",baseVariantId:v1.id,
      unitsPerCarton:6,priceVnd:950,unit:"Bao"}));
    const packRefs=[{productId:parent.id,variantId:v1.id,quantity:2},
      {productId:pack.productId,variantId:null,quantity:3}];
    assert.equal((await call("cart","b","PUT",{version:null,items:packRefs})).data.error,"product_unavailable");
    await db.$transaction(tx=>activateStagedPack(tx,{baseProductId:parent.id,cartonProductId:pack.productId,
      baseVariantId:v1.id,sku:pack.sku,unit:"Bao",unitsPerCarton:6,priceVnd:950}));
    const mixed=await call("cart","b","PUT",{version:null,items:packRefs});
    assert.equal(mixed.status,200);assert.equal(mixed.data.cart.totalVnd,3250);
    const mixedOrder=await call("cart/checkout","b","POST",{version:mixed.data.cart.version,
      addressId:addressB.data.address.id,invoice:false});
    assert.equal(mixedOrder.status,200);
    const savedPack=mixedOrder.data.order.items.find((i:{sku:string})=>i.sku===pack.sku);
    assert.deepEqual([savedPack.productId,savedPack.variantId,savedPack.unit,savedPack.quantity,savedPack.unitPriceVnd,savedPack.lineTotalVnd],
      [pack.productId,null,"Bao",3,950,2850]);
    await db.order.update({where:{id:mixedOrder.data.order.id},data:{status:"COMPLETED",completedAt:new Date()}});
    const history=(await call(purchased,"b","POST",{offset:0})).data.products.find((i:{sku:string})=>i.sku===pack.sku);
    assert.deepEqual([history.productId,history.unit,history.quantity,history.priceVnd],[pack.productId,"Bao",3,950]);
    await db.product.update({where:{id:pack.productId},data:{priceVnd:0n}});
    const afterCheckout=(await call("cart","b")).data.cart;
    assert.equal(afterCheckout.lines.length,0);
    const retry=await call("orders/"+mixedOrder.data.order.id+"/reorder","b","POST",{version:afterCheckout.version});
    assert.equal(retry.status,200);assert.equal(retry.data.skipped.length,1);
    assert.equal(retry.data.cart.lines.length,1);
    const oldPack=(await call("orders/"+mixedOrder.data.order.id,"b")).data.order.items.find((i:{sku:string})=>i.sku===pack.sku);
    assert.equal(oldPack.unitPriceVnd,950);

    // LOT 03: direct retail references and stale offline refs cannot sell a notebook.
    const notebookGroup=await db.productGroup.create({data:{name:prefix+" notebook",code:prefix+"-NB",line:"NOTEBOOK"}});
    const notebook=await db.product.create({data:{groupId:notebookGroup.id,sku:prefix+"-NBBASE",name:"Notebook",unit:"Quyển",priceVnd:1000n}});
    const bookRef={productId:notebook.id,variantId:null,quantity:1};
    const bcart=(await call("cart","b")).data.cart;
    assert.equal((await call("cart","b","PUT",{version:bcart.version,items:[bookRef]})).data.error,"product_unavailable");
    await assert.rejects(db.$transaction(tx=>stagePack(tx,notebook.id,{sku:prefix+"-BADBOX",baseVariantId:null,unitsPerCarton:50,priceVnd:40000,unit:"Bao"})));
    const box=await db.$transaction(tx=>stagePack(tx,notebook.id,{sku:prefix+"-BOOKBOX",baseVariantId:null,unitsPerCarton:50,priceVnd:40000,unit:"Thùng"}));
    await db.$transaction(tx=>activateStagedPack(tx,{baseProductId:notebook.id,cartonProductId:box.productId,baseVariantId:null,
      sku:box.sku,unit:"Thùng",unitsPerCarton:50,priceVnd:40000}));
    const boxRefs=[{productId:box.productId,variantId:null,quantity:2}];
    const bookCart=await call("cart","b","PUT",{version:bcart.version,items:boxRefs});
    assert.equal(bookCart.status,200);
    assert.equal(bookCart.data.cart.lines[0].unitsPerCarton,50);
    await db.productPack.update({where:{cartonProductId:box.productId},data:{unitsPerCarton:60}});
    const bookCheckout={version:bookCart.data.cart.version,addressId:addressB.data.address.id,invoice:false};
    assert.equal((await call("cart/checkout","b","POST",bookCheckout)).data.error,"order_price_changed");
    const refreshedBook=await call("cart","b","PUT",{version:bookCart.data.cart.version,items:boxRefs});
    const bookOrder=await call("cart/checkout","b","POST",{...bookCheckout,version:refreshedBook.data.cart.version});
    assert.equal(bookOrder.status,200);
    const bookItem=bookOrder.data.order.items[0];
    assert.deepEqual([bookItem.productLine,bookItem.unitsPerCarton,bookItem.unitPriceVnd,bookItem.quantity],["NOTEBOOK",60,40000,2]);
    await db.productGroup.update({where:{id:notebookGroup.id},data:{line:"STATIONERY"}});
    await db.productPack.update({where:{cartonProductId:box.productId},data:{unitsPerCarton:70}});
    const historic=(await call("orders/"+bookOrder.data.order.id,"b")).data.order.items[0];
    assert.deepEqual([historic.productLine,historic.unitsPerCarton],["NOTEBOOK",60]);
    const emptyBookCart=(await call("cart","b")).data.cart;
    const unsafeReorder=await call("orders/"+bookOrder.data.order.id+"/reorder","b","POST",{version:emptyBookCart.version});
    assert.equal(unsafeReorder.status,200);assert.equal(unsafeReorder.data.skipped.length,1);
    assert.equal(unsafeReorder.data.cart.lines.length,0);

  } finally {
    await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
    await db.$disconnect();
  }
});
