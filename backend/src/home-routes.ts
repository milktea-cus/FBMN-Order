import type { IncomingMessage, ServerResponse } from "node:http";
import type { PrismaClient } from "@prisma/client";
import { authenticatedAccount, type Account } from "./accounts";
import { assertCurrentAdmin, assertNppRunning, requireOwner } from "./admin-access";
import { priceProjection, supportsHiddenPrices, userPriceAccess } from "./price-access";
import { ApiError, NeonAuth, checkOrigin, sessionToken } from "./neon-auth";
import { json, keys } from "./request-fields";
import { presentSummary, summarySelect, retailVisible, withCatalogPacks, verifyImages, groupSelect } from "./catalog-routes";
import {catalogPacks,hasPackSchema} from "./product-packs";
import {unitPriceVisibility} from "./catalog-unit-price";
import {withCategoryIcons} from "./category-icons";
import { activeAt, catalogIds, emptyHome, enabledBlock, homeId, homeImages, homeInteger, parseHome, visibleAction, type HomeContent } from "./home-content";

type Send=(res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
const ADMIN="/api/v1/admin/settings/home";
const CUSTOMER="/api/v1/me/home";
const HOME="home";
const TTL=15000;
const MAX_BODY=512*1024;
type Group={id:string,name:string,active:boolean,sortOrder:number,iconKey:string|null,line:string|null};
type Snapshot={content:HomeContent,revision:number|null,products:ReturnType<typeof presentSummary>[],categories:Group[]};
type Options={now?:()=>number,verify?:typeof verifyImages};
const conflict=():never=>{throw new ApiError(409,"home_revision_conflict");};
function stored(raw:string):HomeContent{
  try{return parseHome(JSON.parse(raw));}
  catch{throw new Error("Invalid stored home configuration");}
}

export function homeRoutes(db:PrismaClient,neon:NeonAuth,options:Options={}){
  const clock=options.now??Date.now;
  const verify=options.verify??verifyImages;
  let generation=0;
  let cache:{value:Snapshot,expires:number}|undefined;
  let flight:{generation:number,promise:Promise<Snapshot>}|undefined;
  function invalidate(){
    generation++;
    cache=undefined;
    flight=undefined;
  }
  async function load():Promise<Snapshot>{
    return db.$transaction(async tx=>{
    const row=await tx.homeContent.findUnique({where:{id:HOME},select:{publishedJson:true,publishedRevision:true}});
    if(!row?.publishedJson)return {content:emptyHome(),revision:null,products:[],categories:[]};
    const content=stored(row.publishedJson),ids=catalogIds(content);
    const schema=await hasPackSchema(tx);
    const [products,categories]=await Promise.all([
      ids.products.length?tx.product.findMany({where:{AND:[retailVisible(schema),{id:{in:ids.products}}]},select:summarySelect}):[],
      ids.categories.length?tx.productGroup.findMany({where:{id:{in:ids.categories},active:true},
        select:groupSelect}):[],
    ]);
    const packs=await catalogPacks(tx,products.map(p=>p.id),schema);
    const unitVisibility=await unitPriceVisibility(tx,products.map(p=>p.id));
    // The home payload only needs prices by selling unit; avoid multiplying
    // its bounded payload by every variant/pack identity.
    const summaries=products.flatMap(p=>{
      const summary=withCatalogPacks(presentSummary(p,false,unitVisibility.get(p.id)??false),packs);
      if(!summary.sellableAvailable)return [];
      const packPrices:Record<string,{min:number,max:number}>={};
      for(const pack of summary.packs??[]){
        const old=packPrices[pack.unit];
        packPrices[pack.unit]={min:Math.min(old?.min??pack.priceVnd,pack.priceVnd),
          max:Math.max(old?.max??pack.priceVnd,pack.priceVnd)};
      }
      const {packs:_packs,...base}=summary;
      return [{...base,...(Object.keys(packPrices).length?{packPrices}:{})}];
    });
    return {content,revision:row.publishedRevision,products:summaries,categories:await withCategoryIcons(tx,categories)};
    });
  }
  // Only shared published content/catalog is cached; never an account, token or
  // dismissal. Generation checks prevent a pre-write in-flight read repopulating cache.
  async function snapshot():Promise<Snapshot>{
    if(cache&&cache.expires>clock())return cache.value;
    const g=generation;
    if(!flight||flight.generation!==g)flight={generation:g,promise:load()};
    const current=flight;
    try{
      const value=await current.promise;
      if(g!==generation)return snapshot();
      if(!cache||cache.expires<=clock())cache={value,expires:clock()+TTL};
      return value;
    }finally{if(flight===current)flight=undefined;}
  }
  async function state(){
    const row=await db.homeContent.findUnique({where:{id:HOME}});
    return row?{revision:row.revision,draft:stored(row.draftJson),
      published:row.publishedJson?stored(row.publishedJson):null,publishedRevision:row.publishedRevision}:
      {revision:0,draft:emptyHome(),published:null,publishedRevision:null};
  }
  async function saveDraft(revision:number,content:HomeContent,legacy:boolean,actor:Account){
    return db.$transaction(async tx=>{
      await assertNppRunning(tx);await requireOwner(tx,actor.id);await assertCurrentAdmin(tx,actor);
    // An older Admin APK does not send the new interval. Preserve the prior
    // draft's value under the same optimistic revision instead of resetting it.
    if(legacy&&revision>0){
      const row=await tx.homeContent.findUnique({where:{id:HOME}});
      if(!row||row.revision!==revision)return conflict();
      content={...content,popupSlideSeconds:stored(row.draftJson).popupSlideSeconds};
    }
    const draftJson=JSON.stringify(content);
    if(revision===0){
      try{await tx.homeContent.create({data:{id:HOME,revision:1,draftJson}});}
      catch(e){
        if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")return conflict();
        throw e;
      }
    }else{
      const updated=await tx.homeContent.updateMany({where:{id:HOME,revision},data:{revision:{increment:1},draftJson}});
      if(updated.count!==1)return conflict();
    }
    return {revision:revision+1,draft:content};
    });
  }
  async function publish(revision:number,clear:boolean,actor:Account){
    const row=await db.homeContent.findUnique({where:{id:HOME}});
    if(!row||row.revision!==revision)return conflict();
    if(!clear){
      const content=stored(row.draftJson),ids=catalogIds(content);
      const images=homeImages(content);
      if(images.length>100)throw new ApiError(400,"too_many_home_images");
      const schema=await hasPackSchema(db);
      const [products,categories]=await Promise.all([
        ids.products.length?db.product.count({where:{id:{in:ids.products},...(schema?{cartonPack:{is:null}}:{})}}):0,
        ids.categories.length?db.productGroup.count({where:{id:{in:ids.categories}}}):0,
        verify(images),
      ]);
      if(products!==ids.products.length||categories!==ids.categories.length)
        throw new ApiError(400,"invalid_home_catalog_reference");
    }
    const next=revision+1;
    // HEAD verification can take time. Recheck the live business/Owner
    // permission inside the same transaction as the revision-fenced write.
    await db.$transaction(async tx=>{
      await assertNppRunning(tx);await requireOwner(tx,actor.id);await assertCurrentAdmin(tx,actor);
      const updated=await tx.homeContent.updateMany({where:{id:HOME,revision},data:{revision:next,
        publishedJson:clear?null:row.draftJson,publishedRevision:clear?null:next}});
      if(updated.count!==1)return conflict();
    });
    invalidate();
    return {revision:next,publishedRevision:clear?null:next,published:clear?null:stored(row.draftJson)};
  }
  async function customerHome(userId:string){
    const shared=await snapshot(),content=shared.content;
    const now=clock();
    const candidates=enabledBlock(content,"popup")?content.popups.filter(p=>activeAt(p,now)):[];
    const dismissals=candidates.length?await db.homePopupDismissal.findMany({
      where:{userId,campaignId:{in:candidates.map(p=>p.id)}},select:{campaignId:true,dismissedAt:true},
    }):[];
    const finalNow=clock();
    const dismissed=new Map(dismissals.map(x=>[x.campaignId,x.dismissedAt.getTime()]));
    const productMap=new Map(shared.products.map(p=>[p.id,p])),categoryMap=new Map(shared.categories.map(c=>[c.id,c]));
    const promotions=enabledBlock(content,"promotions")?content.promotions.filter(p=>activeAt(p,finalNow)):[];
    const productIds=new Set(productMap.keys()),categoryIds=new Set(categoryMap.keys()),promotionIds=new Set(promotions.map(p=>p.id));
    const action=(a:Parameters<typeof visibleAction>[0])=>visibleAction(a,productIds,categoryIds,promotionIds);
    const banners=enabledBlock(content,"hero")?content.banners.filter(p=>activeAt(p,finalNow)).map(p=>({...p,action:action(p.action)})):[];
    const featuredProducts=enabledBlock(content,"featuredProducts")?content.featuredProductIds.flatMap(id=>productMap.has(id)?[productMap.get(id)!]:[]):[];
    const featuredCategories=enabledBlock(content,"featuredCategories")?content.featuredCategoryIds.flatMap(id=>categoryMap.has(id)?[categoryMap.get(id)!]:[]):[];
    const popups=candidates.filter(p=>activeAt(p,finalNow)&&(!dismissed.has(p.id)||finalNow>=dismissed.get(p.id)!+p.cooldownSeconds*1000))
      .map(p=>{
        const visible=action(p.action);
        const projected={...p,action:visible,buttonLabel:visible.type==="none"?"":p.buttonLabel};
        // Old APKs strictly validate .jpg imageKey. Preserve a readable
        // text-only fallback while new clients render the transparent PNG.
        return p.imageKey?.endsWith(".png")?
          {...projected,imageKey:null,transparentImageKey:p.imageKey,description:p.description||p.title}:projected;
      });
    // Keep the singular projection for older APKs during a rolling update.
    const popup=popups[0]??null;
    const counts={hero:banners.length,promotions:promotions.length,featuredProducts:featuredProducts.length,featuredCategories:featuredCategories.length,popup:popups.length};
    // A bounded schedule hint contains no unpublished content or other account data.
    // The customer can refresh at a start/end/cooldown boundary before the usual TTL.
    const scheduled=[
      ...(enabledBlock(content,"hero")?content.banners:[]),
      ...(enabledBlock(content,"promotions")?content.promotions:[]),
      ...(enabledBlock(content,"popup")?content.popups:[]),
    ].filter(item=>item.enabled);
    const boundaries=scheduled.flatMap(item=>[item.startAt,item.endAt].flatMap(value=>value===null?[]:[Date.parse(value)]));
    for(const item of candidates){
      const at=dismissed.get(item.id);
      if(at!==undefined)boundaries.push(at+item.cooldownSeconds*1000);
    }
    const next=Math.min(...boundaries.filter(at=>at>finalNow));
    return {revision:shared.revision,serverTime:new Date(finalNow).toISOString(),refreshAfterSeconds:TTL/1000,
      nextChangeAt:Number.isFinite(next)?new Date(next).toISOString():null,
      blocks:content.blocks.filter(b=>b.enabled&&counts[b.kind]>0).map(b=>b.kind),
      heroSlideSeconds:content.heroSlideSeconds,popupSlideSeconds:content.popupSlideSeconds,
      banners,promotions,featuredProducts,featuredCategories,popup,popups};
  }
  async function dismiss(userId:string,campaignId:string){
    const {content}=await snapshot();
    const now=new Date(clock());
    const popup=enabledBlock(content,"popup")?content.popups.find(p=>p.id===campaignId&&activeAt(p,now.getTime())):undefined;
    if(!popup)throw new ApiError(404,"not_found");
    const where={userId_campaignId:{userId,campaignId}};
    const row=await db.homePopupDismissal.upsert({where,create:{userId,campaignId,dismissedAt:now},update:{}});
    // Duplicate/retried dismissals during the same cooldown do not extend it.
    const cutoff=new Date(now.getTime()-popup.cooldownSeconds*1000);
    if(row.dismissedAt<=cutoff)await db.homePopupDismissal.updateMany({
      where:{userId,campaignId,dismissedAt:{lte:cutoff}},data:{dismissedAt:now}});
    return {ok:true};
  }
  async function route(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>{
    const path=req.url?.split("?")[0]??"";
    const admin=path===ADMIN||path===ADMIN+"/publish"||path===ADMIN+"/unpublish";
    const dismissal=path===CUSTOMER+"/popup/dismiss";
    if(!admin&&path!==CUSTOMER&&!dismissal)return false;
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token)throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db,neon,token,req,res,admin?"ADMIN":"CUSTOMER");
    if(path===ADMIN&&req.method==="GET"){send(res,200,await state());return true;}
    if(path===ADMIN&&req.method==="PUT"){
      const body=await json(req,MAX_BODY);keys(body,["revision","content"]);
      const content=parseHome(body.content);
      if(homeImages(content).length>100)throw new ApiError(400,"too_many_home_images");
      const legacy=!("popupSlideSeconds" in (body.content as Record<string,unknown>));
      send(res,200,await saveDraft(homeInteger(body.revision,0,2147483646),content,legacy,user));return true;
    }
    if(admin&&path!==ADMIN&&req.method==="POST"){
      const body=await json(req);keys(body,["revision"]);
      send(res,200,await publish(homeInteger(body.revision,1,2147483646),path===ADMIN+"/unpublish",user));return true;
    }
    if(path===CUSTOMER&&req.method==="GET"){
      const access=await userPriceAccess(db,user.id);
      const home=await customerHome(user.id);
      if(access.canViewPrice){send(res,200,{...home,...access});return true;}
      // Published marketing is visible to every authenticated customer.
      // Only current catalog prices and product descriptions are restricted;
      // administrators must not put confidential prices in marketing artwork/copy.
      const featuredProducts=supportsHiddenPrices(req)?home.featuredProducts:[];
      const projected=priceProjection({featuredProducts},access);
      send(res,200,{...home,...projected,
        blocks:home.blocks.filter(kind=>kind!=="featuredProducts"||featuredProducts.length>0)});
      return true;
    }
    if(dismissal&&req.method==="POST"){
      const body=await json(req);keys(body,["campaignId"]);
      send(res,200,await dismiss(user.id,homeId(body.campaignId)));return true;
    }
    throw new ApiError(405,"method_not_allowed");
  }
  return {route,invalidate};
}
