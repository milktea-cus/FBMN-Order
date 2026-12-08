import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OrderStatusHistory, Prisma, PrismaClient, ProductLine } from "@prisma/client";
import { authenticatedAccount } from "./accounts";
import { customerPriceAccess, priceProjection, requireCustomerPrice, requirePriceApproval, supportsHiddenPrices } from "./price-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { json, keys, optionalField } from "./request-fields";
import { notifyNewOrder } from "./notification-routes";
import { withOrderCode } from "./order-code";
import {loadPackLinks,packAvailable} from "./product-packs";
import {retailAllowed} from "./sale-policy";

type Send = (res: ServerResponse, status: number, data: Record<string, unknown>) => void;
type Tx = Prisma.TransactionClient;
type Ref = {productId:string; variantId:string|null; quantity:number};
export type Line = Ref & {sku:string; name:string; variantName:string; unit:string; unitPriceVnd:number; available:boolean; productLine?:ProductLine; unitsPerCarton?:number};
type Cart = {version:string|null; lines:Line[]};
const maxLines = 40;
const maxQuantity = 999;
const idPattern = /^[A-Za-z0-9_-]{1,100}$/;
const versionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key = (r:Ref) => JSON.stringify([r.productId,r.variantId]);
const bad = (code="invalid_field"):never => { throw new ApiError(400,code); };
function object(v:unknown):Record<string,unknown> {
  if (!v || typeof v!=="object" || Array.isArray(v)) return bad();
  return v as Record<string,unknown>;
}
function identifier(v:unknown):string {
  if(typeof v!=="string" || !idPattern.test(v)) return bad();
  return v;
}
function version(v:unknown):string|null {
  if(v===null) return null;
  if(typeof v!=="string" || !versionPattern.test(v)) return bad();
  return v;
}
function parseRefs(v:unknown):Ref[] {
  if(!Array.isArray(v) || v.length>maxLines) return bad("cart_limit");
  const result=v.map(raw=>{
    const b=object(raw);
    keys(b,["productId","variantId","quantity"]);
    const quantity=b.quantity;
    if(typeof quantity!=="number" || !Number.isInteger(quantity) || quantity<1 || quantity>maxQuantity) return bad();
    return {productId:identifier(b.productId),variantId:b.variantId===null?null:identifier(b.variantId),quantity};
  });
  if(new Set(result.map(key)).size!==result.length) return bad("duplicate_cart_item");
  return result;
}
function total(lines:Line[]):number {
  const amount=lines.reduce((sum,l)=>sum+(l.available?BigInt(l.unitPriceVnd)*BigInt(l.quantity):0n),0n);
  if(amount>BigInt(Number.MAX_SAFE_INTEGER)) return bad("cart_limit");
  return Number(amount);
}
function present(cart:Cart) { return {...cart,totalVnd:total(cart.lines)}; }
async function readCart(tx:Tx,customerId:string):Promise<Cart> {
  const cart=await tx.customerCart.findUnique({where:{customerId}});
  return cart?{version:cart.version,lines:JSON.parse(cart.linesJson) as Line[]}:{version:null,lines:[]};
}
async function saveCart(tx:Tx,customerId:string,previous:Cart,lines:Line[]):Promise<Cart> {
  if(lines.length>maxLines) return bad("cart_limit");
  total(lines);
  const next={version:randomUUID(),linesJson:JSON.stringify(lines)};
  if(previous.version===null) await tx.customerCart.create({data:{customerId,...next}});
  else {
    const changed=await tx.customerCart.updateMany({where:{customerId,version:previous.version},data:next});
    if(changed.count!==1) return bad("cart_changed");
  }
  return {version:next.version,lines};
}
export async function quote(tx:Tx,refs:Ref[],prior:Line[]=[]):Promise<Line[]> {
  const products=await tx.product.findMany({where:{id:{in:[...new Set(refs.map(r=>r.productId))]}},
    include:{group:true,variants:true}});
  // BB-02 moves audited standalone SKUs into existing variant families.
  // Only a missing standalone ID can resolve through the reserved, immutable
  // migration variant ID. Never reinterpret an existing product or a supplied
  // variant ID. This also covers cached native and offline PWA draft lines.
  const missing=[...new Set(refs.filter(r=>r.variantId===null&&!products.some(p=>p.id===r.productId)).map(r=>r.productId))];
  const aliases=new Map<string,{productId:string;variantId:string}>();
  if(missing.length){
    const matches=await tx.productVariant.findMany({
      where:{id:{in:missing.map(id=>"td-bbv-"+id)},productId:{startsWith:"td-bbp-"}},
      include:{product:{include:{group:true,variants:true}}},
    });
    for(const v of matches){
      const legacy=v.id.slice("td-bbv-".length);
      aliases.set(legacy,{productId:v.productId,variantId:v.id});
      if(!products.some(p=>p.id===v.productId))products.push(v.product);
    }
  }
  const normalized=refs.map(ref=>ref.variantId===null&&aliases.has(ref.productId)?{...ref,...aliases.get(ref.productId)!}:ref);
  // Do not silently double-charge when a stale and current ID refer to one SKU.
  // product_unavailable is an explicit non-commit result understood by offline drafts.
  if(new Set(normalized.map(key)).size!==normalized.length)return bad("product_unavailable");
  const packs=await loadPackLinks(tx,products.map(p=>p.id));
  return normalized.map((ref,index)=>{
    const pack=packs.get(ref.productId);
    const p=products.find(x=>x.id===ref.productId);
    const v=p?.variants.find(x=>x.id===ref.variantId);
    const price=v?.priceVnd??p?.priceVnd;
    if(!p?.active || !p.group.active || (p.variants.length>0?!v?.active:ref.variantId!==null) ||
        price===undefined || (pack?!packAvailable(pack):!retailAllowed(p,price))){
      const old=prior.find(x=>key(x)===key(ref)||key(x)===key(refs[index]!));
      if(!old) return bad("product_unavailable");
      return {...old,quantity:ref.quantity,available:false};
    }
    return {...ref,sku:v?.sku??p.sku,name:p.name,variantName:v?[v.value1,v.value2].filter(Boolean).join(" · "):"",
      unit:p.unit,unitPriceVnd:Number(price),available:true,
      ...(p.group.line?{productLine:p.group.line}:{}),...(pack?{unitsPerCarton:pack.unitsPerCarton}:{})};
  });
}
function checkVersion(cart:Cart,expected:string|null) {
  if(cart.version!==expected) bad("cart_changed");
}
const progressSize=30;
const progressSort=[{createdAt:"desc" as const},{id:"desc" as const}];
export const orderInclude={items:{orderBy:{id:"asc"}},checkout:true,history:{orderBy:progressSort,take:progressSize+1}} satisfies Prisma.OrderInclude;
type FullOrder=Prisma.OrderGetPayload<{include:typeof orderInclude}>;
export type OrderCustomerIdentity={name:string;storeName:string|null};
export type Snapshot={source?:"ADMIN";customerIdentity?:OrderCustomerIdentity;addressLabel:string;latitude:number|null;longitude:number|null;invoice:Record<string,string|null>|null;lines:Line[]};
export function snapshot(order:{checkout:{snapshotJson:string}|null}):Snapshot|null {
  return order.checkout?JSON.parse(order.checkout.snapshotJson) as Snapshot:null;
}
function orderSummary(o:{id:string;code:string;status:string;totalVnd:bigint;createdAt:Date}) {
  return {id:o.id,code:o.code,status:o.status,totalVnd:Number(o.totalVnd),createdAt:o.createdAt.toISOString()};
}
function progressPage(history:OrderStatusHistory[]) {
  const page=history.slice(0,progressSize);
  return {progress:page.map(h=>({id:h.id,status:h.toStatus,previous:h.fromStatus,
    note:h.toStatus==="CANCELLED"?h.note:null,createdAt:h.createdAt.toISOString()})),
    progressNextCursor:history.length>progressSize?page.at(-1)!.id:null};
}
export function orderDetail(o:FullOrder,includeCustomerIdentity=false) {
  const s=snapshot(o);
  return {...orderSummary(o),revision:o.updatedAt.toISOString(),recipient:o.recipient,phone:o.phone,address:o.addressSnapshot,notes:o.notes,
    ...progressPage(o.history),
    source:s?.source??"CUSTOMER",...(includeCustomerIdentity?{customerIdentity:s?.customerIdentity??null}:{}),invoice:s?.invoice??null,latitude:s?.latitude??null,longitude:s?.longitude??null,
    items:o.items.map(i=>({id:i.id,productId:i.productId,
      variantId:s?.lines.find(l=>l.productId===i.productId&&l.sku===i.skuSnapshot)?.variantId??null,
      sku:i.skuSnapshot,name:i.nameSnapshot,unit:i.unitSnapshot,quantity:i.quantity,
       ...(i.productLineSnapshot?{productLine:i.productLineSnapshot}:{}),...(i.unitsPerCartonSnapshot!==null?{unitsPerCarton:i.unitsPerCartonSnapshot}:{}),
      unitPriceVnd:Number(i.unitPriceVnd),lineTotalVnd:Number(i.lineTotalVnd)}))};
}
async function existing(tx:Tx,customerId:string,idempotencyKey:string,hash:string) {
  const o=await tx.order.findUnique({where:{customerId_idempotencyKey:{customerId,idempotencyKey}},include:orderInclude});
  if(o && o.checkout?.requestHash!==hash) bad("order_conflict");
  return o;
}
async function checkout(db:PrismaClient,customerId:string,userId:string,b:Record<string,unknown>) {
  keys(b,["version","addressId","invoice","notes"]);
  const revision=version(b.version);
  if(revision===null) return bad("cart_empty");
  const addressId=identifier(b.addressId);
  if(typeof b.invoice!=="boolean") return bad();
  const wantsInvoice=b.invoice;
  const notes=optionalField(b,"notes",1000)??null;
  const hash=createHash("sha256").update(JSON.stringify([addressId,wantsInvoice,notes])).digest("hex");
  return withOrderCode(code => db.$transaction(async tx=>{
      // A committed, exact replay returns only the customer's historical receipt.
      // Approval is required before quoting or writing any new order.
      const previous=await existing(tx,customerId,revision,hash);
      if(previous) return previous;
      await requireCustomerPrice(tx,customerId);
      const cart=await readCart(tx,customerId);
      checkVersion(cart,revision);
      if(!cart.lines.length) return bad("cart_empty");
      const lines=await quote(tx,cart.lines.map(({productId,variantId,quantity})=>({productId,variantId,quantity})),cart.lines);
      if(lines.some(l=>!l.available)) return bad("product_unavailable");
      if(lines.some((l,i)=>l.unitPriceVnd!==cart.lines[i]?.unitPriceVnd || l.sku!==cart.lines[i]?.sku || l.unit!==cart.lines[i]?.unit || l.unitsPerCarton!==cart.lines[i]?.unitsPerCarton || l.productLine!==cart.lines[i]?.productLine))
        return bad("order_price_changed");
      const address=await tx.customerAddress.findFirst({where:{id:addressId,customerId},include:{location:true}});
      if(!address) return bad("address_required");
      const bill=wantsInvoice?await tx.customerInvoice.findUnique({where:{customerId}}):null;
      if(wantsInvoice&&(!bill?.legalName||!bill.billingAddress)) return bad("invoice_required");
      const invoice=bill?{legalName:bill.legalName,taxCode:bill.taxCode,billingAddress:bill.billingAddress,invoiceEmail:bill.invoiceEmail}:null;
      const customerIdentity=await tx.customer.findUniqueOrThrow({where:{id:customerId},select:{name:true,storeName:true,assignedStaffId:true}});
      const details:Snapshot={customerIdentity:{name:customerIdentity.name,storeName:customerIdentity.storeName},addressLabel:address.label,latitude:address.location?.latitude??null,
        longitude:address.location?.longitude??null,invoice,lines};
      const o=await tx.order.create({data:{customerId,code,idempotencyKey:revision,salesStaffId:customerIdentity.assignedStaffId,
        totalVnd:BigInt(total(lines)),recipient:address.recipient,phone:address.phone,addressSnapshot:address.address,notes,
        items:{create:lines.map(l=>({productId:l.productId,skuSnapshot:l.sku,
          nameSnapshot:l.variantName?l.name+" · "+l.variantName:l.name,unitSnapshot:l.unit,quantity:l.quantity,
           productLineSnapshot:l.productLine??null,unitsPerCartonSnapshot:l.unitsPerCarton??null,
          unitPriceVnd:BigInt(l.unitPriceVnd),lineTotalVnd:BigInt(l.unitPriceVnd)*BigInt(l.quantity)}))},
        checkout:{create:{requestHash:hash,snapshotJson:JSON.stringify(details)}},
        history:{create:{actorId:userId,toStatus:"NEW",createdAt:new Date()}}},include:orderInclude});
      await saveCart(tx,customerId,cart,[]);
      await notifyNewOrder(tx,o.id);
      return o;
    }), () => existing(db,customerId,revision,hash));
}
// Purchased SKUs are grouped across completed orders only, scoped to the
// authenticated customer. Re-add is an ordinary cart operation at today's price.
async function purchasedProducts(db:PrismaClient,customerId:string,offset:number) {
  return db.$transaction(async tx=>{
    const page=await tx.orderItem.groupBy({by:["productId","skuSnapshot"],
      where:{order:{customerId,status:"COMPLETED",completedAt:{not:null}}},
      _sum:{quantity:true},_max:{nameSnapshot:true,unitSnapshot:true},
      orderBy:[{skuSnapshot:"asc"},{productId:"asc"}],skip:offset,take:31});
    const ids=[...new Set(page.flatMap(v=>v.productId?[v.productId]:[]))];
    const products=await tx.product.findMany({where:{id:{in:ids}},include:{group:true,variants:true}});
    const packs=await loadPackLinks(tx,ids);
    return {products:page.slice(0,30).map(v=>{
      const p=products.find(p=>p.id===v.productId);
      const variants=p?.variants.filter(x=>x.sku===v.skuSnapshot)??[];
      const variant=variants.length===1?variants[0]:undefined;
      const exact=!!p&&(p.variants.length?!!variant:p.sku===v.skuSnapshot);
      const price=variant?.priceVnd??p?.priceVnd;
      const pack=v.productId?packs.get(v.productId):undefined;
      const available=exact&&!!p?.active&&p.group.active&&
        (p.variants.length===0||!!variant?.active)&&price!==undefined&&(pack?packAvailable(pack):retailAllowed(p,price));
      return {productId:v.productId,variantId:variant?.id??null,sku:v.skuSnapshot,
        name:exact?p!.name:v._max.nameSnapshot,unit:exact?p!.unit:v._max.unitSnapshot,
        variantName:variant?[variant.value1,variant.value2].filter(Boolean).join(" · "):"",
        quantity:v._sum.quantity??0,available,priceVnd:available?Number(price):null};
    }),nextOffset:page.length>30?offset+30:null};
  });
}
export function orderingRoutes(db:PrismaClient,neon:NeonAuth,wakePush:()=>void=()=>{}) {
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const route=req.url?.split("?")[0]??"";
    const detail=/^\/api\/v1\/me\/orders\/([A-Za-z0-9_-]{1,100})(?:\/(reorder|progress))?$/.exec(route);
    const cartRoute=route==="/api/v1/me/cart";
    const checkoutRoute=route==="/api/v1/me/cart/checkout";
    const searchRoute=route==="/api/v1/me/orders/search";
    const listRoute=route==="/api/v1/me/orders";
    const purchasedRoute=route==="/api/v1/me/orders/purchased-products";
    if(!cartRoute&&!checkoutRoute&&!searchRoute&&!listRoute&&!detail&&!purchasedRoute) return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token) throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db, neon, token, req, res, "CUSTOMER");
    const customer=await db.customer.findUnique({where:{userId:user.id},select:{id:true}});
    if(!customer) throw new ApiError(403,"account_unavailable");
    const customerId=customer.id;
    const method=req.method??"";
    const allowed=cartRoute?["GET","PUT"]:checkoutRoute||searchRoute||purchasedRoute||detail?.[2]?["POST"]:["GET"];
    if(!allowed.includes(method)){res.setHeader("Allow",allowed.join(", "));throw new ApiError(405,"method_not_allowed");}
    if(cartRoute){
      if(method==="GET"){
        const data=await db.$transaction(async tx=>{
          const access=await requireCustomerPrice(tx,customerId);
          return {cart:present(await readCart(tx,customerId)),...access};
        });
        send(res,200,data);
      }
      else {
        const b=await json(req);keys(b,["version","items"]);
        const expected=version(b.version),refs=parseRefs(b.items);
        const result=await db.$transaction(async tx=>{
          const access=await requireCustomerPrice(tx,customerId);
          const previous=await readCart(tx,customerId);checkVersion(previous,expected);
          const lines=await quote(tx,refs,previous.lines);
          return {cart:present(await saveCart(tx,customerId,previous,lines)),...access};
        });
        send(res,200,result);
      }
    } else if(checkoutRoute){
      const order=await checkout(db,customerId,user.id,await json(req));
      wakePush(); // checkout returned only after commit (or a committed replay).
      send(res,200,{order:orderDetail(order)});
    } else if(purchasedRoute){
      const b=await json(req);keys(b,["offset"]);
      if(typeof b.offset!=="number"||!Number.isSafeInteger(b.offset)||b.offset<0||b.offset>1000000) return bad();
      const access=await customerPriceAccess(db,customerId);
      if(!supportsHiddenPrices(req))requirePriceApproval(access);
      send(res,200,priceProjection(await purchasedProducts(db,customerId,b.offset),access));
    } else if(searchRoute||listRoute){
      let offset=0;
      let delivering=false;
      if(searchRoute){const b=await json(req);keys(b,["offset","status"]);
        if(typeof b.offset!=="number"||!Number.isSafeInteger(b.offset)||b.offset<0||b.offset>1000000) return bad();
        if(b.status!==undefined&&b.status!=="DELIVERING") return bad();
        delivering=b.status==="DELIVERING";
        offset=b.offset;
      }
      const orders=await db.order.findMany({where:{customerId,...(delivering?{status:"DELIVERING" as const}:{})},orderBy:[{createdAt:"desc"},{id:"desc"}],skip:offset,take:21,
        select:{id:true,code:true,status:true,totalVnd:true,createdAt:true}});
      send(res,200,{orders:orders.slice(0,20).map(orderSummary),nextOffset:orders.length>20?offset+20:null});
    } else if(detail){
      const id=detail[1]!;
      if(!detail[2]){
        const o=await db.order.findFirst({where:{id,customerId},include:orderInclude});
        if(!o) throw new ApiError(404,"not_found");
        send(res,200,{order:orderDetail(o)});
      } else if(detail[2]==="progress") {
        const b=await json(req);keys(b,["cursor"]);const cursor=identifier(b.cursor);
        const owned=await db.order.findFirst({where:{id,customerId},select:{id:true}});
        if(!owned)throw new ApiError(404,"not_found");
        const anchor=await db.orderStatusHistory.findFirst({where:{id:cursor,orderId:id},select:{id:true}});
        if(!anchor)return bad("invalid_field");
        const page=await db.orderStatusHistory.findMany({where:{orderId:id},orderBy:progressSort,
          cursor:{id:anchor.id},skip:1,take:progressSize+1});
        send(res,200,progressPage(page));
      } else {
        const b=await json(req);keys(b,["version"]);const expected=version(b.version);
        const result=await db.$transaction(async tx=>{
          const access=await requireCustomerPrice(tx,customerId);
          const o=await tx.order.findFirst({where:{id,customerId},include:orderInclude});
          if(!o) throw new ApiError(404,"not_found");
          const previous=await readCart(tx,customerId);checkVersion(previous,expected);
          const refs:Ref[]=previous.lines.map(({productId,variantId,quantity})=>({productId,variantId,quantity}));
          const skipped:string[]=[];
          const old=snapshot(o)?.lines??[];
          for(const item of o.items){
            const original=old.find(l=>l.productId===item.productId&&l.sku===item.skuSnapshot);
            if(!item.productId || !original){skipped.push(item.nameSnapshot);continue;}
            const ref:Ref={productId:item.productId,variantId:original.variantId,quantity:item.quantity};
            try {
              const [line]=await quote(tx,[ref]);
              if(!line||line.sku!==item.skuSnapshot||line.unit!==item.unitSnapshot||
                 (item.unitsPerCartonSnapshot!==null&&line.unitsPerCarton!==item.unitsPerCartonSnapshot)){skipped.push(item.nameSnapshot);continue;}
            } catch(error){if(error instanceof ApiError&&error.code==="product_unavailable"){skipped.push(item.nameSnapshot);continue;}throw error;}
            const match=refs.find(l=>key(l)===key(ref));
            if(ref.quantity>maxQuantity || (match?match.quantity+ref.quantity>maxQuantity:refs.length>=maxLines)){
              skipped.push(item.nameSnapshot);continue;
            }
            if(match) match.quantity+=ref.quantity;else refs.push(ref);
          }
          const lines=await quote(tx,refs,previous.lines);
          return {cart:present(await saveCart(tx,customerId,previous,lines)),skipped,...access};
        });
        send(res,200,result);
      }
    }
    return true;
  };
}
