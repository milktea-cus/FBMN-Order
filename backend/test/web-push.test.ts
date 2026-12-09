import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {test} from "node:test";
import {generateKeyPairSync,verify} from "node:crypto";
import {createWebPushSender,webToken,decodeWebToken,pushEndpoint,trustedPushEdge,webPushLeaseMs,webDeviceId,revokedWebToken,registerWebPushDevice,revokeWebPushDevice,webTokenPrefix} from "../src/web-push";
import type {Prisma,PrismaClient} from "@prisma/client";
import {deliverPushBatch} from "../src/push-worker";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {randomUUID} from "node:crypto";

test("Web Push allows only browser capability endpoints and authenticates an empty payload",async()=>{
  const endpoint="https://web.push.apple.com/"+"a".repeat(40);
  const token=webToken(endpoint);
  assert.equal(decodeWebToken(token)?.href,endpoint);
  for(const invalid of ["http://web.push.apple.com/"+ "a".repeat(40),
    "https://web.push.apple.com.evil.invalid/"+"a".repeat(40),
    "https://fcm.googleapis.com/other/"+ "a".repeat(40),
    endpoint+"?x=1",endpoint+"#fragment","https://127.0.0.1/"+"a".repeat(40)])
    assert.equal(pushEndpoint(invalid),null);
  const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const origin="https://app.example.invalid";
  let status=201,calls=0,last="";
  const config=createWebPushSender(JSON.stringify(privateKey.export({format:"jwk"})),async(url,opts)=>{
    calls++;
    assert.equal(url,endpoint);assert.equal(opts?.method,"POST");assert.equal(opts?.redirect,"error");
    const headers=new Headers(opts?.headers);
    const header=headers.get("Authorization")!;
    assert.ok(header.startsWith("vapid t="));assert.equal(headers.get("TTL"),"300");
    assert.equal((opts?.body as Uint8Array).length,0);
    const [jwt,key]=header.slice(8).split(", k=");
    assert.ok(jwt&&key);assert.equal(key,config?.publicKey);
    const [head,payload,sig]=jwt!.split(".");
    assert.ok(head&&payload&&sig);
    const data=JSON.parse(Buffer.from(payload!,"base64url").toString());
    assert.equal(data.aud,"https://web.push.apple.com");
    assert.equal(data.sub,origin);
    assert.ok(verify("sha256",Buffer.from(head+"."+payload),{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(sig!,"base64url")));
    if(last)assert.equal(header,last);last=header;
    return new Response(null,{status});
  },origin);
  assert.ok(config);
  const message={token,notificationId:"private-order",recipientId:"private-account",channel:"CUSTOMER"};
  assert.equal(await config.sender(message),"accepted");
  status=410;assert.equal(await config.sender(message),"unregistered");
  assert.equal(await config.sender({...message,channel:"ADMIN"}),"unregistered");
  assert.equal(calls,2);
  assert.equal(createWebPushSender(undefined),null);
  assert.equal(createWebPushSender(JSON.stringify(privateKey.export({format:"jwk"}))),null);
  assert.equal(createWebPushSender(JSON.stringify(privateKey.export({format:"jwk"})),fetch,"https://tando-web-4kk.pages.dev"),null);
  for(const bad of ["broken JSON","{}",JSON.stringify({kty:"EC",crv:"P-256",d:"bad"})]){
    assert.equal(createWebPushSender(bad,fetch,origin),null);
  }
});

test("only the configured Pages issuer is trusted",()=>{
  const secret="a".repeat(64);
  assert.equal(trustedPushEdge(secret,secret),true);
  for(const invalid of [undefined,secret.slice(1),"b".repeat(64),[secret],secret.toUpperCase()]){
    assert.equal(trustedPushEdge(secret,invalid),false);
  }
  assert.equal(trustedPushEdge(undefined,secret),false);
});
test("disabled Web Push preserves pending attempts; orphaned browser lease expires",async()=>{
  const config=readConfig(process.env);
  assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),now=new Date();
  const unique=randomUUID();
  const user=await db.user.create({data:{authSubject:unique,email:unique+"@webpush.example.invalid"}});
  const deviceId=webDeviceId(randomUUID()),expiredId=webDeviceId(randomUUID());
  try{
    await db.deviceToken.create({data:{id:deviceId,userId:user.id,token:webToken("https://web.push.apple.com/"+unique.replaceAll("-","")+"a"),channel:"CUSTOMER",active:false,updatedAt:new Date(now.getTime()-1000)}});
    await db.deviceToken.create({data:{id:expiredId,userId:user.id,token:webToken("https://web.push.apple.com/"+unique.replaceAll("-","")+"b"),channel:"CUSTOMER",active:false,updatedAt:new Date(now.getTime()-webPushLeaseMs-1000)}});
    // Legacy FCM only discovers/sends active devices; browser namespaces are
    // outside its native registration validators as well.
    assert.equal(await db.deviceToken.count({where:{userId:user.id,active:true}}),0);
    assert.doesNotMatch(deviceId,/^[0-9a-f-]{36}$/);
    assert.doesNotMatch(webToken("https://web.push.apple.com/"+"a".repeat(40)),/^[A-Za-z0-9_:.~+-]+$/);
    const n=await db.notification.create({data:{userId:user.id,kind:"ORDER_STATUS",title:"synthetic",body:"synthetic",dedupeKey:unique,createdAt:now}});
    await db.pushDelivery.create({data:{notificationId:n.id,deviceId,nextAttemptAt:now}});
    const seen:string[]=[];
    const send=async (message:{token:string})=>{seen.push(message.token);return "accepted" as const;};
    await deliverPushBatch(db,send,now,false);
    const paused=await db.pushDelivery.findUniqueOrThrow({where:{notificationId_deviceId:{notificationId:n.id,deviceId}}});
    assert.equal(paused.state,"PENDING");assert.equal(paused.attempts,0);
    assert.equal(seen.some(token=>token.startsWith(webTokenPrefix)),false);
    await deliverPushBatch(db,send,now,true);
    const delivered=await db.pushDelivery.findUniqueOrThrow({where:{notificationId_deviceId:{notificationId:n.id,deviceId}}});
    assert.equal(delivered.state,"SENT");
    assert.equal(await db.pushDelivery.count({where:{notificationId:n.id,deviceId:expiredId}}),0);
  }finally{
    await db.pushDelivery.deleteMany({where:{notification:{is:{userId:user.id}}}});
    await db.notification.deleteMany({where:{userId:user.id}});
    await db.deviceToken.deleteMany({where:{userId:user.id}});
    await db.user.delete({where:{id:user.id}});
    await db.$disconnect();
  }
});

test("matched revocation is terminal even for a registration already past its read",async()=>{
  const config=readConfig(process.env);
  assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),unique=randomUUID();
  const user=await db.user.create({data:{authSubject:unique,email:unique+"@revocation.example.invalid"}});
  try{
    for(const existing of [false,true]){
      const gen=randomUUID(),id=webDeviceId(gen);
      const endpoint="https://web.push.apple.com/"+gen.replaceAll("-","");
      if(existing){
        await registerWebPushDevice(db,user.id,gen,endpoint);
        const registered=await db.deviceToken.findUniqueOrThrow({where:{id}});
        assert.equal(registered.active,false);
        assert.equal(decodeWebToken(registered.token)?.href,endpoint);
        // Use a different endpoint to exercise the conditional update rather
        // than the fresh registration no-op.
      }
      const nextEndpoint=endpoint+"next";
      const lateDb={deviceToken:{
        findMany:async(args:Prisma.DeviceTokenFindManyArgs)=>{
          const snapshot=await db.deviceToken.findMany(args);
          await revokeWebPushDevice(db,user.id,gen);
          return snapshot;
        },
        create:db.deviceToken.create.bind(db.deviceToken),
        updateMany:db.deviceToken.updateMany.bind(db.deviceToken)
      }} as unknown as PrismaClient;
      await assert.rejects(registerWebPushDevice(lateDb,user.id,gen,nextEndpoint));
      await assert.rejects(registerWebPushDevice(db,user.id,gen,endpoint));
      await revokeWebPushDevice(db,user.id,gen);
      const revoked=await db.deviceToken.findUniqueOrThrow({where:{id}});
      assert.equal(revoked.token,revokedWebToken(gen));
      assert.equal(revoked.active,false);
      assert.equal(decodeWebToken(revoked.token),null);
      // A new login is independent and may opt in.
      const replacement=randomUUID();
      await registerWebPushDevice(db,user.id,replacement,endpoint);
      assert.equal((await db.deviceToken.findUniqueOrThrow({where:{id:webDeviceId(replacement)}})).token,webToken(endpoint));
    }
  }finally{
    await db.deviceToken.deleteMany({where:{userId:user.id}});
    await db.user.delete({where:{id:user.id}});
    await db.$disconnect();
  }
});

// Exercise the actual isolated SQLite outbox: >100 eligible browser pairs
// must not exhaust the native enqueue budget, and a blocked provider must
// not retain the native worker's delivery budget or timer.
test("11F native FCM progresses while Web Push is stalled and backlogged",{timeout:30000},async()=>{
  const config=readConfig(process.env);
  assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),now=new Date(),unique=randomUUID();
  const user=await db.user.create({data:{authSubject:unique,email:unique+"@lane.example.invalid"}});
  const admin=await createFixtureOwner(db,{data:{authSubject:"native-"+unique,email:"native-"+unique+"@lane.example.invalid",role:"ADMIN"}});
  let release!:()=>void,started!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;});
  const waiting=new Promise<void>(resolve=>{started=resolve;});
  let webRun:Promise<unknown>|undefined;
  try{
    const nativeId=randomUUID(),nativeToken="fcm-"+unique;
    const devices=Array.from({length:105},()=>{
      const gen=randomUUID();
      return {id:webDeviceId(gen),userId:user.id,token:webToken("https://web.push.apple.com/"+gen.replaceAll("-","")),channel:"CUSTOMER" as const,active:false,updatedAt:new Date(now.getTime()-4000)};
    });
    await db.deviceToken.createMany({data:devices});
    await db.deviceToken.create({data:{id:nativeId,userId:admin.id,token:nativeToken,channel:"ADMIN",active:true,updatedAt:new Date(now.getTime()-2000)}});
    const legacyId=randomUUID();
    await db.deviceToken.create({data:{id:legacyId,userId:user.id,token:"legacy-"+unique,channel:"CUSTOMER",active:true,updatedAt:new Date(now.getTime()-2000)}});
    const older=await db.notification.create({data:{userId:user.id,kind:"ORDER_STATUS",title:"synthetic",body:"synthetic",dedupeKey:unique+"-old",createdAt:new Date(now.getTime()-3000)}});
    const newer=await db.notification.create({data:{userId:user.id,kind:"ORDER_STATUS",title:"synthetic",body:"synthetic",dedupeKey:unique+"-new",createdAt:now}});
    const nativeNotice=await db.notification.create({data:{userId:admin.id,kind:"ORDER_NEW",title:"synthetic",body:"synthetic",dedupeKey:unique+"-admin",createdAt:now}});
    const nativeTokens:string[]=[];
    webRun=deliverPushBatch(db,async message=>{
      assert.ok(message.token.startsWith(webTokenPrefix));
      started();await blocked;
      return "accepted";
    },now,true,"web");
    await Promise.race([waiting,webRun.then(()=>{throw Error("browser sender did not start");})]);
    assert.equal(await db.pushDelivery.count({where:{notificationId:older.id}}),100);
    await deliverPushBatch(db,async message=>{nativeTokens.push(message.token);return "accepted";},now,false,"native");
    assert.ok(nativeTokens.includes(nativeToken));
    assert.ok(nativeTokens.every(token=>!token.startsWith(webTokenPrefix)&&token!=="legacy-"+unique));
    assert.equal(await db.pushDelivery.count({where:{notificationId:newer.id,deviceId:legacyId}}),0);
    assert.equal((await db.pushDelivery.findUniqueOrThrow({where:{notificationId_deviceId:{notificationId:nativeNotice.id,deviceId:nativeId}}})).state,"SENT");
    assert.equal(await db.pushDelivery.count({where:{notificationId:older.id,state:"SENT"}}),0);
    assert.equal(await db.pushDelivery.count({where:{notificationId:older.id,attempts:{gt:0}}}),1);
  }finally{
    release();await webRun?.catch(()=>{});
    await db.pushDelivery.deleteMany({where:{notification:{is:{userId:admin.id}}}});
    await db.notification.deleteMany({where:{userId:admin.id}});
    await db.deviceToken.deleteMany({where:{userId:admin.id}});
    await db.adminGrant.deleteMany({where:{userId:admin.id}});
    await db.user.delete({where:{id:admin.id}});
    await db.pushDelivery.deleteMany({where:{notification:{is:{userId:user.id}}}});
    await db.notification.deleteMany({where:{userId:user.id}});
    await db.deviceToken.deleteMany({where:{userId:user.id}});
    await db.user.delete({where:{id:user.id}});
    await db.$disconnect();
  }
});
