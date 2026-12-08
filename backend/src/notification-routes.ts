import type { IncomingMessage, ServerResponse } from "node:http";
import type { Prisma, PrismaClient } from "@prisma/client";
import { authenticatedAccount, type Account } from "./accounts";
import { assertCurrentAdmin, assertNppRunning } from "./admin-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { field, json, keys } from "./request-fields";
import {webTokenPrefix} from "./web-push";

type Tx = Prisma.TransactionClient;
type Send = (res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
const idPattern=/^[A-Za-z0-9_-]{1,100}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function notifyNewOrder(tx:Tx,orderId:string) {
  const order=await tx.order.findUniqueOrThrow({where:{id:orderId},select:{customer:{select:{assignedStaffId:true}}}});
  const assigned=order.customer.assignedStaffId;
  const admins=await tx.user.findMany({where:{role:"ADMIN",active:true,OR:[
    {adminGrant:{is:{role:"OWNER",ownerSlot:"OWNER"}}},
    ...(assigned?[{id:assigned,adminGrant:{is:{role:"STAFF" as const}}}]:[])
  ]},select:{id:true}});
  // This durable inbox entry is committed in the same transaction as the order.
  // No FCM network call may hold up checkout, or run before commit.
  if(!admins.length)return;
  const createdAt=new Date();
  await tx.notification.createMany({data:admins.map(admin=>({
    userId:admin.id,kind:"ORDER_NEW",title:"Đơn hàng mới",body:"Có đơn hàng mới cần xử lý.",
    dedupeKey:"order-new:"+orderId,orderId,createdAt
  }))});
}
export async function notifyOrderChange(tx:Tx,userId:string,orderId:string,eventId:string,edited:boolean,status:string) {
  const labels:Record<string,string>={CONFIRMED:"Đã xác nhận",DELIVERING:"Đang giao hàng",COMPLETED:"Hoàn thành",CANCELLED:"Đã hủy"};
  await tx.notification.create({data:{userId,orderId,kind:edited?"ORDER_EDIT":"ORDER_STATUS",
    title:edited?"Đơn hàng đã được chỉnh sửa":"Cập nhật đơn hàng",
    body:edited?"Vui lòng xem lại chi tiết đơn hàng.":labels[status]??"Đã cập nhật",
    dedupeKey:"order-event:"+eventId,createdAt:new Date()}});
}
// For STAFF use the current customer assignment, never the historical sales snapshot.
async function currentInbox(tx:Tx,user:Account,offset:number){
  await assertNppRunning(tx);
  if(user.role==="ADMIN")await assertCurrentAdmin(tx,user);
  const staff=user.adminRole==="STAFF"?1:0;
  const ids=await tx.$queryRaw<{id:string}[]>`
    SELECT n."id" FROM "notifications" n
    WHERE n."userId"=${user.id} AND (${staff}=0 OR EXISTS(
      SELECT 1 FROM "orders" o JOIN "customers" c ON c."id"=o."customerId"
      WHERE o."id"=n."orderId" AND c."assignedStaffId"=${user.id}))
    ORDER BY n."createdAt" DESC,n."id" DESC LIMIT 21 OFFSET ${offset}`;
  const items=await tx.notification.findMany({where:{id:{in:ids.map(x=>x.id)},userId:user.id},
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true,kind:true,title:true,body:true,orderId:true,readAt:true,createdAt:true}});
  const unread=await currentUnread(tx,user);
  return {notifications:items.slice(0,20),unread,nextOffset:items.length>20?offset+20:null};
}
async function currentUnread(tx:Tx,user:Account){
  const staff=user.adminRole==="STAFF"?1:0;
  const rows=await tx.$queryRaw<{count:bigint|number}[]>`
    SELECT count(*) AS "count" FROM "notifications" n WHERE n."userId"=${user.id} AND n."readAt" IS NULL
    AND (${staff}=0 OR EXISTS(SELECT 1 FROM "orders" o JOIN "customers" c ON c."id"=o."customerId"
      WHERE o."id"=n."orderId" AND c."assignedStaffId"=${user.id}))`;
  return Number(rows[0]?.count??0);
}
export function notificationRoutes(db:PrismaClient,neon:NeonAuth,adminNativePushOnly=false) {
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const action=route.slice("/api/v1/me/".length);
    const methods:Record<string,string[]>={"notifications":["GET"],"notifications/search":["POST"],
      "notifications/read":["POST"],"notifications/read-all":["POST"],"devices/register":["POST"],"devices/revoke":["POST"]};
    if(!Object.prototype.hasOwnProperty.call(methods,action)) return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token) throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db, neon, token, req, res);
    const allowed=methods[action]!;
    if(!allowed.includes(req.method??"")){res.setHeader("Allow",allowed.join(", "));throw new ApiError(405,"method_not_allowed");}
    if(action==="notifications"||action==="notifications/search"){
      let offset=0;
      if(action.endsWith("/search")){
        const b=await json(req);keys(b,["offset"]);
        if(typeof b.offset!=="number"||!Number.isSafeInteger(b.offset)||b.offset<0||b.offset>1000000)throw new ApiError(400,"invalid_field");
        offset=b.offset;
      }
      send(res,200,await db.$transaction(tx=>currentInbox(tx,user,offset)));
    }else if(action==="notifications/read"||action==="notifications/read-all"){
      const b=await json(req);const all=action.endsWith("read-all");keys(b,all?[]:["id"]);
      const id=all?undefined:field(b,"id",100);
      if(id&&!idPattern.test(id))throw new ApiError(400,"invalid_field");
      const unread=await db.$transaction(async tx=>{
        await assertNppRunning(tx);
        if(user.role==="ADMIN")await assertCurrentAdmin(tx,user);
        if(user.adminRole!=="STAFF")
          await tx.notification.updateMany({where:{userId:user.id,readAt:null,...(id?{id}:{})},data:{readAt:new Date()}});
        else await tx.$executeRaw`UPDATE "notifications" SET "readAt"=CURRENT_TIMESTAMP
          WHERE "userId"=${user.id} AND "readAt" IS NULL AND (${id??null} IS NULL OR "id"=${id??null})
          AND EXISTS(SELECT 1 FROM "orders" o JOIN "customers" c ON c."id"=o."customerId"
            WHERE o."id"="notifications"."orderId" AND c."assignedStaffId"=${user.id})`;
        return currentUnread(tx,user);
      });
      send(res,200,{ok:true,unread});
    }else{
      const b=await json(req);const registering=action.endsWith("register");
      keys(b,registering?["installationId","token"]:["installationId"]);
      const id=field(b,"installationId",36,36);
      if(!uuid.test(id))throw new ApiError(400,"invalid_field");
      if(registering){
        if(adminNativePushOnly&&user.role!=="ADMIN")throw new ApiError(403,"customer_push_relay_required");
        const deviceToken=field(b,"token",4096,16,false);
        if(deviceToken.startsWith(webTokenPrefix)||!/^[A-Za-z0-9_:.~+-]+$/.test(deviceToken))throw new ApiError(400,"invalid_field");
        await db.$transaction(async tx=>{
          await assertNppRunning(tx);
          if(user.role==="ADMIN")await assertCurrentAdmin(tx,user);
          const matches=await tx.deviceToken.findMany({where:{OR:[{id},{token:deviceToken}]},
            select:{id:true,userId:true,token:true,active:true,channel:true}});
          const old=matches.find(d=>d.id===id),other=matches.find(d=>d.token===deviceToken);
          if(other&&other.id!==id||old?.token.startsWith(webTokenPrefix))throw new ApiError(400,"device_conflict");
          if(old?.userId===user.id&&old.token===deviceToken&&old.active&&old.channel===user.role)return;
          // An installation is a high-entropy UUID and FCM token held by the device.
          // New login rebinds only that installation; old deliveries are invalidated by owner/channel/time checks.
          const data={userId:user.id,token:deviceToken,channel:user.role,active:true};
          await tx.deviceToken.upsert({where:{id},create:{id,...data},update:data});
        });
      }else await db.deviceToken.updateMany({where:{id,userId:user.id,active:true,NOT:{token:{startsWith:webTokenPrefix}}},data:{active:false}});
      send(res,200,{ok:true});
    }
    return true;
  };
}
