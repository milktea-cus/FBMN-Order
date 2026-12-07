import type { IncomingMessage, ServerResponse } from "node:http";
import type { Prisma, PrismaClient } from "@prisma/client";
import { authenticatedAccount } from "./accounts";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { field, json, keys } from "./request-fields";
import {webTokenPrefix} from "./web-push";

type Tx = Prisma.TransactionClient;
type Send = (res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
const idPattern=/^[A-Za-z0-9_-]{1,100}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function notifyNewOrder(tx:Tx,orderId:string) {
  const admins=await tx.user.findMany({where:{role:"ADMIN",active:true},select:{id:true}});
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
export function notificationRoutes(db:PrismaClient,neon:NeonAuth) {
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
      const [items,unread]=await Promise.all([
        db.notification.findMany({where:{userId:user.id},orderBy:[{createdAt:"desc"},{id:"desc"}],skip:offset,take:21,
          select:{id:true,kind:true,title:true,body:true,orderId:true,readAt:true,createdAt:true}}),
        db.notification.count({where:{userId:user.id,readAt:null}}),
      ]);
      send(res,200,{notifications:items.slice(0,20),unread,nextOffset:items.length>20?offset+20:null});
    }else if(action==="notifications/read"||action==="notifications/read-all"){
      const b=await json(req);const all=action.endsWith("read-all");keys(b,all?[]:["id"]);
      const id=all?undefined:field(b,"id",100);
      if(id&&!idPattern.test(id))throw new ApiError(400,"invalid_field");
      await db.notification.updateMany({where:{userId:user.id,readAt:null,...(id?{id}:{})},data:{readAt:new Date()}});
      send(res,200,{ok:true,unread:await db.notification.count({where:{userId:user.id,readAt:null}})});
    }else{
      const b=await json(req);const registering=action.endsWith("register");
      keys(b,registering?["installationId","token"]:["installationId"]);
      const id=field(b,"installationId",36,36);
      if(!uuid.test(id))throw new ApiError(400,"invalid_field");
      if(registering){
        const deviceToken=field(b,"token",4096,16,false);
        if(deviceToken.startsWith(webTokenPrefix)||!/^[A-Za-z0-9_:.~+-]+$/.test(deviceToken))throw new ApiError(400,"invalid_field");
        await db.$transaction(async tx=>{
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
