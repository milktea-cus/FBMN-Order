import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OrderStatus, Prisma, PrismaClient, ProductLine } from "@prisma/client";
import { authenticatedAccount, directSalesReady, type Account } from "./accounts";
import { assertCurrentAdmin, assertNppRunning, customerScope, orderScope } from "./admin-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { field, json, keys, optionalField } from "./request-fields";
import { orderDetail, orderInclude, quote, snapshot, type Line, type Snapshot } from "./ordering-routes";
import { notifyNewOrder, notifyOrderChange } from "./notification-routes";
import { zaloNumbers } from "./customer-contacts";
import { withOrderCode } from "./order-code";

// List/search must remain usable even if an old imported snapshot is corrupt.
// Detail/edit still use the strict parser: never silently replace historical data.
function listIdentity(checkout:{snapshotJson:string}|null){
  try{
    const value=snapshot({checkout})?.customerIdentity;
    return value&&typeof value.name==="string"&&(value.storeName===null||typeof value.storeName==="string")?value:null;
  }catch{return null;}
}

type Send=(res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
type Tx=Prisma.TransactionClient;
type Full=Prisma.OrderGetPayload<{include:typeof orderInclude}>;
type ExpectedQuote={sku:string;unit:string;unitPriceVnd:number;unitsPerCarton:number|null};
type Draft={itemId:string|null;productId:string|null;variantId:string|null;quantity:number;unitPriceVnd:number;expectedQuote?:ExpectedQuote};
function checkQuote(draft:Draft,line:Line){
  const q=draft.expectedQuote;
  if(q&&(q.sku!==line.sku||q.unit!==line.unit||q.unitPriceVnd!==line.unitPriceVnd||
    q.unitsPerCarton!==(line.unitsPerCarton??null)))return bad("order_price_changed");
}
const statuses:OrderStatus[]=["NEW","CONFIRMED","DELIVERING","COMPLETED","CANCELLED"];
const transitions:Record<OrderStatus,OrderStatus[]>={NEW:["CONFIRMED","CANCELLED"],CONFIRMED:["DELIVERING","CANCELLED"],
  DELIVERING:["COMPLETED","CANCELLED"],COMPLETED:[],CANCELLED:[]};
const bad=(code="invalid_field"):never=>{throw new ApiError(400,code);};
function id(v:unknown):string{if(typeof v!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(v))return bad();return v;}
function int(v:unknown,min:number,max:number):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)return bad();return v;
}
function object(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))return bad();return v as Record<string,unknown>;
}
function drafts(v:unknown):Draft[]{
  if(!Array.isArray(v)||v.length<1||v.length>40)return bad("cart_limit");
  const result=v.map(raw=>{
    const b=object(raw);keys(b,["itemId","productId","variantId","quantity","unitPriceVnd","expectedQuote"]);
    const itemId=b.itemId===null?null:id(b.itemId);
    const productId=b.productId===null?null:id(b.productId);
    const variantId=b.variantId===null?null:id(b.variantId);
    if(!itemId&&!productId)return bad();
    let expectedQuote:ExpectedQuote|undefined;
    if(b.expectedQuote!==undefined){
      if(itemId)return bad();
      const q=object(b.expectedQuote);keys(q,["sku","unit","unitPriceVnd","unitsPerCarton"]);
      expectedQuote={sku:field(q,"sku",512),unit:field(q,"unit",40),
        unitPriceVnd:int(q.unitPriceVnd,0,1_000_000_000_000),
        unitsPerCarton:q.unitsPerCarton===null?null:int(q.unitsPerCarton,1,1000000)};
    }
    return {itemId,productId,variantId,quantity:int(b.quantity,1,999),unitPriceVnd:int(b.unitPriceVnd,0,1_000_000_000_000),
      ...(expectedQuote?{expectedQuote}:{})};
  });
  const existing=result.flatMap(x=>x.itemId?[x.itemId]:[]);
  if(new Set(existing).size!==existing.length)return bad("duplicate_cart_item");
  return result;
}
function orderAudit(o:Full){
  const s=snapshot(o);
  return {status:o.status,totalVnd:Number(o.totalVnd),items:o.items.map(i=>({
    id:i.id,productId:i.productId,variantId:s?.lines.find(l=>l.productId===i.productId&&l.sku===i.skuSnapshot)?.variantId??null,
    sku:i.skuSnapshot,name:i.nameSnapshot,unit:i.unitSnapshot,quantity:i.quantity,unitPriceVnd:Number(i.unitPriceVnd),
    ...(i.productLineSnapshot?{productLine:i.productLineSnapshot}:{}),...(i.unitsPerCartonSnapshot!==null?{unitsPerCarton:i.unitsPerCartonSnapshot}:{}),
    lineTotalVnd:Number(i.lineTotalVnd)}))};
}
async function applyItems(tx:Tx,o:Full,items:Draft[],staff:boolean){
  const oldSnapshot=snapshot(o);
  // LOT 05 records variant identities. Never guess them for legacy orders.
  if(!oldSnapshot||!o.checkout)return bad("legacy_order");
  const next:Line[]=[];
  const data:{oldId:string|null;productId:string;skuSnapshot:string;nameSnapshot:string;unitSnapshot:string;productLineSnapshot:ProductLine|null;unitsPerCartonSnapshot:number|null;quantity:number;unitPriceVnd:bigint;lineTotalVnd:bigint}[]=[];
  let total=0n;
  for(const draft of items){
    let line:Line, name:string;
    if(draft.itemId){
      const old=o.items.find(i=>i.id===draft.itemId);
      if(!old||!old.productId)return bad("invalid_order_item");
      const saved=oldSnapshot.lines.find(l=>l.productId===old.productId&&l.sku===old.skuSnapshot);
      if(!saved||draft.productId!==old.productId||draft.variantId!==saved.variantId)return bad("invalid_order_item");
      if(staff&&draft.unitPriceVnd!==Number(old.unitPriceVnd))throw new ApiError(403,"staff_price_override");
      if(draft.quantity>old.quantity){
        const [current]=await quote(tx,[{productId:old.productId,variantId:saved.variantId,quantity:draft.quantity}]);
        if(!current||current.sku!==old.skuSnapshot||current.unit!==old.unitSnapshot||
          (current.unitsPerCarton??null)!==old.unitsPerCartonSnapshot) return bad("product_unavailable");
      }
      line={...saved,quantity:draft.quantity,unitPriceVnd:staff?Number(old.unitPriceVnd):draft.unitPriceVnd};
      name=old.nameSnapshot;
    }else{
      if(!draft.productId)return bad();
      const [quoted]=await quote(tx,[{productId:draft.productId,variantId:draft.variantId,quantity:draft.quantity}]);
      if(!quoted||!quoted.available)return bad("product_unavailable");
      checkQuote(draft,quoted);
      if(staff&&draft.unitPriceVnd!==quoted.unitPriceVnd)throw new ApiError(403,"staff_price_override");
      line={...quoted,unitPriceVnd:staff?quoted.unitPriceVnd:draft.unitPriceVnd};
      name=line.variantName?line.name+" · "+line.variantName:line.name;
    }
    if(next.some(l=>l.productId===line.productId&&l.variantId===line.variantId)||next.some(l=>l.sku.toUpperCase()===line.sku.toUpperCase()))
      return bad("duplicate_cart_item");
    next.push(line);
    const unitPriceVnd=BigInt(line.unitPriceVnd),lineTotalVnd=unitPriceVnd*BigInt(line.quantity);
    total+=lineTotalVnd;
    if(total>BigInt(Number.MAX_SAFE_INTEGER))return bad("cart_limit");
    data.push({oldId:draft.itemId,productId:line.productId,skuSnapshot:line.sku,nameSnapshot:name,
      unitSnapshot:line.unit,productLineSnapshot:line.productLine??null,unitsPerCartonSnapshot:line.unitsPerCarton??null,
      quantity:line.quantity,unitPriceVnd,lineTotalVnd});
  }
  const retained=data.flatMap(x=>x.oldId?[x.oldId]:[]);
  await tx.orderItem.deleteMany({where:{orderId:o.id,...(retained.length?{id:{notIn:retained}}:{})}});
  for(const {oldId,...entry} of data){
    if(oldId)await tx.orderItem.update({where:{id:oldId},data:entry});
    else await tx.orderItem.create({data:{orderId:o.id,...entry}});
  }
  // Keep delivery/invoice snapshot and original checkout request hash intact.
  // Every prior line snapshot is permanently recorded in the append-only audit.
  await tx.orderCheckout.update({where:{orderId:o.id},data:{snapshotJson:JSON.stringify({...oldSnapshot,lines:next})}});
  return total;
}
async function mutate(db:PrismaClient,orderId:string,actor:Account,kind:"EDIT"|"STATUS",b:Record<string,unknown>){
  const actorId=actor.id,scope=orderScope(actor);
  keys(b,kind==="EDIT"?["operationId","revision","reason","items"]:["operationId","revision","reason","status"]);
  const operationId=field(b,"operationId",36,36);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId))return bad();
  const revision=field(b,"revision",30);
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(revision))return bad();
  const reason=field(b,"reason",500);
  const items=kind==="EDIT"?drafts(b.items):null;
  const status=kind==="STATUS"&&statuses.includes(b.status as OrderStatus)?b.status as OrderStatus:null;
  if(kind==="STATUS"&&!status)return bad();
  const hash=createHash("sha256").update(JSON.stringify([orderId,actorId,kind,revision,reason,items,status])).digest("hex");
  async function replay(tx:Tx){
    await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
    const event=await tx.orderRevision.findUnique({where:{id:operationId}});
    if(!event)return null;
    if(event.orderId!==orderId||event.actorId!==actorId||event.requestHash!==hash)return bad("order_conflict");
    const order=await tx.order.findFirst({where:{id:orderId,...scope},include:orderInclude});
    if(!order)throw new ApiError(404,"not_found");
    return order;
  }
  try{return await db.$transaction(async tx=>{
    const previous=await replay(tx);
    if(previous)return previous;
    const old=await tx.order.findFirst({where:{id:orderId,...scope},include:orderInclude});
    if(!old)throw new ApiError(404,"not_found");
    if(old.updatedAt.toISOString()!==revision)return bad("order_changed");
    if(kind==="EDIT"&&!["NEW","CONFIRMED"].includes(old.status))return bad("order_locked");
    if(status&&!transitions[old.status].includes(status))return bad("invalid_order_status");
    const before=orderAudit(old),nextStatus=status??old.status;
    const now=new Date(Math.max(Date.now(),old.updatedAt.getTime()+1));
    const changed=await tx.order.updateMany({where:{id:orderId,...scope,updatedAt:old.updatedAt,status:old.status},
      data:{status:nextStatus,updatedAt:now,...(nextStatus==="COMPLETED"?{completedAt:now}:{})}});
    if(changed.count!==1)return bad("order_changed");
    if(items){
      const totalVnd=await applyItems(tx,old,items,actor.adminRole==="STAFF");
      await tx.order.update({where:{id:orderId},data:{totalVnd,updatedAt:now}});
    }
    await tx.orderStatusHistory.create({data:{orderId,actorId,fromStatus:old.status,toStatus:nextStatus,
      note:kind==="EDIT"?"Đã chỉnh sửa đơn: "+reason:reason,createdAt:now}});
    const current=await tx.order.findUniqueOrThrow({where:{id:orderId},include:orderInclude});
    await tx.orderRevision.create({data:{id:operationId,orderId,actorId,requestHash:hash,kind,reason,
      beforeJson:JSON.stringify(before),afterJson:JSON.stringify(orderAudit(current)),createdAt:now}});
    const customer=await tx.customer.findUniqueOrThrow({where:{id:old.customerId},select:{userId:true}});
    if(customer.userId)await notifyOrderChange(tx,customer.userId,orderId,operationId,kind==="EDIT",nextStatus);
    return current;
  });}catch(e){
    const committed=await db.$transaction(replay);
    if(committed)return committed;
    throw e;
  }
}
async function createDirectOrder(db:PrismaClient,actor:Account,b:Record<string,unknown>){
  const actorId=actor.id,scope=customerScope(actor);
  keys(b,["operationId","customerId","addressId","recipient","phone","address","invoice","notes","items"]);
  const operationId=field(b,"operationId",36,36);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId))return bad();
  const customerId=id(b.customerId),addressId=b.addressId===null?null:id(b.addressId);
  const recipient=field(b,"recipient",120),phone=field(b,"phone",32,0),address=field(b,"address",500,0);
  const notes=optionalField(b,"notes",1000)??null;
  if(typeof b.invoice!=="boolean")return bad();
  const wantsInvoice=b.invoice;
  const items=drafts(b.items);
  if(items.some(x=>x.itemId!==null||!x.productId))return bad();
  const hash=createHash("sha256").update(JSON.stringify(["ADMIN",actorId,customerId,addressId,recipient,phone,address,wantsInvoice,notes,items])).digest("hex");
  async function replay(tx:Tx){
    await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
    if(!await tx.customer.findFirst({where:{id:customerId,...scope},select:{id:true}}))throw new ApiError(404,"not_found");
    const old=await tx.order.findFirst({where:{id:operationId,customerId,...orderScope(actor)},include:orderInclude});
    if(!old)return null;
    if(old.customerId!==customerId||old.checkout?.requestHash!==hash)return bad("order_conflict");
    return old;
  }
  if(!await directSalesReady(db))throw new ApiError(503,"direct_sales_not_ready");
  return withOrderCode(code => db.$transaction(async tx=>{
    const existing=await replay(tx);if(existing)return existing;
    const customer=await tx.customer.findFirst({where:{id:customerId,...scope,OR:[{userId:null},{user:{role:"CUSTOMER"}}]},select:{id:true,userId:true,name:true,storeName:true,assignedStaffId:true}});
    if(!customer)throw new ApiError(404,"not_found");
    const delivery=addressId?await tx.customerAddress.findFirst({where:{id:addressId,customerId},include:{location:true}}):null;
    if(addressId&&!delivery)return bad("address_required");
    const quoted=await quote(tx,items.map(x=>({productId:x.productId!,variantId:x.variantId,quantity:x.quantity})));
    quoted.forEach((line,i)=>checkQuote(items[i]!,line));
    if(actor.adminRole==="STAFF"&&quoted.some((line,i)=>line.unitPriceVnd!==items[i]!.unitPriceVnd))
      throw new ApiError(403,"staff_price_override");
    const lines=quoted.map((line,i)=>({...line,unitPriceVnd:actor.adminRole==="STAFF"?line.unitPriceVnd:items[i]!.unitPriceVnd}));
    if(new Set(lines.map(x=>x.sku.toUpperCase())).size!==lines.length)return bad("duplicate_cart_item");
    const amount=lines.reduce((sum,x)=>sum+BigInt(x.unitPriceVnd)*BigInt(x.quantity),0n);
    if(amount>BigInt(Number.MAX_SAFE_INTEGER))return bad("cart_limit");
    const bill=wantsInvoice?await tx.customerInvoice.findUnique({where:{customerId}}):null;
    if(wantsInvoice&&(!bill?.legalName||!bill.billingAddress))return bad("invoice_required");
    const invoice=bill?{legalName:bill.legalName,taxCode:bill.taxCode,billingAddress:bill.billingAddress,invoiceEmail:bill.invoiceEmail}:null;
    const details:Snapshot={source:"ADMIN",customerIdentity:{name:customer.name,storeName:customer.storeName},addressLabel:delivery?.label??"Bán trực tiếp",latitude:delivery?.location?.latitude??null,
      longitude:delivery?.location?.longitude??null,invoice,lines};
    const order=await tx.order.create({data:{id:operationId,customerId,code,idempotencyKey:operationId,salesStaffId:customer.assignedStaffId,
      totalVnd:amount,recipient:delivery?.recipient??recipient,phone:delivery?.phone??phone,
      addressSnapshot:delivery?.address??(address||"Nhận trực tiếp"),notes,
      items:{create:lines.map(x=>({productId:x.productId,skuSnapshot:x.sku,nameSnapshot:x.variantName?x.name+" · "+x.variantName:x.name,
        unitSnapshot:x.unit,productLineSnapshot:x.productLine??null,unitsPerCartonSnapshot:x.unitsPerCarton??null,
        quantity:x.quantity,unitPriceVnd:BigInt(x.unitPriceVnd),lineTotalVnd:BigInt(x.unitPriceVnd)*BigInt(x.quantity)}))},
      checkout:{create:{requestHash:hash,snapshotJson:JSON.stringify(details)}},
      history:{create:{actorId,toStatus:"NEW",note:"Admin tạo đơn trực tiếp"}}},include:orderInclude});
    await notifyNewOrder(tx,order.id);
    if(customer.userId)await tx.notification.create({data:{userId:customer.userId,kind:"ORDER_STATUS",title:"Đơn hàng mới",
      body:"Nhân viên đã tạo đơn hàng cho bạn.",dedupeKey:"direct-order:"+order.id,orderId:order.id}});
    return order;
  },{timeout:15000}), () => db.$transaction(replay));
}
export function adminOrderRoutes(db:PrismaClient,neon:NeonAuth,wakePush:()=>void=()=>{}){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const detail=/^\/api\/v1\/admin\/orders\/([A-Za-z0-9_-]{1,100})(?:\/(edit|status|audit|export))?$/.exec(route);
    const create=route==="/api/v1/admin/orders/create";
    const search=route==="/api/v1/admin/orders/search";
    const list=route==="/api/v1/admin/orders";
    if(!search&&!list&&!detail)return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);if(!token)throw new ApiError(401,"unauthorized");
    const actor=await authenticatedAccount(db, neon, token, req, res, "ADMIN_CHANNEL");
    const method=create||search||(detail?.[2]&&detail[2]!=="export")?"POST":"GET";
    if(req.method!==method){res.setHeader("Allow",method);throw new ApiError(405,"method_not_allowed");}
    if(create){
      const created=await createDirectOrder(db,actor,await json(req));
      wakePush();
      send(res,200,{order:orderDetail(created,true)});
    }else if(search||list){
      let offset=0,query="",status:OrderStatus|null=null;
      if(search){
        const b=await json(req);keys(b,["offset","query","status"]);
        offset=int(b.offset,0,1000000);query=field(b,"query",100,0);
        if(b.status!==null){
          if(!statuses.includes(b.status as OrderStatus))return bad();
          status=b.status as OrderStatus;
        }
      }
      // Read matching IDs and hydrate the rows inside the same transaction for
      // text search; a status transition between reads cannot shorten a page
      // and leave its continuation based on stale IDs.
      const loadPage=async(tx:Tx)=>{
        await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
        const matches=query?await tx.$queryRaw<{id:string}[]>`
        SELECT o."id" FROM "orders" o
        JOIN "customers" c ON c."id"=o."customerId"
        LEFT JOIN "order_checkouts" s ON s."orderId"=o."id"
        WHERE (${status} IS NULL OR o."status"=${status})
          AND (${actor.adminRole==="OWNER"?1:0}=1 OR c."assignedStaffId"=${actor.id}) AND (
          instr(lower(o."code"),lower(${query}))>0 OR
          instr(lower(o."recipient"),lower(${query}))>0 OR
          instr(lower(o."phone"),lower(${query}))>0 OR
          instr(lower(c."name"),lower(${query}))>0 OR
          instr(lower(coalesce(c."storeName",'')),lower(${query}))>0 OR
          instr(lower(coalesce(CASE WHEN json_valid(s."snapshotJson") THEN json_extract(s."snapshotJson",'$.customerIdentity.name') ELSE NULL END,'')),lower(${query}))>0 OR
          instr(lower(coalesce(CASE WHEN json_valid(s."snapshotJson") THEN json_extract(s."snapshotJson",'$.customerIdentity.storeName') ELSE NULL END,'')),lower(${query}))>0
        )
        ORDER BY o."createdAt" DESC,o."id" DESC LIMIT 21 OFFSET ${offset}
        `:null;
        const where:Prisma.OrderWhereInput={...orderScope(actor),...(status?{status}:{}),...(matches?{id:{in:matches.map(o=>o.id)}}:{})};
        const orders=await tx.order.findMany({where,orderBy:[{createdAt:"desc"},{id:"desc"}],skip:matches?0:offset,take:21,
          select:{id:true,code:true,status:true,totalVnd:true,createdAt:true,recipient:true,phone:true,customerId:true,
            checkout:{select:{snapshotJson:true}},customer:{select:{name:true,storeName:true}}}});
        const page=orders.slice(0,20);
        const newCount=await tx.order.count({where:{...orderScope(actor),status:"NEW"}});
        const phones=await zaloNumbers(tx,page.map(o=>o.customerId));
        return {orders,page,newCount,phones};
      };
      const {orders,page,newCount,phones}=await db.$transaction(loadPage);
      send(res,200,{newCount,orders:page.map(({customerId,checkout,...o})=>({...o,totalVnd:Number(o.totalVnd),
        customerIdentity:listIdentity(checkout),customer:{...o.customer,zalo:phones.get(customerId)??null}})),
        nextOffset:orders.length>20?offset+20:null});
    }else if(detail){
      const orderId=detail[1]!,action=detail[2];
      if(action==="edit"||action==="status"){
        const o=await mutate(db,orderId,actor,action==="edit"?"EDIT":"STATUS",await json(req));
        wakePush();
        send(res,200,{order:orderDetail(o,true)});
      }else if(action==="audit"){
        const b=await json(req);keys(b,["offset"]);const offset=int(b.offset,0,1000000);
        const revisions=await db.$transaction(async tx=>{
          await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
          if(!await tx.order.findFirst({where:{id:orderId,...orderScope(actor)},select:{id:true}}))throw new ApiError(404,"not_found");
          return tx.orderRevision.findMany({where:{orderId},orderBy:[{createdAt:"desc"},{id:"desc"}],skip:offset,take:3,
            include:{actor:{select:{email:true}}}});
        });
        send(res,200,{audit:revisions.slice(0,2).map(x=>({id:x.id,actor:x.actor.email,kind:x.kind,reason:x.reason,
          before:JSON.parse(x.beforeJson),after:JSON.parse(x.afterJson),createdAt:x.createdAt})),nextOffset:revisions.length>2?offset+2:null});
      }else{
        const result=await db.$transaction(async tx=>{
          await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
          const order=await tx.order.findFirst({where:{id:orderId,...orderScope(actor)},include:{...orderInclude,customer:{select:{name:true,storeName:true,code:true}}}});
          if(!order)throw new ApiError(404,"not_found");
          return {order:{...orderDetail(order,true),customer:{...order.customer,zalo:(await zaloNumbers(tx,[order.customerId])).get(order.customerId)??null}}};
        });
        send(res,200,result);
      }
    }
    return true;
  };
}
