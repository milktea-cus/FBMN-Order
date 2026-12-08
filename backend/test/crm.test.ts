import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {once} from "node:events";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import type {OrderStatus} from "@prisma/client";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
import {salesWindow,salesRange} from "../src/crm-routes";

test("LOT 07 calendar boundaries in Vietnam, Monday weeks and leap year",()=>{
  const bounds=(p:Parameters<typeof salesWindow>[0],date:string)=>{
    const w=salesWindow(p,date);return [w.from.toISOString(),w.to.toISOString()];
  };
  assert.deepEqual(bounds("DAY","2026-12-02"),["2026-12-01T17:00:00.000Z","2026-12-02T17:00:00.000Z"]);
  assert.deepEqual(bounds("WEEK","2026-12-02"),["2026-11-29T17:00:00.000Z","2026-12-06T17:00:00.000Z"]);
  assert.deepEqual(bounds("MONTH","2028-02-29"),["2028-01-31T17:00:00.000Z","2028-02-29T17:00:00.000Z"]);
  assert.deepEqual(bounds("QUARTER","2026-12-02"),["2026-09-30T17:00:00.000Z","2026-12-31T17:00:00.000Z"]);
  assert.deepEqual(bounds("YEAR","2026-12-02"),["2025-12-31T17:00:00.000Z","2026-12-31T17:00:00.000Z"]);
  assert.equal(salesRange("2026-12-01","2026-12-02").to.toISOString(),"2026-12-02T17:00:00.000Z");
  assert.throws(()=>salesRange("2026-12-02","2026-12-01"));
  assert.throws(()=>salesRange("2026-01-01","2027-01-02"));
  for(const d of ["2026-02-29","2026-04-31","2026-2-01","2026-00-01","2099-13-01","0000-01-01"])
    assert.throws(()=>salesWindow("DAY",d));
});

test("LOT 07 CRM and five report dimensions reconcile snapshots, authorization and date edges",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),prefix="LOT07TEST";
  const names=["admin","buyer","other","stale","never"];
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const name=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!name||!names.includes(name))return Response.json(null);
    return Response.json({user:{id:prefix+name,email:name+"@lot07.example.invalid",name,emailVerified:true},
      session:{userId:prefix+name,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const server=createApi(async()=>{},createAuthRoutes(db,provider));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const root="http://127.0.0.1:"+addr.port+"/api/v1/admin/";
  async function call(path:string,who:string|undefined,body?:object){
    const response=await fetch(root+path,{method:body?"POST":"GET",headers:{
      "X-Tando-Client":"android",...(who?{Authorization:"Bearer "+who+".signed"}:{}),
      ...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,data:await response.json()};
  }
  try{
    await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot07.example.invalid",role:"ADMIN"}});
    async function customer(who:string){
      const user=await db.user.create({data:{authSubject:prefix+who,email:who+"@lot07.example.invalid",
        customer:{create:{code:prefix+who,name:prefix+" "+who,storeName:"Synthetic "+who,phone:"000"+who,
          addresses:{create:{label:"Sample",recipient:who,phone:"000",address:"LOT07 synthetic address"}},
          invoice:{create:{legalName:"Synthetic",taxCode:"000"}}}}},include:{customer:true}});
      return user.customer!;
    }
    const buyer=await customer("buyer"),other=await customer("other"),stale=await customer("stale"),never=await customer("never");
    const group=await db.productGroup.create({data:{name:prefix}});
    const p=await db.product.create({data:{groupId:group.id,sku:prefix+"P",name:"Current plain",unit:"Chai",priceVnd:9999n}});
    const vp=await db.product.create({data:{groupId:group.id,sku:prefix+"V",name:"Current variant",unit:"Tui",priceVnd:9999n,
      variants:{create:{sku:prefix+"V1",value1:"A",priceVnd:9999n}}}});
    async function order(customerId:string,status:OrderStatus,at:string|null,items:{productId:string|null;sku:string;name:string;unit:string;quantity:number;price:bigint;line?:"NOTEBOOK"|"STATIONERY"}[],override?:bigint){
      const id=randomUUID();
      return db.order.create({data:{customerId,status,code:id,idempotencyKey:id,
        createdAt:new Date("2020-01-01T00:00:00Z"),completedAt:at?new Date(at):null,
        recipient:"Synthetic",phone:"000",addressSnapshot:"Synthetic",totalVnd:override??items.reduce((sum,i)=>sum+i.price*BigInt(i.quantity),0n),
        items:{create:items.map(i=>({productId:i.productId,skuSnapshot:i.sku,nameSnapshot:i.name,unitSnapshot:i.unit,
          quantity:i.quantity,unitPriceVnd:i.price,lineTotalVnd:i.price*BigInt(i.quantity),productLineSnapshot:i.line??null}))}}});
    }
    const plain={productId:p.id,sku:p.sku,name:"Old plain",unit:"Chai",quantity:2,price:100n};
    const variant={productId:vp.id,sku:prefix+"V1",name:"Old variant A",unit:"Tui",quantity:3,price:100n};
    const missing={productId:null,sku:prefix+"LEGACY",name:"Legacy",unit:"Cai",quantity:1,price:500n};
    const w=salesWindow("DAY","2037-05-10");
    const start=w.from.toISOString(),end=w.to.toISOString(),last=new Date(w.to.getTime()-1).toISOString();
    const first=await order(buyer.id,"COMPLETED",start,[{...plain,line:"NOTEBOOK"},{...variant,line:"STATIONERY"}]);
    await order(other.id,"COMPLETED",last,[missing]);
    await order(buyer.id,"CANCELLED",start,[{...plain,price:999n}]);
    await order(buyer.id,"NEW",start,[plain]);
    await order(buyer.id,"COMPLETED",null,[plain]);
    await order(buyer.id,"COMPLETED",new Date(w.from.getTime()-1).toISOString(),[plain]);
    await order(buyer.id,"COMPLETED",end,[variant]);
    await order(stale.id,"COMPLETED",new Date(Date.now()-45*86400000).toISOString(),[plain]);
    await order(never.id,"CANCELLED",null,[plain]);
    const body={period:"DAY",date:"2037-05-10",dimension:"TIME",offset:0};
    assert.equal((await call("reports/sales",undefined,body)).status,401);
    assert.equal((await call("reports/sales","buyer",body)).status,403);
    assert.equal((await call("customers/search","buyer",{query:"",filter:"ALL",offset:0})).status,403);
    assert.equal((await call("customers/"+other.id,"buyer")).status,403);
    assert.equal((await call("customers/"+other.id+"/skus","buyer",{offset:0})).status,403);
    assert.equal((await call("reports/sales","admin",{...body,date:"2037-02-30"})).status,400);
    assert.equal((await call("reports/sales","admin",{...body,dimension:"bad"})).status,400);
    assert.equal((await call("reports/sales","admin",{...body,offset:-1})).status,400);
    for(const dimension of ["TIME","CUSTOMER","PRODUCT","SKU","GROUP","LINE"]){
      const r=await call("reports/sales","admin",{...body,dimension});
      assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.timezone,"Asia/Ho_Chi_Minh");
      assert.equal(r.data.totalVnd,"1000");assert.equal(r.data.completedOrders,2);
      assert.equal(r.data.lineTotalVnd,"1000");assert.equal(r.data.groupedTotalVnd,"1000");
      assert.equal(r.data.reconciled,true);assert.equal(r.data.from,start);assert.equal(r.data.to,end);
      assert.equal(r.data.rows.reduce((sum:bigint,x:{totalVnd:string})=>sum+BigInt(x.totalVnd),0n),1000n);
      if(dimension==="LINE")assert.deepEqual(Object.fromEntries(r.data.rows.map((x:{id:string;totalVnd:string})=>[x.id,x.totalVnd])),{NOTEBOOK:"200",STATIONERY:"300",UNKNOWN:"500"});
      if(dimension==="GROUP")assert.ok(r.data.rows.some((x:{id:string;totalVnd:string})=>x.id==="unknown"&&x.totalVnd==="500"));
      if(dimension==="SKU")assert.ok(r.data.rows.some((x:{id:string;totalVnd:string})=>x.id===prefix+"V1"&&x.totalVnd==="300"));
    }
    for(const period of ["WEEK","MONTH","QUARTER","YEAR"]){
      const r=await call("reports/sales","admin",{...body,period});
      assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.reconciled,true);
      assert.ok(BigInt(r.data.totalVnd)>=1000n);
      if(period==="MONTH"||period==="QUARTER"||period==="YEAR")assert.equal(r.data.totalVnd,"1500");
    }
    for(const dimension of ["TIME","CUSTOMER","PRODUCT","SKU","GROUP"]){
      const filtered=await call("reports/sales","admin",{...body,period:"RANGE",toDate:"2037-05-11",productId:vp.id,dimension,sort:"ASC"});
      assert.equal(filtered.status,200,JSON.stringify(filtered.data));
      assert.equal(filtered.data.totalVnd,"600");assert.equal(filtered.data.quantity,6);assert.equal(filtered.data.completedOrders,2);
      assert.equal(filtered.data.reconciled,true);assert.equal(filtered.data.to,"2037-05-11T17:00:00.000Z");
    }
    const exact=await call("reports/sales","admin",{...body,dimension:"SKU",sku:prefix+"LEGACY"});
    assert.equal(exact.data.totalVnd,"500");assert.equal(exact.data.completedOrders,1);
    const asc=await call("reports/sales","admin",{...body,dimension:"SKU",sort:"ASC"});
    assert.deepEqual(asc.data.rows.map((x:{totalVnd:string})=>x.totalVnd),["200","300","500"]);
    assert.equal((await call("reports/sales","admin",{...body,period:"RANGE",toDate:"2037-05-09"})).status,400);
    const search=await call("customers/search","admin",{query:"buyer@lot07.example.invalid",filter:"ALL",offset:0});
    assert.equal(search.status,200);assert.equal(search.data.customers.length,1);
    assert.equal(search.data.customers[0].id,buyer.id);assert.equal(search.data.customers[0].lifetimeVnd,"1000");
    assert.equal(search.data.customers[0].lastPurchaseAt,end);
    assert.equal(search.data.customers[0].completedOrders,3);
    const staleList=await call("customers/search","admin",{query:prefix,filter:"STALE",offset:0});
    assert.ok(staleList.data.customers.some((x:{id:string})=>x.id===stale.id));
    assert.ok(!staleList.data.customers.some((x:{id:string})=>x.id===never.id));
    const neverList=await call("customers/search","admin",{query:prefix,filter:"NEVER",offset:0});
    assert.deepEqual(neverList.data.customers.map((x:{id:string})=>x.id),[never.id]);
    const profile=await call("customers/"+buyer.id,"admin");
    assert.equal(profile.status,200);assert.equal(profile.data.customer.addresses.length,1);
    assert.equal(profile.data.customer.invoice.legalName,"Synthetic");assert.equal(profile.data.customer.email,"buyer@lot07.example.invalid");
    assert.equal(profile.data.customer.authSubject,undefined);
    const orders=await call("customers/"+buyer.id+"/orders","admin",{offset:0});
    assert.equal(orders.status,200);assert.ok(orders.data.orders.some((x:{id:string})=>x.id===first.id));
    assert.ok(orders.data.orders.some((x:{status:string})=>x.status==="CANCELLED"));
    const skus=await call("customers/"+buyer.id+"/skus","admin",{offset:0});
    assert.equal(skus.status,200);assert.equal(skus.data.skus.length,2);
    assert.equal(skus.data.skus.find((x:{sku:string})=>x.sku===p.sku).totalVnd,"400");
    assert.equal(skus.data.skus.find((x:{sku:string})=>x.sku===p.sku).name,"Old plain");
    assert.equal(skus.data.skus.find((x:{sku:string})=>x.sku===prefix+"V1").quantity,6);
    const compact=await call("reports/sales","admin",{...body,period:"MONTH"});
    assert.equal(compact.data.totalVnd,"1500");
    assert.deepEqual(compact.data.rows.map((x:{label:string})=>x.label),["2037-05-09","2037-05-10","2037-05-11"]);
    assert.equal(compact.data.nextOffset,null);
    const emptyPage=await call("reports/sales","admin",{...body,period:"MONTH",offset:20});
    assert.equal(emptyPage.data.totalVnd,"1500");assert.equal(emptyPage.data.groupedTotalVnd,"1500");
    assert.equal(emptyPage.data.rows.length,0);assert.equal(emptyPage.data.nextOffset,null);
    await db.order.update({where:{id:first.id},data:{totalVnd:501n}});
    const inconsistent=await call("reports/sales","admin",{...body,dimension:"GROUP"});
    assert.equal(inconsistent.data.reconciled,false);assert.equal(inconsistent.data.totalVnd,"1001");assert.equal(inconsistent.data.groupedTotalVnd,"1000");

    // Sparse dates, actual zero-price order and populated-bucket pagination.
    for(let i=1;i<=21;i++){
      const date=new Date(Date.UTC(2038,0,i*2,12)).toISOString();
      await order(other.id,"COMPLETED",date,[{...plain,price:i===21?0n:100n}]);
    }
    const range={...body,period:"RANGE",date:"2038-01-01",toDate:"2038-02-28"};
    const p1=await call("reports/sales","admin",range);
    const p2=await call("reports/sales","admin",{...range,offset:20});
    assert.equal(p1.status,200);assert.equal(p2.status,200);
    assert.equal(p1.data.rows.length,20);assert.equal(p1.data.nextOffset,20);
    assert.equal(p2.data.rows.length,1);assert.equal(p2.data.nextOffset,null);
    assert.equal(p2.data.rows[0].totalVnd,"0");assert.equal(p2.data.rows[0].orders,1);
    assert.equal(p1.data.totalVnd,"4000");assert.equal(p2.data.totalVnd,"4000");
    assert.equal(p2.data.reconciled,true);
    const filteredZero=await call("reports/sales","admin",{...range,productId:p.id,offset:20});
    assert.equal(filteredZero.data.rows[0].orders,1);
    assert.equal(filteredZero.data.rows[0].totalVnd,"0");
    const months=await call("reports/sales","admin",{...body,period:"YEAR",date:"2038-01-01"});
    assert.deepEqual(months.data.rows.map((x:{label:string})=>x.label),["2038-01","2038-02"]);
    const empty=await call("reports/sales","admin",{...body,date:"2038-03-01"});
    assert.equal(empty.data.totalVnd,"0");assert.deepEqual(empty.data.rows,[]);assert.equal(empty.data.reconciled,true);
  }finally{
    server.close();await once(server,"close");await db.$disconnect();
  }
});
