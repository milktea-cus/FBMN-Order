import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {once} from "node:events";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
test("LOT 07A manual customers, admin orders and verified enrollment keep one history",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),prefix="LOT07A";
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const name=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!name||!["admin","invited","unverified","other"].includes(name))return Response.json(null);
    const key=name==="unverified"?"invited":name;
    return Response.json({user:{id:prefix+key,email:key+"@lot07a.example.invalid",name:key,emailVerified:name!=="unverified"},
      session:{userId:prefix+key,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const server=createApi(async()=>{},createAuthRoutes(db,provider));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const root="http://127.0.0.1:"+addr.port+"/api/v1/";
  async function call(path:string,who:string,body?:object,method?:string){
    const response=await fetch(root+path,{method:method??(body?"POST":"GET"),headers:{"X-Tando-Client":"android",Authorization:"Bearer "+who+".signed",
      ...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,data:await response.json()};
  }
  try{
    const admin=await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot07a.example.invalid",role:"ADMIN"}});
    const group=await db.productGroup.create({data:{name:prefix}});
    const product=await db.product.create({data:{groupId:group.id,sku:prefix+"-P",name:"Fixture",unit:"Cai",priceVnd:5000n,
      variants:{create:{sku:prefix+"-V",value1:"A",priceVnd:6000n}}},include:{variants:true}});
    const create={operationId:randomUUID(),name:"LOT07A Fixture",storeName:"",phone:"",notes:"",address:"",zalo:"0900000001"};
    assert.equal((await call("admin/customers/create","other",create)).status,403);
    assert.equal(await db.user.findUnique({where:{authSubject:prefix+"other"}}),null);
    assert.equal((await call("me","other")).status,200);
    const other=await db.user.findUniqueOrThrow({where:{authSubject:prefix+"other"},include:{customer:true}});
    const result=await call("admin/customers/create","admin",create);assert.equal(result.status,200);
    const customer=result.data.customer,id=customer.id;
    assert.equal(customer.code,null);assert.equal(customer.userId,null);assert.equal(customer.zalo,"0900000001");
    assert.equal((await call("admin/customers/create","admin",create)).data.customer.id,id);
    assert.equal(await db.customerChange.count({where:{customerId:id}}),1);
    const edit=await call("admin/customers/"+id+"/edit","admin",{...create,operationId:randomUUID(),revision:customer.updatedAt,name:"LOT07A Renamed",storeName:"LOT07A Original Shop",address:"Synthetic"});
    assert.equal(edit.status,200);assert.equal(edit.data.customer.name,"LOT07A Renamed");
    const order={operationId:randomUUID(),customerId:id,addressId:null,recipient:"Fixture",phone:"",address:"",invoice:false,notes:"",
      items:[{itemId:null,productId:product.id,variantId:product.variants[0]!.id,quantity:2,unitPriceVnd:7000}]};
    assert.equal((await call("admin/orders/create","other",order)).status,403);
    const direct=await call("admin/orders/create","admin",order);assert.equal(direct.status,200);
    const o=direct.data.order;assert.equal(o.totalVnd,14000);assert.equal(o.source,"ADMIN");
    assert.match(o.code,/^[0-9A-HJKMNP-TV-Z]{12}$/);
    assert.deepEqual(o.customerIdentity,{name:"LOT07A Renamed",storeName:"LOT07A Original Shop"});
    await db.customer.update({where:{id},data:{storeName:"LOT07A New Shop"}});
    const byOldShop=await call("admin/orders/search","admin",{query:"LOT07A Original Shop",offset:0,status:null});
    assert.equal(byOldShop.status,200);
    assert.deepEqual(byOldShop.data.orders[0]?.customerIdentity,o.customerIdentity);
    assert.equal(byOldShop.data.orders[0]?.customer.storeName,"LOT07A New Shop");
    const byNewShop=await call("admin/orders/search","admin",{query:"LOT07A New Shop",offset:0,status:null});
    assert.equal(byNewShop.data.orders[0]?.id,o.id);
    const replayed=(await call("admin/orders/create","admin",order)).data.order;
    assert.equal(replayed.id,o.id);assert.equal(replayed.code,o.code);
    const byCode=await call("admin/orders/search","admin",{query:o.code,offset:0,status:null});
    assert.equal(byCode.status,200);assert.equal(byCode.data.orders[0]?.id,o.id);
    assert.equal((await call("admin/orders/create","admin",{...order,notes:"changed"})).status,400);
    assert.equal(await db.order.count({where:{customerId:id}}),1);
    assert.equal(await db.notification.count({where:{orderId:o.id,userId:admin.id,kind:"ORDER_NEW"}}),1);
    assert.equal(await db.notification.count({where:{orderId:o.id,kind:"ORDER_STATUS"}}),0);
    let rev=o.revision;
    for(const status of ["CONFIRMED","DELIVERING","COMPLETED"]){
      const changed=await call("admin/orders/"+o.id+"/status","admin",{operationId:randomUUID(),revision:rev,status,reason:"fixture"});
      assert.equal(changed.status,200);rev=changed.data.order.revision;
    }
    assert.equal((await call("admin/customers/"+id,"admin")).data.customer.lifetimeVnd,"14000");
    const reserved=await call("admin/customers/"+id+"/activation","admin",{operationId:randomUUID(),email:"invited@lot07a.example.invalid"});
    assert.equal(reserved.status,200);
    assert.equal((await call("admin/customers/"+id,"admin")).data.customer.accountState,"PENDING");
    assert.equal((await call("me","unverified")).status,403);
    assert.equal((await db.customer.findUniqueOrThrow({where:{id}})).code,null);
    assert.equal((await call("me","invited")).status,200);
    const linked=await db.customer.findUniqueOrThrow({where:{id}});
    assert.ok(linked.code?.startsWith("KH-"));assert.ok(linked.userId);
    assert.equal(await db.customerActivation.count({where:{customerId:id}}),0);
    assert.equal((await call("me/profile","invited")).data.profile.id,id);
    assert.equal((await call("me/profile","invited")).data.profile.zalo,"0900000001");
    assert.equal((await call("me/profile","other")).data.profile.zalo,null);
    assert.equal((await call("me/profile","invited",{zalo:"invalid"},"PATCH")).status,400);
    assert.equal((await call("me/profile","invited",{zalo:"+84900000002"},"PATCH")).data.profile.zalo,"0900000002");
    assert.equal((await call("admin/orders/"+o.id,"admin")).data.order.customer.zalo,"0900000002");
    const exported=(await call("admin/orders/"+o.id+"/export","admin")).data.order;
    assert.equal(exported.totalVnd,14000);
    assert.deepEqual(exported.customerIdentity,o.customerIdentity);
    assert.equal((await call("admin/orders/"+o.id+"/export","other")).status,403);
    const search=await call("admin/customers/search","admin",{query:"LOT07A Renamed",filter:"ALL",offset:0});
    assert.equal(search.status,200);assert.equal(search.data.customers[0].zalo,"0900000002");
    assert.equal(search.data.customers[0].addresses[0].address,"Synthetic");
    assert.equal((await call("admin/customers/"+id,"admin")).data.customer.zalo,"0900000002");
    assert.equal((await call("me/profile","invited",{zalo:null},"PATCH")).data.profile.zalo,null);
    assert.equal((await call("admin/orders/"+o.id,"admin")).data.order.customer.zalo,null);
    const customerOrder=await call("me/orders/"+o.id,"invited");
    assert.equal(customerOrder.status,200);
    assert.equal(customerOrder.data.order.totalVnd,14000);
    assert.equal("customerIdentity" in customerOrder.data.order,false);
    assert.equal((await call("me/orders/"+o.id,"other")).status,404);
    assert.equal((await call("me/profile","other")).data.profile.id,other.customer!.id);
    assert.equal((await call("me","invited")).status,200);
    assert.equal(await db.customerChange.count({where:{customerId:id,kind:"ACTIVATE"}}),1);
    assert.equal((await call("admin/customers/"+id,"admin")).data.customer.lifetimeVnd,"14000");
    assert.equal(await db.orderStatusHistory.count({where:{orderId:o.id,actorId:admin.id}}),4);
    const legacy=await db.order.create({data:{customerId:id,code:"DH-987654321012",idempotencyKey:randomUUID(),
      totalVnd:0n,recipient:"Legacy",phone:"",addressSnapshot:"Nhận trực tiếp",status:"CANCELLED"}});
    const legacyDetail=await call("admin/orders/"+legacy.id,"admin");
    assert.equal(legacyDetail.status,200);assert.equal(legacyDetail.data.order.customerIdentity,null);
    assert.equal(legacyDetail.data.order.code,"DH-987654321012");
    const newOrder=await call("admin/orders/create","admin",{...order,operationId:randomUUID()});assert.equal(newOrder.status,200);
    assert.match(newOrder.data.order.code,/^[0-9A-HJKMNP-TV-Z]{12}$/);
    assert.notEqual(newOrder.data.order.code,o.code);
    assert.deepEqual(newOrder.data.order.customerIdentity,{name:"LOT07A Renamed",storeName:"LOT07A New Shop"});
    assert.equal(await db.notification.count({where:{orderId:newOrder.data.order.id,userId:linked.userId!}}),1);
    await db.orderCheckout.create({data:{orderId:legacy.id,requestHash:"legacy-fixture",snapshotJson:"{invalid"}});
    const legacySearch=await call("admin/orders/search","admin",{query:legacy.code,offset:0,status:"CANCELLED"});
    assert.equal(legacySearch.status,200);
    assert.equal(legacySearch.data.orders[0]?.id,legacy.id);
    assert.equal(legacySearch.data.orders[0]?.customerIdentity,null);
    const allCancelled=await call("admin/orders/search","admin",{query:"",offset:0,status:"CANCELLED"});
    assert.equal(allCancelled.status,200);
    assert.equal(allCancelled.data.orders.find((entry:{id:string})=>entry.id===legacy.id)?.customerIdentity,null);
    const healthySearch=await call("admin/orders/search","admin",{query:"LOT07A Original Shop",offset:0,status:null});
    assert.equal(healthySearch.status,200);assert.equal(healthySearch.data.orders[0]?.id,o.id);
    // Page a historical-only shop match with interleaved statuses and a
    // deterministic sort. Fixtures are local and removed before other tests.
    const fixtures=Array.from({length:24},(_,i)=>({
      id:"lot12a-page-"+i,customerId:id,code:"LOT12A-PAGE-"+i,idempotencyKey:"lot12a-page-"+i,
      status:i%11===0&&i<22?"CANCELLED" as const:"NEW" as const,
      totalVnd:0n,recipient:"Page fixture",phone:"",addressSnapshot:"Nhận trực tiếp",
      createdAt:new Date(Date.UTC(2026,11,1,0,0,i))
    }));
    const fixtureIds=fixtures.map(f=>f.id);
    try{
      await db.$transaction(async tx=>{
        await tx.order.createMany({data:fixtures});
        await tx.orderCheckout.createMany({data:fixtures.map(f=>({orderId:f.id,requestHash:"page-"+f.id,
          snapshotJson:JSON.stringify({customerIdentity:{name:"Page owner",storeName:"LOT12A historical page shop"}})}))});
      });
      const filtered=fixtures.filter(f=>f.status==="NEW").reverse().map(f=>f.id);
      const query="LOT12A historical page shop";
      const first=await call("admin/orders/search","admin",{query,offset:0,status:"NEW"});
      assert.equal(first.status,200);
      assert.deepEqual(first.data.orders.map((entry:{id:string})=>entry.id),filtered.slice(0,20));
      assert.equal(first.data.nextOffset,20);
      const last=await call("admin/orders/search","admin",{query,offset:first.data.nextOffset,status:"NEW"});
      assert.equal(last.status,200);
      assert.deepEqual(last.data.orders.map((entry:{id:string})=>entry.id),filtered.slice(20));
      assert.equal(last.data.nextOffset,null);
      const cancelled=await call("admin/orders/search","admin",{query,offset:0,status:"CANCELLED"});
      assert.equal(cancelled.status,200);
      assert.deepEqual(cancelled.data.orders.map((entry:{id:string})=>entry.id),fixtures.filter(f=>f.status==="CANCELLED").reverse().map(f=>f.id));
      assert.equal(cancelled.data.nextOffset,null);
    }finally{
      await db.$transaction(async tx=>{
        await tx.orderCheckout.deleteMany({where:{orderId:{in:fixtureIds}}});
        await tx.order.deleteMany({where:{id:{in:fixtureIds}}});
      });
    }
    const second=await call("admin/customers/create","admin",{...create,operationId:randomUUID()});
    assert.equal(second.status,200);
    assert.equal((await call("admin/customers/"+second.data.customer.id+"/activation","admin",{operationId:randomUUID(),email:"invited@lot07a.example.invalid"})).status,409);
  }finally{server.close();await once(server,"close");await db.$disconnect();}
});
