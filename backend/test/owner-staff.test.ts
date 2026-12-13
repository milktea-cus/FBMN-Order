import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {createAuthRoutes} from "../src/auth-routes";
import {NeonAuth} from "../src/neon-auth";
import {provisionOwner,setOwnerLocked,setNppPaused} from "../src/admin-access";
import {deliverPushBatch,enqueuePush} from "../src/push-worker";

test("LOT 02 verified owner, staff isolation, transfer, immutable sales, notification and pause",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),prefix="lot02-"+randomUUID(),tokens=new Map<string,{person:string;createdAt:Date;verified:boolean}>();
  const issue=(person:string,verified=true)=>{const token=randomUUID()+".signed";tokens.set(token,{person,createdAt:new Date(),verified});return token;};
  const email=(person:string)=>person+"-"+prefix+"@example.invalid";
  const provider=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const path=new URL(String(_url)).pathname;
    if(path.endsWith("/sign-in/email")){
      const body=JSON.parse(String(init?.body));
      const person=[...tokens.values()].find(s=>email(s.person)===body.email);
      if(!person)return Response.json({code:"INVALID_PASSWORD"},{status:401});
      return Response.json({}, {headers:{"Set-Cookie":"__Secure-neon-auth.session_token="+issue(person.person,person.verified)+"; Secure; HttpOnly"}});
    }
    if(path.endsWith("/sign-out"))return Response.json({ok:true});
    const token=new Headers(init?.headers).get("cookie")?.split("=")[1]??"";
    const session=tokens.get(token);
    if(!session)return Response.json(null);
    return Response.json({user:{id:prefix+session.person,email:email(session.person),name:session.person,emailVerified:session.verified},
      session:{userId:prefix+session.person,createdAt:session.createdAt.toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const server=createApi(async()=>{},createAuthRoutes(db,provider));
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const root="http://127.0.0.1:"+addr.port+"/api/v1/";
  async function call(path:string,token:string,body?:object,method?:string){
    const reply=await fetch(root+path,{method:method??(body?"POST":"GET"),headers:{"X-Tando-Client":"android",Authorization:"Bearer "+token,
      ...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:reply.status,data:await reply.json()};
  }
  try{
    // Shared regression DB: revoke the previous file's fixture grant, not its history.
    await db.adminGrant.deleteMany({where:{role:"OWNER"}});
    await assert.rejects(provisionOwner(db,provider,issue("bad",false),null,"control-test"));
    const bootstrap=issue("owner");
    const owner=await provisionOwner(db,provider,bootstrap,null,"control-test");
    await assert.rejects(provisionOwner(db,provider,issue("another"),null,"control-test"));
    await assert.rejects(db.adminGrant.create({data:{userId:(await db.user.create({data:{authSubject:prefix+"legacy",email:email("legacy"),role:"ADMIN"}})).id,
      role:"OWNER",ownerSlot:"OWNER",sessionValidAfter:new Date(0)}}));
    assert.equal((await call("admin/session",bootstrap)).status,403,"bootstrap session is not a privileged session");
    await new Promise(resolve=>setTimeout(resolve,5));
    let ownerToken=issue("owner");
    assert.equal((await call("admin/session",ownerToken)).data.user.adminRole,"OWNER");
    assert.equal((await call("admin/image-upload-session",ownerToken)).data.user.adminRole,"OWNER");
    assert.equal((await call("admin/image-upload-session","invalid.signed")).status,401);
    assert.equal((await call("admin/session",issue("legacy"))).status,403);
    const aToken=issue("staff-a"),bToken=issue("staff-b");
    assert.equal((await call("admin/staff/invite",ownerToken,{email:email("staff-a")})).status,200);
    assert.equal((await call("admin/staff/invite",ownerToken,{email:email("staff-b")})).status,200);
    assert.equal((await call("admin/session",issue("staff-a",false))).status,403);
    const registration={email:email("stranger"),password:"Example-1234",name:"Fixture"};
    assert.equal((await call("auth/staff-signup",aToken,registration)).status,403);
    assert.equal((await call("auth/staff-signup",aToken,{...registration,role:"OWNER"})).status,400);
    const a=(await call("admin/session",aToken)).data.user;
    const b=(await call("admin/session",bToken)).data.user;
    assert.equal(a.adminRole,"STAFF");assert.equal(b.adminRole,"STAFF");
    assert.equal((await call("admin/image-upload-session",aToken)).data.user.adminRole,"STAFF");
    assert.equal((await call("admin/staff",aToken)).status,403);
    const c=await db.customer.create({data:{name:prefix+" customer"}});
    const unassigned=await db.customer.create({data:{name:prefix+" unassigned"}});
    const group=await db.productGroup.create({data:{name:prefix}});
    const product=await db.product.create({data:{groupId:group.id,sku:prefix,name:"Fixture",unit:"Cai",priceVnd:5000n}});
    const assign=(staffId:string|null)=>({customerIds:[c.id],staffId});
    assert.equal((await call("admin/staff/assign",aToken,assign(a.id))).status,403);
    assert.equal((await call("admin/staff/assign",ownerToken,assign(a.id))).status,200);
    const search={query:prefix,filter:"ALL",offset:0};
    const page=await call("admin/customers/search",aToken,search);
    assert.deepEqual(page.data.customers.map((x:{id:string})=>x.id),[c.id]);
    assert.equal((await call("admin/customers/"+unassigned.id,aToken)).status,404);
    assert.equal((await call("admin/customers/"+c.id,bToken)).status,404);
    assert.equal((await call("admin/customers/"+c.id+"/price-access",aToken,{approved:true,revision:0})).status,403);
    assert.equal((await call("admin/catalog/groups",aToken)).status,200);
    assert.equal((await call("admin/catalog/groups",aToken,{name:"blocked",active:true,sortOrder:0})).status,403);
    const body={operationId:randomUUID(),customerId:c.id,addressId:null,recipient:"Fixture",phone:"",address:"",invoice:false,notes:"",
      items:[{itemId:null,productId:product.id,variantId:null,quantity:2,unitPriceVnd:5000}]};
    assert.equal((await call("admin/orders/create",bToken,body)).status,404);
    assert.equal((await call("admin/orders/create",aToken,{...body,items:[{...body.items[0],unitPriceVnd:1}]})).status,403);
    const staleQuote={sku:product.sku,unit:product.unit,unitPriceVnd:4999,unitsPerCarton:null};
    const stale=await call("admin/orders/create",aToken,{...body,items:[{...body.items[0],expectedQuote:staleQuote}]});
    assert.equal(stale.status,400);
    assert.equal(stale.data.error,"order_price_changed");
    const confirmed={...body,items:[{...body.items[0],expectedQuote:{...staleQuote,unitPriceVnd:5000}}]};
    const created=await call("admin/orders/create",aToken,confirmed);
    assert.equal(created.status,200);
    const order=created.data.order,id=order.id;
    assert.equal((await db.order.findUniqueOrThrow({where:{id}})).salesStaffId,a.id);
    assert.equal((await call("admin/orders/"+id+"/export",bToken)).status,404);
    assert.equal((await call("admin/orders/"+id+"/audit",bToken,{offset:0})).status,404);
    const notice=await db.notification.findFirstOrThrow({where:{userId:a.id,orderId:id}});
    const device=await db.deviceToken.create({data:{id:randomUUID(),userId:a.id,channel:"ADMIN",token:prefix+"-token",updatedAt:new Date(Date.now()-10000)}});
    await enqueuePush(db);
    assert.equal((await call("me/notifications",aToken)).data.notifications.some((x:{id:string})=>x.id===notice.id),true);
    assert.equal((await call("admin/staff/assign",ownerToken,assign(b.id))).status,200);
    assert.equal((await call("admin/orders/"+id,aToken)).status,404);
    assert.equal((await call("admin/orders/create",aToken,body)).status,404,"idempotent replay must not bypass scope");
    assert.equal((await call("admin/customers/"+c.id+"/orders",aToken,{offset:0})).status,404);
    assert.equal((await call("me/notifications",aToken)).data.notifications.some((x:{id:string})=>x.id===notice.id),false);
    const sent:string[]=[];
    await deliverPushBatch(db,async message=>{sent.push(message.notificationId);return "accepted";});
    assert.ok(!sent.includes(notice.id));
    let revision=order.revision;
    for(const status of ["CONFIRMED","DELIVERING","COMPLETED"]){
      const changed=await call("admin/orders/"+id+"/status",bToken,{operationId:randomUUID(),revision,status,reason:"fixture"});
      assert.equal(changed.status,200);revision=changed.data.order.revision;
    }
    assert.equal((await db.order.findUniqueOrThrow({where:{id}})).salesStaffId,a.id);
    await assert.rejects(db.order.update({where:{id},data:{salesStaffId:b.id}}));
    const report={period:"DAY",date:new Date(Date.now()+7*3600000).toISOString().slice(0,10),dimension:"TIME",offset:0};
    assert.equal((await call("admin/reports/sales",aToken,report)).data.totalVnd,"10000");
    assert.equal((await call("admin/reports/sales",bToken,report)).data.totalVnd,"0");
    assert.equal((await call("admin/reports/sales",aToken,{...report,dimension:"CUSTOMER"})).status,403);
    assert.equal((await call("admin/reports/sales",aToken,{...report,staffId:b.id})).status,403);
    assert.equal((await call("admin/reports/sales",ownerToken,{...report,staffId:a.id})).data.totalVnd,"10000");
    const lockRev=async(id:string)=>(await db.adminGrant.findUniqueOrThrow({where:{userId:id}})).lockRevision;
    assert.equal((await call("admin/staff/"+a.id+"/lock",ownerToken,{locked:true,revision:await lockRev(a.id)})).status,200);
    const oldLockRevision=await lockRev(a.id);
    assert.equal((await call("admin/session",aToken)).status,403);
    assert.equal((await db.deviceToken.findUniqueOrThrow({where:{id:device.id}})).active,false);
    assert.equal((await call("admin/staff/"+a.id+"/lock",ownerToken,{locked:false,revision:oldLockRevision})).status,200);
    assert.equal((await call("admin/staff/"+a.id+"/lock",ownerToken,{locked:true,revision:await lockRev(a.id)})).status,200);
    assert.equal((await call("admin/staff/"+a.id+"/lock",ownerToken,{locked:false,revision:oldLockRevision})).status,409);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:a.id}})).active,false);
    assert.equal((await call("admin/staff/"+a.id+"/lock",ownerToken,{locked:false,revision:await lockRev(a.id)})).status,200);
    assert.equal((await call("admin/session",aToken)).status,403);
    await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal((await call("admin/session",issue("staff-a"))).status,200);
    await setOwnerLocked(db,owner.userId,true,"control-test");
    assert.equal((await call("admin/session",ownerToken)).status,403);
    assert.equal((await call("admin/session",bToken)).status,200);
    await setOwnerLocked(db,owner.userId,false,"control-test");
    assert.equal((await call("admin/session",ownerToken)).status,403);
    await new Promise(resolve=>setTimeout(resolve,5));ownerToken=issue("owner");
    const interrupted=issue("interrupted"),released=issue("released"),expired=issue("expired"),returnInvite=issue("return-owner");
    const signIn=(person:string)=>({email:email(person),password:"test-password"});
    for(const person of ["interrupted","released","expired","return-owner"]){
      assert.equal((await call("admin/staff/invite",ownerToken,{email:email(person)})).status,200);
    }
    await db.staffInvitation.update({where:{email:email("expired")},data:{expiresAt:new Date(0)}});
    assert.equal((await call("auth/admin-login",expired,signIn("expired"))).status,403);
    assert.equal((await call("admin/session",expired)).status,403);
    assert.equal(await db.user.findUnique({where:{email:email("expired")}}),null);
    assert.equal((await call("me",expired)).data.user.role,"CUSTOMER");
    const state=await db.nppAccessState.findUniqueOrThrow({where:{id:"local"}});
    const paused=await setNppPaused(db,true,"control-test",state.revision);
    assert.equal((await call("admin/orders",bToken)).status,503);
    assert.equal((await call("admin/session",ownerToken)).status,200);
    assert.deepEqual(await call("admin/image-upload-session",ownerToken),{status:503,data:{error:"npp_paused"}});
    assert.equal((await call("admin/image-upload-session",bToken)).status,503);
    assert.equal((await call("admin/session",bToken)).status,503);
    assert.equal((await call("auth/admin-login",ownerToken,signIn("owner"))).status,200);
    assert.equal((await call("auth/admin-login",bToken,signIn("staff-b"))).status,503);
    assert.equal((await call("admin/orders",ownerToken)).status,503);
    assert.equal((await call("admin/staff",bToken)).status,503);
    const recovery=(await call("admin/staff",ownerToken)).data;
    assert.equal(recovery.paused,true);
    assert.deepEqual(recovery.invitations,[]);assert.deepEqual(recovery.salesStaff,[]);
    const target=recovery.staff.find((s:{id:string})=>s.id===b.id);
    assert.ok(target);assert.equal(target.customerCount,undefined);
    assert.equal((await call("admin/staff/"+b.id+"/lock",ownerToken,{locked:true,revision:target.lockRevision})).status,200);
    assert.equal((await call("admin/staff/"+b.id+"/lock",ownerToken,{locked:false,revision:await lockRev(b.id)})).status,503);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:b.id}})).active,false);
    const independent=createDb(config);
    try{assert.equal((await independent.nppAccessState.findUniqueOrThrow({where:{id:"local"}})).paused,true);}
    finally{await independent.$disconnect();}
    await setNppPaused(db,false,"control-test",paused.revision);
    assert.equal((await call("admin/session",ownerToken)).status,200);
    const newOwner=await provisionOwner(db,provider,issue("staff-a"),owner.userId,"control-test");
    assert.notEqual(newOwner.userId,owner.userId);
    assert.equal((await call("admin/session",ownerToken)).status,403);
    assert.equal(await db.adminGrant.count({where:{role:"OWNER"}}),1);
    assert.equal((await call("admin/session",interrupted)).status,403);
    assert.equal(await db.user.findUnique({where:{email:email("interrupted")}}),null);
    await new Promise(resolve=>setTimeout(resolve,5));
    const newToken=issue("staff-a");
    const listing=(await call("admin/staff",newToken)).data;
    assert.ok(listing.salesStaff.some((s:{id:string;former?:boolean})=>s.id===a.id&&s.former));
    assert.ok(!listing.staff.some((s:{id:string})=>s.id===a.id));
    assert.equal((await call("admin/staff/invite",newToken,{email:email("interrupted")})).status,200);
    const enrollmentRevision=(await db.staffInvitation.findUniqueOrThrow({where:{email:email("interrupted")}})).revision;
    assert.equal((await call("admin/session",interrupted)).data.user.adminRole,"STAFF");
    const lostRelease=await call("admin/staff/invite/release",newToken,{email:email("interrupted"),revision:enrollmentRevision});
    assert.equal(lostRelease.status,409);assert.equal(lostRelease.data.error,"staff_already_enrolled");
    const oldRevision=listing.invitations.find((i:{email:string})=>i.email===email("released")).revision;
    assert.equal((await call("admin/staff/invite",newToken,{email:email("released")})).status,200);
    assert.equal((await call("admin/staff/invite/release",newToken,{email:email("released"),revision:oldRevision})).status,409);
    const renewed=(await call("admin/staff",newToken)).data.invitations.find((i:{email:string})=>i.email===email("released"));
    assert.notEqual(renewed.revision,oldRevision);
    assert.equal((await call("admin/staff/invite/release",newToken,{email:email("released"),revision:renewed.revision})).status,200);
    assert.equal((await call("auth/admin-login",released,signIn("released"))).status,403);
    assert.equal(await db.user.findUnique({where:{email:email("released")}}),null);
    assert.equal((await call("me",released)).data.user.role,"CUSTOMER");
    const restored=await provisionOwner(db,provider,issue("owner"),newOwner.userId,"control-test");
    assert.equal(restored.userId,owner.userId);
    assert.equal((await call("admin/session",returnInvite)).status,403);
    assert.equal(await db.user.findUnique({where:{email:email("return-owner")}}),null);
    assert.equal((await db.staffInvitation.findUniqueOrThrow({where:{email:email("return-owner")}})).revoked,true);
    assert.ok(await db.accessAudit.count({where:{targetId:c.id,kind:"ASSIGN_CUSTOMER"}})>=2);
  }finally{
    await db.nppAccessState.update({where:{id:"local"},data:{paused:false}});
    server.close();await once(server,"close");await db.$disconnect();
  }
});
