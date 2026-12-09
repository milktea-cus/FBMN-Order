import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomUUID,generateKeyPairSync,verify} from "node:crypto";
import {test} from "node:test";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
import {createFcmSender,deliverPushBatch,type PushMessage} from "../src/push-worker";

test("LOT 06: admin intake, revision/idempotency, history, per-account inbox and durable push",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),prefix="LOT06TEST";
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const name=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!name||!["admin","buyer","other"].includes(name))return Response.json(null);
    return Response.json({user:{id:prefix+name,email:name+"@lot06.example.invalid",name,emailVerified:true},
      session:{userId:prefix+name,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  let wakes=0;
  const server=createApi(async()=>{},createAuthRoutes(db,provider,()=>{wakes++;}));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const root="http://127.0.0.1:"+addr.port+"/api/v1/";
  async function call(path:string,who:string|undefined,method="GET",body?:object){
    const response=await fetch(root+path,{method,headers:{
      "X-Tando-Client":"android",...(who?{Authorization:"Bearer "+who+".signed"}:{}),
      ...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,data:await response.json()};
  }
  try{
    const admin=await createFixtureOwner(db,{data:{authSubject:prefix+"admin",email:"admin@lot06.example.invalid",role:"ADMIN"}});
    assert.equal((await call("admin/orders",undefined)).status,401);
    assert.equal((await call("admin/orders","buyer")).status,403);
    assert.equal(await db.user.findUnique({where:{authSubject:prefix+"buyer"}}),null);
    assert.equal((await call("me","buyer")).status,200);
    assert.equal((await call("me/notifications","other")).status,200);
    const buyer=await db.user.findUniqueOrThrow({where:{authSubject:prefix+"buyer"}});
    const other=await db.user.findUniqueOrThrow({where:{authSubject:prefix+"other"}});
    const approvedBuyer=await db.customer.findUniqueOrThrow({where:{userId:buyer.id}});
    await db.customerPriceAccess.create({data:{customerId:approvedBuyer.id,approved:true}});
    const adminDevice=randomUUID(),buyerDevice=randomUUID();
    const adminToken="synthetic_admin_token_12345",buyerToken="synthetic_buyer_token_12345";
    assert.equal((await call("me/devices/register","admin","POST",{installationId:adminDevice,token:adminToken})).status,200);
    const denied=await call("me/devices/register","buyer","POST",{installationId:buyerDevice,token:buyerToken});
    assert.equal(denied.status,403);assert.equal(denied.data.error,"customer_push_relay_required");
    assert.equal(await db.deviceToken.findUnique({where:{id:buyerDevice}}),null);
    // Old registrations can still be revoked but never delivered through Admin FCM.
    await db.deviceToken.create({data:{id:buyerDevice,userId:buyer.id,token:buyerToken,channel:"CUSTOMER",active:true}});
    // Tokens and owners are not exposed to inbox clients, and a client cannot set role.
    assert.equal((await call("me/devices/register","buyer","POST",{installationId:randomUUID(),token:buyerToken,channel:"ADMIN"})).status,400);
    const group=await db.productGroup.create({data:{name:prefix}});
    const p=await db.product.create({data:{groupId:group.id,sku:prefix+"P",name:"Plain",unit:"Chai",priceVnd:100n}});
    const vp=await db.product.create({data:{groupId:group.id,sku:prefix+"V",name:"Variant",unit:"Túi",priceVnd:200n,
      variants:{create:{sku:prefix+"V1",value1:"A",priceVnd:250n}}},include:{variants:true}});
    const variant=vp.variants[0]!;
    const address=await call("me/addresses","buyer","POST",{label:"Shop",recipient:"Synthetic LOT06",phone:"000",address:"Synthetic"});
    assert.equal(address.status,201);
    const cart=await call("me/cart","buyer","PUT",{version:null,items:[{productId:p.id,variantId:null,quantity:2}]});
    assert.equal(cart.status,200);
    const checkout={version:cart.data.cart.version,addressId:address.data.address.id,invoice:false};
    const created=await call("me/cart/checkout","buyer","POST",checkout);assert.equal(created.status,200);
    const order=created.data.order,id=order.id;
    assert.equal((await call("me/cart/checkout","buyer","POST",checkout)).data.order.id,id);
    assert.equal(await db.notification.count({where:{userId:admin.id,orderId:id,kind:"ORDER_NEW"}}),1);
    const inbox=await call("me/notifications","admin");
    assert.ok(inbox.data.notifications.some((n:{orderId:string})=>n.orderId===id));
    assert.equal(inbox.data.notifications.some((n:Record<string,unknown>)=>"token" in n||"userId" in n),false);
    const notice=await db.notification.findFirstOrThrow({where:{userId:admin.id,orderId:id}});
    await call("me/notifications/read","other","POST",{id:notice.id});
    assert.equal((await db.notification.findUniqueOrThrow({where:{id:notice.id}})).readAt,null);
    const found=await call("admin/orders/search","admin","POST",{query:"Synthetic LOT06",status:"NEW",offset:0});
    assert.equal(found.status,200);assert.ok(found.data.orders.some((x:{id:string})=>x.id===id));assert.ok(found.data.newCount>=1);
    const detail=await call("admin/orders/"+id,"admin");assert.equal(detail.status,200);
    assert.equal((await call("admin/orders/"+id,"buyer")).status,403);
    assert.equal((await call("me/orders/"+id,"other")).status,404);
    assert.equal((await call("admin/orders/"+id+"/status","admin","POST",{operationId:randomUUID(),revision:order.revision,status:"COMPLETED",reason:"invalid"})).data.error,"invalid_order_status");
    // Existing line keeps checkout snapshot name/price unless explicitly edited;
    // added variant identity is resolved by the server, not a client name/SKU.
    await db.product.update({where:{id:p.id},data:{name:"Renamed catalog",priceVnd:900n}});
    const op={operationId:randomUUID(),revision:order.revision,reason:"Synthetic correction",
      items:[{itemId:order.items[0].id,productId:p.id,variantId:null,quantity:3,unitPriceVnd:120},
        {itemId:null,productId:vp.id,variantId:variant.id,quantity:2,unitPriceVnd:300}]};
    const changed=await call("admin/orders/"+id+"/edit","admin","POST",op);
    assert.equal(changed.status,200);assert.equal(changed.data.order.totalVnd,960);
    assert.equal(changed.data.order.items.find((i:{sku:string})=>i.sku===prefix+"P").name,"Plain");
    assert.equal(changed.data.order.items.find((i:{sku:string})=>i.sku===prefix+"V1").variantId,variant.id);
    assert.equal((await call("admin/orders/"+id+"/edit","admin","POST",op)).status,200);
    assert.equal(await db.orderRevision.count({where:{orderId:id}}),1);
    assert.equal(await db.notification.count({where:{userId:buyer.id,orderId:id,kind:"ORDER_EDIT"}}),1);
    assert.equal((await call("admin/orders/"+id+"/edit","admin","POST",{...op,reason:"different"})).data.error,"order_conflict");
    assert.equal((await call("admin/orders/"+id+"/edit","admin","POST",{...op,operationId:randomUUID()})).data.error,"order_changed");
    const audit=await call("admin/orders/"+id+"/audit","admin","POST",{offset:0});
    assert.equal(audit.status,200);assert.equal(audit.data.audit[0].before.totalVnd,200);
    assert.equal(audit.data.audit[0].after.totalVnd,960);assert.equal(audit.data.audit[0].actor,admin.email);
    assert.equal((await call("admin/orders/"+id+"/audit","buyer","POST",{offset:0})).status,403);
    let revision=changed.data.order.revision;
    for(const status of ["CONFIRMED","DELIVERING","COMPLETED"]){
      const request={operationId:randomUUID(),revision,status,reason:"Synthetic status"};
      const moved=await call("admin/orders/"+id+"/status","admin","POST",request);
      assert.equal(moved.status,200);assert.equal(moved.data.order.status,status);
      assert.equal((await call("admin/orders/"+id+"/status","admin","POST",request)).status,200);
      revision=moved.data.order.revision;
    }
    assert.equal((await call("admin/orders/"+id+"/edit","admin","POST",{...op,operationId:randomUUID(),revision})).data.error,"order_locked");
    assert.ok((await db.order.findUniqueOrThrow({where:{id}})).completedAt);
    const customer=await call("me/orders/"+id,"buyer");
    assert.equal(customer.data.order.status,"COMPLETED");assert.equal(customer.data.order.totalVnd,960);
    assert.ok(customer.data.order.progress.some((x:{status:string;previous:string})=>x.status==="NEW"&&x.previous==="NEW"));
    assert.equal(customer.data.order.progress.some((x:{note:string})=>x.note==="Synthetic correction"),false);
    assert.equal(await db.notification.count({where:{userId:other.id,orderId:id}}),0);
    // Device delivery is persisted after the business commit. A network error
    // leaves the entry pending; retry accepts the same notification ID once.
    const registered=await db.deviceToken.findUniqueOrThrow({where:{id:adminDevice}});
    assert.ok(notice.createdAt.getTime()>=registered.updatedAt.getTime(),"notification and registration must use the same timestamp precision");
    const attempts:PushMessage[]=[];
    await deliverPushBatch(db,async message=>{attempts.push(message);return message.token===adminToken?"retry":"accepted";},new Date(),false,"native");
    assert.ok(wakes>0,"successful order mutations wake the durable worker");
    const adminDelivery=await db.pushDelivery.findUniqueOrThrow({where:{notificationId_deviceId:{notificationId:notice.id,deviceId:adminDevice}}});
    assert.equal(adminDelivery.state,"PENDING");assert.equal(adminDelivery.attempts,1);
    assert.ok(attempts.some(x=>x.notificationId===notice.id&&x.recipientId===admin.id&&x.channel==="ADMIN"));
    const buyerNotices=await db.notification.findMany({where:{userId:buyer.id,orderId:id}});
    assert.equal(buyerNotices.length,4);
    assert.equal(await db.pushDelivery.count({where:{deviceId:buyerDevice}}),0);
    assert.ok(attempts.every(m=>m.channel==="ADMIN"));
    await db.pushDelivery.update({where:{notificationId_deviceId:{notificationId:notice.id,deviceId:adminDevice}},data:{nextAttemptAt:new Date(Date.now()-1000)}});
    await deliverPushBatch(db,async message=>{attempts.push(message);return "accepted";},new Date(),false,"native");
    const accepted=await db.pushDelivery.findUniqueOrThrow({where:{notificationId_deviceId:{notificationId:notice.id,deviceId:adminDevice}}});
    assert.equal(accepted.state,"SENT");assert.equal(accepted.attempts,2);
    const count=attempts.length;await deliverPushBatch(db,async message=>{attempts.push(message);return "accepted";},new Date(),false,"native");
    assert.equal(attempts.length,count);
    await call("me/notifications/read-all","buyer","POST",{});
    assert.equal((await call("me/notifications","buyer")).data.unread,0);
    await call("me/devices/revoke","other","POST",{installationId:buyerDevice});
    assert.equal((await db.deviceToken.findUniqueOrThrow({where:{id:buyerDevice}})).active,true);
    await call("me/devices/revoke","buyer","POST",{installationId:buyerDevice});
    assert.equal((await db.deviceToken.findUniqueOrThrow({where:{id:buyerDevice}})).active,false);
    // More than one page of synthetic edits: the original placement remains reachable.
    await db.orderStatusHistory.createMany({data:Array.from({length:35},(_,i)=>({
      orderId:id,actorId:admin.id,fromStatus:"NEW" as const,toStatus:"NEW" as const,
      createdAt:new Date(Date.now()+1000+i),note:"internal only"}))});
    const full=(await call("me/orders/"+id,"buyer")).data.order;
    assert.equal(full.progress.length,30);assert.ok(full.progressNextCursor);
    assert.equal((await call("me/orders/"+id+"/progress","other","POST",{cursor:full.progressNextCursor})).status,404);
    assert.equal((await call("me/orders/"+id+"/progress","buyer","POST",{cursor:"missing"})).status,400);
    const older=await call("me/orders/"+id+"/progress","buyer","POST",{cursor:full.progressNextCursor});
    assert.equal(older.status,200);assert.equal(older.data.progressNextCursor,null);
    const all=[...full.progress,...older.data.progress];
    assert.equal(all.length,await db.orderStatusHistory.count({where:{orderId:id}}));
    assert.equal(new Set(all.map((h:{id:string})=>h.id)).size,all.length);
    assert.ok(all.some(h=>h.previous===null&&h.status==="NEW"));
    assert.ok(all.every(h=>h.note!=="internal only"));
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
    await db.$disconnect();
  }
});

test("FCM sender uses fixed OAuth/project, minimal payload and classified retry",async()=>{
  const keys=generateKeyPairSync("rsa",{modulusLength:2048});
  const raw=JSON.stringify({type:"service_account",project_id:"fbmn-fixture-a",
    client_email:"synthetic@fbmn-fixture-a.iam.gserviceaccount.com",
    private_key:keys.privateKey.export({format:"pem",type:"pkcs8"}).toString()});
  let tokens=0,sends=0;
  let outcome=200;
  const sender=createFcmSender(raw,async(url,opts)=>{
    assert.equal(opts?.redirect,"error");
    if(String(url)==="https://oauth2.googleapis.com/token"){
      tokens++;
      const assertion=(opts?.body as URLSearchParams).get("assertion")!;
      const [head,claims,sig]=assertion.split(".") as [string,string,string];
      assert.ok(verify("RSA-SHA256",Buffer.from(head+"."+claims),keys.publicKey,Buffer.from(sig,"base64url")));
      const parsed=JSON.parse(Buffer.from(claims,"base64url").toString());
      assert.equal(parsed.scope,"https://www.googleapis.com/auth/firebase.messaging");
      assert.equal(parsed.aud,"https://oauth2.googleapis.com/token");
      return Response.json({access_token:"synthetic-access",expires_in:3600});
    }
    assert.equal(String(url),"https://fcm.googleapis.com/v1/projects/fbmn-fixture-a/messages:send");
    assert.equal(new Headers(opts?.headers).get("Authorization"),"Bearer synthetic-access");
    sends++;const payload=JSON.parse(String(opts?.body));
    assert.deepEqual(payload.message.data,{notificationId:"notice",recipientId:"user",channel:"ADMIN"});
    assert.equal(payload.message.notification,undefined);
    return outcome===200?Response.json({name:"synthetic"}):outcome===404?
      Response.json({error:{details:[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError",errorCode:"UNREGISTERED"}]}},{status:404}):
      new Response("",{status:outcome});
  },"fbmn-fixture-a");
  assert.ok(sender);const message={token:"synthetic-token",notificationId:"notice",recipientId:"user",channel:"ADMIN"};
  assert.equal(await sender({...message,channel:"CUSTOMER"}),"retry");assert.equal(tokens,0);assert.equal(sends,0);
  assert.equal(await sender(message),"accepted");outcome=429;assert.equal(await sender(message),"retry");
  outcome=404;assert.equal(await sender(message),"unregistered");assert.equal(tokens,1);assert.equal(sends,3);
  assert.equal(createFcmSender(undefined),null);
  assert.throws(()=>createFcmSender(raw),/Verified Firebase/);
  assert.throws(()=>createFcmSender(raw,fetch,"tando-9835a"),/Verified Firebase/);
  assert.throws(()=>createFcmSender(raw,fetch,"fbmn-fixture-b"),/Invalid Firebase/);
  assert.throws(()=>createFcmSender(raw.replaceAll("fbmn-fixture-a","wrong"),fetch,"fbmn-fixture-a"),/Invalid Firebase/);
});
