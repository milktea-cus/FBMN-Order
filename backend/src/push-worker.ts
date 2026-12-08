import { createPrivateKey, sign, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {webTokenPrefix,webPushLeaseMs,decodeWebToken} from "./web-push";

const oauth="https://oauth2.googleapis.com/token";
const scope="https://www.googleapis.com/auth/firebase.messaging";
const b64=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString("base64url");
const day=24*60*60*1000;
const attemptsLimit=8;
export type PushMessage={token:string;notificationId:string;recipientId:string;channel:string};
export type PushResult="accepted"|"unregistered"|"retry";
export type PushSender=(message:PushMessage)=>Promise<PushResult>;
export type PushLane="all"|"native"|"web";

// The service credential stays in Prisma's encrypted input, never in CI or APK.
// Fixed Google hosts/project/scope; only a short-lived OAuth token is cached.
export function createFcmSender(raw:string|undefined,request:typeof fetch=fetch,
                                expectedProject?:string):PushSender|null {
  if(!raw?.trim())return null;
  if(!expectedProject || !/^[a-z][a-z0-9-]{1,62}$/.test(expectedProject) ||
     expectedProject.includes("tando")) throw new Error("Verified Firebase project required");
  const project=expectedProject;
  const endpoint="https://fcm.googleapis.com/v1/projects/"+project+"/messages:send";
  let email:string,key:ReturnType<typeof createPrivateKey>;
  try {
    const account=JSON.parse(raw);
    if(account.type!=="service_account"||account.project_id!==project||
       typeof account.client_email!=="string"||
       !account.client_email.endsWith("@"+project+".iam.gserviceaccount.com") ||
       !/^[A-Za-z0-9_-]+$/.test(account.client_email.split("@")[0]) ||
       account.client_email.split("@").length!==2 ||
       typeof account.private_key!=="string")throw Error();
    email=account.client_email;
    key=createPrivateKey(account.private_key);
    if(key.asymmetricKeyType!=="rsa")throw Error();
  } catch {throw new Error("Invalid Firebase service account configuration");}
  let cached:{token:string;expires:number}|null=null;
  async function access(){
    if(cached&&cached.expires>Date.now()+60000)return cached.token;
    const now=Math.floor(Date.now()/1000);
    const unsigned=b64({alg:"RS256",typ:"JWT"})+"."+b64({iss:email,scope,aud:oauth,iat:now,exp:now+3600});
    const assertion=unsigned+"."+sign("RSA-SHA256",Buffer.from(unsigned),key).toString("base64url");
    const response=await request(oauth,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
    if(!response.ok){await response.body?.cancel();throw Error("FCM OAuth unavailable");}
    const data=await response.json();
    if(typeof data.access_token!=="string"||data.access_token.length>4096||
        typeof data.expires_in!=="number"||data.expires_in<60||data.expires_in>7200)
      throw Error("FCM OAuth invalid response");
    cached={token:data.access_token,expires:Date.now()+data.expires_in*1000};
    return cached.token;
  }
  return async message=>{
    // This is the NPP-specific Admin credential, never the shared Customer credential.
    if(message.channel!=="ADMIN")return "retry";
    try{
      const token=await access();
      // Only opaque identifiers and a channel. No order/customer/address or price
      // content is sent to the push provider or displayed on the lock screen.
      const response=await request(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
        headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({message:{token:message.token,data:{notificationId:message.notificationId,
          recipientId:message.recipientId,channel:message.channel},android:{priority:"HIGH",ttl:"86400s"}}})});
      if(response.ok){await response.body?.cancel();return "accepted";}
      if(response.status===401)cached=null;
      if(response.status===404){
        const body=await response.json().catch(()=>null);
        if(body?.error?.details?.some((x:Record<string,unknown>)=>
          x["@type"]==="type.googleapis.com/google.firebase.fcm.v1.FcmError"&&x.errorCode==="UNREGISTERED"))
          return "unregistered";
      }else await response.body?.cancel();
      return "retry";
    }catch{return "retry";}
  };
}

// The inbox is durable before any push; delivery rows are a separate persistent
// outbox. Newly registered devices do not receive historical notification spam.
export async function enqueuePush(db:PrismaClient,now=new Date(),webPushEnabled=true,lane:PushLane="all"){
  if((await db.nppAccessState.findUnique({where:{id:"local"},select:{paused:true}}))?.paused!==false)return 0;
  const cutoff=new Date(now.getTime()-7*day).toISOString();
  const browserCutoff=new Date(now.getTime()-webPushLeaseMs).toISOString();
  // Select eligible pairs using normalized timestamps, but write dates via Prisma.
  // Raw ISO text can compare differently from the adapter's DateTime representation.
  const pairs=await db.$queryRaw<{notificationId:string;deviceId:string}[]>`SELECT n."id" AS "notificationId",d."id" AS "deviceId"
    FROM "notifications" n
    JOIN "users" u ON u."id"=n."userId" AND u."active"=1
    JOIN "device_tokens" d ON d."userId"=n."userId" AND d."channel"=u."role"
    WHERE n."kind" IN ('ORDER_NEW','ORDER_EDIT','ORDER_STATUS') AND n."readAt" IS NULL
      AND (u."role"='CUSTOMER' OR EXISTS(SELECT 1 FROM "admin_grants" g WHERE g."userId"=u."id" AND
        (g."role"='OWNER' OR (g."role"='STAFF' AND EXISTS(SELECT 1 FROM "orders" o
          JOIN "customers" c ON c."id"=o."customerId" WHERE o."id"=n."orderId" AND c."assignedStaffId"=u."id")))))
      AND ((${lane!=="web"?1:0}=1 AND d."active"=1 AND d."token" NOT LIKE 'webpush/%'
          AND (${lane==="native"?1:0}=0 OR d."channel"='ADMIN')) OR
        (${webPushEnabled&&lane!=="native"?1:0}=1 AND d."active"=0 AND d."channel"='CUSTOMER'
          AND d."id" LIKE 'webpush/%' AND d."token" LIKE 'webpush/endpoint/%' AND
          (CASE WHEN typeof(d."updatedAt") IN ('integer','real') THEN julianday(d."updatedAt"/1000.0,'unixepoch') ELSE julianday(d."updatedAt") END)>=julianday(${browserCutoff})))
      AND (CASE WHEN typeof(n."createdAt") IN ('integer','real') THEN julianday(n."createdAt"/1000.0,'unixepoch') ELSE julianday(n."createdAt") END)>=julianday(${cutoff})
      AND (CASE WHEN typeof(d."updatedAt") IN ('integer','real') THEN julianday(d."updatedAt"/1000.0,'unixepoch') ELSE julianday(d."updatedAt") END)
        <= (CASE WHEN typeof(n."createdAt") IN ('integer','real') THEN julianday(n."createdAt"/1000.0,'unixepoch') ELSE julianday(n."createdAt") END)
      AND NOT EXISTS (SELECT 1 FROM "push_deliveries" p WHERE p."notificationId"=n."id" AND p."deviceId"=d."id")
    ORDER BY n."createdAt",n."id",d."id" LIMIT 100`;
  if (!pairs.length) return 0;
  // One bounded insert instead of one remote upsert per pair in the common
  // case. Prisma encodes DateTime consistently with the existing adapter.
  try {
    await db.pushDelivery.createMany({data:pairs.map(pair=>({...pair,nextAttemptAt:now}))});
  } catch (error) {
    // Another instance can win between SELECT and INSERT. Fall back to
    // idempotent upserts only on a unique-key conflict, never reset delivery.
    if (!uniqueConflict(error)) throw error;
    for (const pair of pairs) {
      try {
        await db.pushDelivery.upsert({where:{notificationId_deviceId:pair},create:{...pair,nextAttemptAt:now},update:{}});
      } catch (race) {
        if (!uniqueConflict(race)) throw race;
      }
    }
  }
  return pairs.length;
}
function uniqueConflict(error:unknown) {
  return !!(error && typeof error==="object" && "code" in error && error.code==="P2002");
}
export async function deliverPushBatch(db:PrismaClient,sender:PushSender,now=new Date(),webPushEnabled=true,lane:PushLane="all"){
  const candidates=await enqueuePush(db,now,webPushEnabled,lane);
  const stats={candidates,examined:0,claimed:0,accepted:0,retry:0,discarded:0};
  // Each lane owns a separate enqueue and due-row budget. A disabled web
  // lane must not claim a lease, even when explicitly invoked.
  if(lane==="web"&&!webPushEnabled)return stats;
  if((await db.nppAccessState.findUnique({where:{id:"local"},select:{paused:true}}))?.paused!==false)return stats;
  const deviceFilter:Prisma.DeviceTokenWhereInput|undefined=lane==="web"
    ?{token:{startsWith:webTokenPrefix}}
    :lane==="native"?{channel:"ADMIN",NOT:{token:{startsWith:webTokenPrefix}}}
    :!webPushEnabled?{NOT:{token:{startsWith:webTokenPrefix}}}:undefined;
  const due:Prisma.PushDeliveryWhereInput={state:"PENDING",nextAttemptAt:{lte:now},OR:[{leaseUntil:null},{leaseUntil:{lt:now}}],
    ...(deviceFilter?{device:{is:deviceFilter}}:{})};
  const rows=await db.pushDelivery.findMany({where:due,orderBy:[{nextAttemptAt:"asc"},{notificationId:"asc"},{deviceId:"asc"}],take:20,
    select:{notificationId:true,deviceId:true}});
  stats.examined=rows.length;
  for(const row of rows){
    const lease=randomUUID();
    const where={notificationId:row.notificationId,deviceId:row.deviceId};
    const claimed=await db.pushDelivery.updateMany({where:{...where,...due},data:{leaseId:lease,
      leaseUntil:new Date(Date.now()+90000),attempts:{increment:1}}});
    if(claimed.count!==1)continue;
    stats.claimed++;
    const current=await db.pushDelivery.findUnique({where:{notificationId_deviceId:where},select:{
      leaseId:true,attempts:true,
      notification:{select:{id:true,userId:true,orderId:true,readAt:true,createdAt:true,user:{select:{active:true,role:true}}}},
      device:{select:{id:true,userId:true,token:true,channel:true,active:true,updatedAt:true}}}});
    if(!current||current.leaseId!==lease)continue;
    const n=current.notification,d=current.device;
    let result:PushResult|"discard"="discard";
    const browser=d.token.startsWith(webTokenPrefix);
    const eligible=browser
      ?webPushEnabled&&!d.active&&d.channel==="CUSTOMER"&&d.id.startsWith(webTokenPrefix)&&
        !!decodeWebToken(d.token)&&now.getTime()-d.updatedAt.getTime()<=webPushLeaseMs
      :d.active&&(lane!=="native"||d.channel==="ADMIN");
    // Recheck current role, assignment and pause immediately before provider send.
    // An in-flight provider message carries opaque IDs only; opening still requires scoped API access.
    const state=await db.nppAccessState.findUnique({where:{id:"local"},select:{paused:true}});
    if(state?.paused!==false){
      await db.pushDelivery.updateMany({where:{...where,leaseId:lease},data:{leaseId:null,leaseUntil:null,attempts:{decrement:1}}});
      continue;
    }
    const recipient=await db.user.findUnique({where:{id:n.userId},select:{active:true,role:true,adminGrant:{select:{role:true}}}});
    const visible=recipient?.active===true&&(recipient.role==="CUSTOMER"||
      recipient.adminGrant?.role==="OWNER"||(recipient.adminGrant?.role==="STAFF"&&n.orderId!==null&&
      !!await db.order.findFirst({where:{id:n.orderId,customer:{assignedStaffId:n.userId}},select:{id:true}})));
    if(visible&&(lane==="all"||browser===(lane==="web")) && current.attempts<=attemptsLimit && n.readAt===null && n.user.active && eligible &&
        d.userId===n.userId && d.channel===n.user.role && d.updatedAt<=n.createdAt &&
        now.getTime()-n.createdAt.getTime()<=7*day){
      try{result=await sender({token:d.token,notificationId:n.id,recipientId:n.userId,channel:d.channel});}
      catch{result="retry";}
    }
    if(result==="unregistered"){
      // A delayed provider error cannot deactivate a token that was rebound
      // or refreshed after the send started.
      await db.deviceToken.updateMany({where:{id:d.id,token:d.token,userId:d.userId,updatedAt:d.updatedAt},data:browser?{active:false,token:webTokenPrefix+"invalid/"+d.id}:{active:false}});
    }
    const final=result==="accepted"?"SENT":result!=="retry"||current.attempts>=attemptsLimit?"DISCARDED":"PENDING";
    const backoff=Math.min(30*60*1000,30000*Math.pow(2,Math.max(0,current.attempts-1)));
    const updated=await db.pushDelivery.updateMany({where:{...where,leaseId:lease},data:{
      state:final,leaseId:null,leaseUntil:null,nextAttemptAt:new Date(Date.now()+backoff),
      ...(final==="SENT"?{sentAt:new Date()}:{})}});
    if(updated.count===1){
      if(final==="SENT")stats.accepted++;
      else if(final==="PENDING")stats.retry++;
      else stats.discarded++;
    }
  }
  return stats;
}

type Schedule=(delay:number,callback:()=>void)=>()=>void;
const scheduleTimer:Schedule=(delay,callback)=>{
  const timer=setTimeout(callback,delay);
  timer.unref();
  return ()=>clearTimeout(timer);
};
const activeDelay=15000, maxIdleDelay=60000, wakeDelay=250;

// The wake is only a hint after commit. A bounded fallback always discovers
// work committed by another instance or before a crash/restart. No overlap,
// no timer per notification, and no spin if the database is unavailable.
export function startPushLoop(run:()=>Promise<boolean>,schedule:Schedule=scheduleTimer,
  onError:()=>void=()=>{}){
  let running=false,stopped=false,woken=false;
  let idleDelay=activeDelay,scheduledDelay=Infinity;
  let cancel:(()=>void)|undefined;
  function plan(delay:number){
    if(stopped)return;
    cancel?.();
    scheduledDelay=delay;
    cancel=schedule(delay,()=>{cancel=undefined;scheduledDelay=Infinity;void tick();});
  }
  async function tick(){
    if(stopped||running)return;
    running=true;
    woken=false;
    let next=activeDelay;
    try{
      const worked=await run();
      if(worked) idleDelay=activeDelay;
      else idleDelay=Math.min(maxIdleDelay,idleDelay*2);
      next=idleDelay;
      if(woken){idleDelay=activeDelay;next=wakeDelay;}
    }catch{
      onError();
      idleDelay=Math.min(maxIdleDelay,idleDelay*2);
      next=idleDelay;
    }finally{
      running=false;
      plan(next);
    }
  }
  plan(0);
  return {
    wake(){
      if(stopped)return;
      if(running){woken=true;return;}
      idleDelay=activeDelay;
      if(scheduledDelay>wakeDelay)plan(wakeDelay);
    },
    stop(){stopped=true;cancel?.();cancel=undefined;}
  };
}
export function startPushWorker(db:PrismaClient,sender:PushSender,webPushEnabled=true,lane:PushLane="all"){
  // Aggregates only, no account/order/token/body or raw SQL/error details.
  let since=Date.now(),polls=0,errors=0,candidates=0,claimed=0,accepted=0,retry=0,discarded=0;
  function logIfDue(){
    if(Date.now()-since<15*60*1000)return;
    console.info("Push worker metrics",JSON.stringify({lane,polls,errors,candidates,claimed,accepted,retry,discarded}));
    since=Date.now();polls=errors=candidates=claimed=accepted=retry=discarded=0;
  }
  return startPushLoop(async()=>{
    polls++;
    const stats=await deliverPushBatch(db,sender,new Date(),webPushEnabled,lane);
    candidates+=stats.candidates;claimed+=stats.claimed;accepted+=stats.accepted;
    retry+=stats.retry;discarded+=stats.discarded;
    logIfDue();
    return stats.candidates>0||stats.examined>0;
  },scheduleTimer,()=>{
    errors++;
    // Existing periodic warning stays redacted; emit counts at most every 15 min.
    if(errors===1)console.warn("Push outbox temporarily unavailable");
    logIfDue();
  });
}
