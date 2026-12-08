import type {IncomingMessage, ServerResponse} from "node:http";
import type {Prisma, PrismaClient} from "@prisma/client";
import {lineLabel} from "./sale-policy";
import { authenticatedAccount, directSalesReady, type Account } from "./accounts";
import { assertCurrentAdmin, assertNppRunning, customerScope } from "./admin-access";
import { customerPriceAccess, hasPriceAccessSchema, pendingPrice, priceAccessForCustomers, setPriceApproval } from "./price-access";
import {ApiError, NeonAuth, checkOrigin, sessionToken} from "./neon-auth";
import {field, json, keys, optionalField} from "./request-fields";
import {zaloNumbers,deliverySelect,deliveryLinks} from "./customer-contacts";

type Send=(res:ServerResponse,status:number,body:Record<string,unknown>)=>void;
type Tx=Prisma.TransactionClient;
const pageSize=20;
const dayMs=86400000;
const vnOffset=7*3600000;
const periods=["DAY","WEEK","MONTH","QUARTER","YEAR"] as const;
type Period=typeof periods[number];
const dimensions=["TIME","CUSTOMER","PRODUCT","SKU","GROUP","LINE"] as const;
type Dimension=typeof dimensions[number];
const bad=():never=>{throw new ApiError(400,"invalid_field");};
const completed:Prisma.OrderWhereInput={status:"COMPLETED",completedAt:{not:null}};
const decimal=(value:bigint|null|undefined)=>String(value??0n);
const vnDay=(date:Date)=>new Date(date.getTime()+vnOffset).toISOString().slice(0,10);
function offset(v:unknown):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>1000000)return bad();
  return v;
}
function choice<T extends string>(v:unknown, options:readonly T[]):T{
  if(typeof v!=="string"||!options.includes(v as T))return bad();
  return v as T;
}
export function salesWindow(period:Period,date:string){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<"2000-01-01"||date>"2099-12-31")return bad();
  const local=new Date(date+"T00:00:00.000Z");
  if(!Number.isFinite(local.getTime())||local.toISOString().slice(0,10)!==date)return bad();
  const y=local.getUTCFullYear(),m=local.getUTCMonth(),d=local.getUTCDate();
  let start:number,end:number;
  switch(period){
    case "DAY":start=Date.UTC(y,m,d);end=start+dayMs;break;
    case "WEEK":start=local.getTime()-((local.getUTCDay()+6)%7)*dayMs;end=start+7*dayMs;break;
    case "MONTH":start=Date.UTC(y,m,1);end=Date.UTC(y,m+1,1);break;
    case "QUARTER":start=Date.UTC(y,Math.floor(m/3)*3,1);end=Date.UTC(y,Math.floor(m/3)*3+3,1);break;
    case "YEAR":start=Date.UTC(y,0,1);end=Date.UTC(y+1,0,1);break;
  }
  return {from:new Date(start-vnOffset),to:new Date(end-vnOffset)};
}
export function salesRange(from:string,to:string){
  const start=salesWindow("DAY",from).from,end=salesWindow("DAY",to).to;
  if(end.getTime()<=start.getTime()||end.getTime()-start.getTime()>366*dayMs)return bad();
  return {from:start,to:end};
}
function inWindow(window:ReturnType<typeof salesWindow>):Prisma.OrderWhereInput{
  return {status:"COMPLETED",completedAt:{gte:window.from,lt:window.to}};
}
const customerSelect={id:true,code:true,name:true,storeName:true,phone:true,updatedAt:true,assignedStaffId:true,user:{select:{email:true,active:true}}} as const;
const crmCustomer:Prisma.CustomerWhereInput={OR:[{userId:null},{user:{role:"CUSTOMER"}}]};
type Customer=Prisma.CustomerGetPayload<{select:typeof customerSelect}>;
function customerInfo(c:Customer){
  const {user,...rest}=c;
  return {...rest,email:user?.email??null,active:user?.active??null,accountState:user?(user.active?"LINKED":"LOCKED"):"MANUAL"};
}
async function customerStats(tx:Tx,ids:string[],now:Date){
  if(!ids.length)return new Map<string,{lastPurchaseAt:Date|null;monthVnd:string;lifetimeVnd:string;completedOrders:number}>();
  const filter={customerId:{in:ids},...completed};
  const all=await tx.order.groupBy({by:["customerId"],where:filter,_sum:{totalVnd:true},_max:{completedAt:true},_count:{_all:true}});
  const month=await tx.order.groupBy({by:["customerId"],where:{...filter,...inWindow(salesWindow("MONTH",vnDay(now)))},_sum:{totalVnd:true}});
  const months=new Map(month.map(x=>[x.customerId,x._sum.totalVnd]));
  return new Map(all.map(x=>[x.customerId,{lastPurchaseAt:x._max.completedAt,monthVnd:decimal(months.get(x.customerId)),
    lifetimeVnd:decimal(x._sum.totalVnd),completedOrders:x._count._all}]));
}
function statsFor(stats:Awaited<ReturnType<typeof customerStats>>,id:string){
  return stats.get(id)??{lastPurchaseAt:null,monthVnd:"0",lifetimeVnd:"0",completedOrders:0};
}
function staleBefore(now:Date){
  // 30 Vietnamese calendar days, not a device-local or rolling UTC boundary.
  return new Date(salesWindow("DAY",vnDay(now)).from.getTime()-30*dayMs);
}
async function customers(tx:Tx,b:Record<string,unknown>,now:Date,actor:Account){
  keys(b,["query","filter","offset","staffId"]);
  const scope=customerScope(actor);
  if(b.staffId!==undefined){
    if(actor.adminRole!=="OWNER")throw new ApiError(403,"forbidden");
    if(b.staffId!==null&&(typeof b.staffId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(b.staffId)))return bad();
    scope.assignedStaffId=b.staffId as string|null;
  }
  const query=field(b,"query",100,0),skip=offset(b.offset);
  const filter=choice(b.filter,["ALL","STALE","NEVER","PENDING_PRICE","APPROVED_PRICE"] as const);
  const priceReady=await hasPriceAccessSchema(tx);
  if(!priceReady&&filter==="APPROVED_PRICE")return {customers:[],nextOffset:null,staleBefore:staleBefore(now)};
  const ready=await directSalesReady(tx);
  const where:Prisma.CustomerWhereInput={
    AND:[crmCustomer,scope,
      ...(priceReady&&filter==="APPROVED_PRICE"?[{priceAccess:{is:{approved:true}}}]:
        priceReady&&filter==="PENDING_PRICE"?[{OR:[{priceAccess:{is:null}},{priceAccess:{is:{approved:false}}}]}]:[]),
      ...(query?[{OR:[{code:{contains:query}},{name:{contains:query}},{storeName:{contains:query}},
      {phone:{contains:query}},{user:{email:{contains:query.toLowerCase()}}},
      ...(ready?[{activation:{email:{contains:query.toLowerCase()}}}]:[]),
      {addresses:{some:{OR:[{phone:{contains:query}},{recipient:{contains:query}},{address:{contains:query}}]}}}]}]:[])],
    ...(filter==="STALE"?{orders:{some:completed,none:{status:"COMPLETED",completedAt:{gte:staleBefore(now)}}}}:
      filter==="NEVER"?{orders:{none:completed}}:{})
  };
  // Keep the bounded address relation on the original page query rather
  // than reading the same customer IDs again. One lookahead row is discarded.
  const data=await tx.customer.findMany({where,select:{...customerSelect,
    addresses:{orderBy:[{isDefault:"desc"},{id:"asc"}],take:100,select:deliverySelect}},
    orderBy:[{name:"asc"},{id:"asc"}],skip,take:pageSize+1});
  const page=data.slice(0,pageSize);
  if(!page.length)return {customers:[],nextOffset:null,staleBefore:staleBefore(now)};
  const ids=page.map(c=>c.id);
  const stats=await customerStats(tx,ids,now);
  const pending=ready?await tx.customerActivation.findMany({where:{customerId:{in:ids}},select:{customerId:true,email:true,expiresAt:true}}):[];
  const phones=await zaloNumbers(tx,ids);
  const approvals=await priceAccessForCustomers(tx,ids,priceReady);
  return {customers:page.map(({addresses,...c})=>({...customerInfo(c),...(approvals.get(c.id)??pendingPrice),zalo:phones.get(c.id)??null,addresses:deliveryLinks(addresses),...statsFor(stats,c.id),...activationInfo(pending.find(p=>p.customerId===c.id))})),
    nextOffset:data.length>pageSize?skip+pageSize:null,staleBefore:staleBefore(now)};
}
function activationInfo(pending:{email:string;expiresAt:Date}|null|undefined){
  return pending?{accountState:"PENDING",activationEmail:pending.email,activationExpiresAt:pending.expiresAt}:{};
}
async function customerProfile(tx:Tx,id:string,now:Date,actor:Account){
  const c=await tx.customer.findFirst({where:{id,AND:[crmCustomer,customerScope(actor)]},select:{...customerSelect,
    notes:true,invoice:true,addresses:{orderBy:[{isDefault:"desc"},{id:"asc"}],select:deliverySelect,take:100}}});
  if(!c)throw new ApiError(404,"not_found");
  const {notes,invoice,addresses,...basic}=c;
  const stats=await customerStats(tx,[id],now);
  const pending=await directSalesReady(tx)?await tx.customerActivation.findUnique({where:{customerId:id}}):null;
  return {customer:{...customerInfo(basic),...await customerPriceAccess(tx,id),...statsFor(stats,id),...activationInfo(pending),notes,zalo:(await zaloNumbers(tx,[id])).get(id)??null,addresses:deliveryLinks(addresses),
    invoice:invoice?{legalName:invoice.legalName,taxCode:invoice.taxCode,billingAddress:invoice.billingAddress,invoiceEmail:invoice.invoiceEmail}:null}};
}
async function customerHistory(tx:Tx,id:string,kind:"orders"|"skus",b:Record<string,unknown>,actor:Account){
  keys(b,["offset"]);
  const skip=offset(b.offset);
  if(!await tx.customer.findFirst({where:{id,AND:[crmCustomer,customerScope(actor)]},select:{id:true}}))throw new ApiError(404,"not_found");
  if(kind==="orders"){
    const data=await tx.order.findMany({where:{customerId:id},select:{id:true,code:true,status:true,totalVnd:true,createdAt:true,completedAt:true},
      orderBy:[{createdAt:"desc"},{id:"desc"}],skip,take:pageSize+1});
    return {orders:data.slice(0,pageSize).map(o=>({...o,totalVnd:decimal(o.totalVnd)})),nextOffset:data.length>pageSize?skip+pageSize:null};
  }
  // Use immutable line snapshots, not today's prices. Keep label/unit variations
  // visible rather than rewriting historical descriptions when catalog changes.
  const data=await tx.orderItem.groupBy({by:["skuSnapshot","nameSnapshot","unitSnapshot"],
    where:{order:{customerId:id,...completed}},_sum:{quantity:true,lineTotalVnd:true},
    orderBy:[{skuSnapshot:"asc"},{nameSnapshot:"asc"},{unitSnapshot:"asc"}],skip,take:pageSize+1});
  return {skus:data.slice(0,pageSize).map(x=>({sku:x.skuSnapshot,name:x.nameSnapshot,unit:x.unitSnapshot,
    quantity:x._sum.quantity??0,totalVnd:decimal(x._sum.lineTotalVnd)})),nextOffset:data.length>pageSize?skip+pageSize:null};
}
type SalesRow={id:string;label:string;amount:bigint;quantity:number|null;orders:number|null};
function add(rows:Map<string,SalesRow>,id:string,label:string,amount:bigint,quantity:number|null,orders:number|null){
  const prior=rows.get(id);
  if(prior){
    prior.amount+=amount;
    if(quantity!==null)prior.quantity=(prior.quantity??0)+quantity;
    if(orders!==null)prior.orders=(prior.orders??0)+orders;
  }else rows.set(id,{id,label,amount,quantity,orders});
}
async function report(tx:Tx,b:Record<string,unknown>,actor:Account){
  keys(b,["period","date","toDate","dimension","offset","productId","sku","sort","staffId","productLine"]);
  const period=choice(b.period,[...periods,"RANGE"] as const),dimension=choice(b.dimension,dimensions);
  const date=field(b,"date",10,10),skip=offset(b.offset);
  const toDate=period==="RANGE"?field(b,"toDate",10,10):null;
  if(period!=="RANGE"&&b.toDate!==undefined&&b.toDate!==null)return bad();
  const window=toDate?salesRange(date,toDate):salesWindow(period as Period,date),where=inWindow(window);
  if(actor.adminRole==="STAFF"){
    // Former customer identities must never appear in personal sales reports.
    if(dimension==="CUSTOMER"||b.staffId!==undefined)throw new ApiError(403,"forbidden");
    where.salesStaffId=actor.id;
  }else if(b.staffId!==undefined){
    if(b.staffId!==null&&(typeof b.staffId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(b.staffId)))return bad();
    where.salesStaffId=b.staffId as string|null;
  }
  const productId=optionalField(b,"productId",100)??null,sku=optionalField(b,"sku",100)??null;
  if(productId&&!/^[A-Za-z0-9_-]{1,100}$/.test(productId))return bad();
  if(sku&&!/^[A-Za-z0-9._-]{1,100}$/.test(sku))return bad();
  const sort=b.sort===undefined?"DEFAULT":choice(b.sort,["DEFAULT","ASC","DESC"] as const);
  const productLine=b.productLine===undefined?undefined:choice(b.productLine,["NOTEBOOK","STATIONERY","UNKNOWN"] as const);
  const filtered=productId!==null||sku!==null||productLine!==undefined;
  const itemFilter:Prisma.OrderItemWhereInput={...(productId?{productId}:{}),...(sku?{skuSnapshot:sku}:{}),
    ...(productLine===undefined?{}:{productLineSnapshot:productLine==="UNKNOWN"?null:productLine})};
  const itemWhere:Prisma.OrderItemWhereInput={...itemFilter,order:where};
  const orderWhere:Prisma.OrderWhereInput=filtered?{...where,items:{some:itemFilter}}:where;
  const orderTotal=await tx.order.aggregate({where:orderWhere,_sum:{totalVnd:true},_count:{_all:true}});
  const lineTotal=await tx.orderItem.aggregate({where:itemWhere,_sum:{lineTotalVnd:true,quantity:true}});
  const lines=lineTotal._sum.lineTotalVnd??0n;
  // For product filters, only matching historical lines count, not the full mixed order.
  // Independently group by order ID for reconciliation and time/customer attribution.
  const perOrder=filtered?await tx.orderItem.groupBy({by:["orderId"],where:itemWhere,_sum:{lineTotalVnd:true,quantity:true}}):[];
  const total=filtered?perOrder.reduce((sum,x)=>sum+(x._sum.lineTotalVnd??0n),0n):orderTotal._sum.totalVnd??0n;
  const grouped=new Map<string,SalesRow>();
  const monthly=period==="QUARTER"||period==="YEAR";
  // Only matching completed orders create buckets, including zero-price
  // orders. Empty days/months must not consume pagination slots.
  if(filtered&&(dimension==="TIME"||dimension==="CUSTOMER")){
    for(let i=0;i<perOrder.length;i+=100){
      const chunk=perOrder.slice(i,i+100);
      const orders=await tx.order.findMany({where:{id:{in:chunk.map(x=>x.orderId)},...where},
        select:{id:true,completedAt:true,customerId:true,customer:{select:{name:true,storeName:true,code:true}}}});
      const map=new Map(orders.map(x=>[x.id,x]));
      for(const x of chunk){
        const o=map.get(x.orderId);if(!o?.completedAt)continue;
        const label=dimension==="TIME"?vnDay(o.completedAt).slice(0,monthly?7:10):
          [o.customer.storeName||o.customer.name,o.customer.code].filter(Boolean).join(" · ");
        add(grouped,dimension==="TIME"?label:o.customerId,label,x._sum.lineTotalVnd??0n,x._sum.quantity??0,1);
      }
    }
  }else if(dimension==="TIME"){
    const buckets=await tx.order.groupBy({by:["completedAt"],where,_sum:{totalVnd:true},_count:{_all:true}});
    for(const x of buckets){
      if(!x.completedAt)continue;
      const label=vnDay(x.completedAt).slice(0,monthly?7:10);
      add(grouped,label,label,x._sum.totalVnd??0n,null,x._count._all);
    }
  }else if(dimension==="CUSTOMER"){
    const groups=await tx.order.groupBy({by:["customerId"],where,_sum:{totalVnd:true},_count:{_all:true}});
    for(let i=0;i<groups.length;i+=100){
      const chunk=groups.slice(i,i+100);
      const data=await tx.customer.findMany({where:{id:{in:chunk.map(x=>x.customerId)}},select:{id:true,code:true,name:true,storeName:true}});
      const map=new Map(data.map(x=>[x.id,x]));
      for(const x of chunk){
        const c=map.get(x.customerId);
        add(grouped,x.customerId,c?[c.storeName||c.name,c.code].filter(Boolean).join(" · "):"Khách hàng không xác định",
          x._sum.totalVnd??0n,null,x._count._all);
      }
    }
  }else if(dimension==="LINE"){
    const groups=await tx.orderItem.groupBy({by:["productLineSnapshot"],where:itemWhere,_sum:{lineTotalVnd:true,quantity:true}});
    for(const x of groups)add(grouped,x.productLineSnapshot??"UNKNOWN",lineLabel(x.productLineSnapshot),x._sum.lineTotalVnd??0n,x._sum.quantity??0,null);
  }else{
    const groups=await tx.orderItem.groupBy({by:["productId","skuSnapshot","nameSnapshot"],where:itemWhere,_sum:{lineTotalVnd:true,quantity:true},
      orderBy:[{skuSnapshot:"asc"},{nameSnapshot:"asc"},{productId:"asc"}]});
    const ids=[...new Set(groups.flatMap(x=>x.productId?[x.productId]:[]))];
    const products=new Map<string,{id:string;sku:string;name:string;group:{id:string;name:string}}>();
    for(let i=0;i<ids.length;i+=100){
      const data=await tx.product.findMany({where:{id:{in:ids.slice(i,i+100)}},
        select:{id:true,sku:true,name:true,group:{select:{id:true,name:true}}}});
      for(const p of data)products.set(p.id,p);
    }
    for(const x of groups){
      const p=x.productId?products.get(x.productId):undefined;
      const savedSku=x.skuSnapshot,amount=x._sum.lineTotalVnd??0n,quantity=x._sum.quantity??0;
      if(dimension==="GROUP")add(grouped,p?.group.id??"unknown",p?.group.name??"Không xác định danh mục",amount,quantity,null);
      else if(dimension==="PRODUCT")add(grouped,p?.id??"sku:"+savedSku,p?p.name+" · "+p.sku:"SKU "+savedSku+" (không xác định SP)",amount,quantity,null);
      else add(grouped,savedSku,savedSku+" · "+x.nameSnapshot+(p&&savedSku!==p.sku?" (phân loại)":""),amount,quantity,null);
    }
  }
  const all=[...grouped.values()];
  all.sort((a,b)=>dimension==="TIME"&&sort==="DEFAULT"?a.id.localeCompare(b.id):
    a.amount===b.amount?a.id.localeCompare(b.id):(a.amount>b.amount?-1:1)*(sort==="ASC"?-1:1));
  const groupedTotal=all.reduce((sum,x)=>sum+x.amount,0n);
  return {period,dimension,date,toDate,productId,sku,...(productLine?{productLine}:{}),sort,filtered,from:window.from,to:window.to,timezone:"Asia/Ho_Chi_Minh",
    totalVnd:decimal(total),lineTotalVnd:decimal(lines),groupedTotalVnd:decimal(groupedTotal),
    reconciled:total===lines&&total===groupedTotal&&(!filtered||perOrder.length===orderTotal._count._all),
    completedOrders:orderTotal._count._all,quantity:lineTotal._sum.quantity??0,
    rows:all.slice(skip,skip+pageSize).map(({amount,...x})=>({...x,totalVnd:decimal(amount)})),
    nextOffset:all.length>skip+pageSize?skip+pageSize:null};
}
export function crmRoutes(db:PrismaClient,neon:NeonAuth){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const list=route==="/api/v1/admin/customers/search";
    const sales=route==="/api/v1/admin/reports/sales";
    const match=/^\/api\/v1\/admin\/customers\/([A-Za-z0-9_-]{1,100})(?:\/(orders|skus|price-access))?$/.exec(route);
    if(!list&&!sales&&!match)return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);if(!token)throw new ApiError(401,"unauthorized");
    const actor=await authenticatedAccount(db, neon, token, req, res, "ADMIN_CHANNEL");
    const method=list||sales||match?.[2]?"POST":"GET";
    if(req.method!==method){res.setHeader("Allow",method);throw new ApiError(405,"method_not_allowed");}
    const b=method==="POST"?await json(req):{};
    const now=new Date();
    const result=await db.$transaction(async tx=>{
      await assertNppRunning(tx);await assertCurrentAdmin(tx,actor);
      if(list)return customers(tx,b,now,actor);
      if(sales)return report(tx,b,actor);
      const id=match![1]!,kind=match![2];
      if(kind==="price-access"){
        if(actor.adminRole!=="OWNER")throw new ApiError(403,"forbidden");
        keys(b,["approved","revision"]);
        const revision=b.revision;
        if(typeof b.approved!=="boolean"||typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<0||revision>2147483646)
          throw new ApiError(400,"invalid_field");
        await setPriceApproval(tx,id,actor.id,b.approved,revision);
        return customerProfile(tx,id,now,actor);
      }
      return kind==="orders"||kind==="skus"?customerHistory(tx,id,kind,b,actor):customerProfile(tx,id,now,actor);
    },{timeout:15000});
    send(res,200,result);
    return true;
  };
}
