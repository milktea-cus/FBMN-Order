import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient,Prisma} from "@prisma/client";
import {authenticatedAccount} from "./accounts";
import {assertCurrentAdmin,assertNppRunning,requireOwner} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,sessionToken} from "./neon-auth";
import {json,keys} from "./request-fields";
import {verifyImages} from "./catalog-routes";

type Send=(res:ServerResponse,status:number,body:Record<string,unknown>)=>void;
// Existing instance-local content storage, independent singleton from id "home".
// No schema migration; this configuration never enters the Control route binding.
const ID="npp-branding";
const ADMIN="/api/v1/admin/settings/npp-branding";
const CUSTOMER="/api/v1/me/npp-branding";
const logoPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png)$/;
const invalid=()=>new ApiError(400,"invalid_field");
const conflict=()=>new ApiError(409,"branding_revision_conflict");
export function parseBranding(raw:unknown){
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw invalid();
  const b=raw as Record<string,unknown>;
  keys(b,["shortName","logoKey"]);
  if(typeof b.shortName!=="string"||b.shortName.length>32||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(b.shortName))throw invalid();
  const shortName=b.shortName.trim().replace(/\s+/g," ");
  if(shortName&&shortName.split(" ").length>4)throw invalid();
  const logoKey=b.logoKey;
  if(logoKey!==null&&(typeof logoKey!=="string"||logoKey.length!==40||!logoPattern.test(logoKey)))throw invalid();
  return {shortName,logoKey:logoKey as string|null};
}
async function read(tx:Prisma.TransactionClient){
  const row=await tx.homeContent.findUnique({where:{id:ID}});
  if(!row)return {revision:0,shortName:"",logoKey:null};
  if(!row.publishedJson||row.publishedRevision!==row.revision)throw new Error("Invalid NPP branding state");
  return {revision:row.revision,...parseBranding(JSON.parse(row.publishedJson))};
}
export function nppBrandingRoutes(db:PrismaClient,neon:NeonAuth,verify:typeof verifyImages=verifyImages){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const path=req.url?.split("?")[0];
    const admin=path===ADMIN;
    if(!admin&&path!==CUSTOMER)return false;
    if(req.url!==path)throw invalid();
    if(req.method!=="GET"&&!(admin&&req.method==="PUT"))throw new ApiError(405,"method_not_allowed");
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);
    if(!token)throw new ApiError(401,"unauthorized");
    const actor=await authenticatedAccount(db,neon,token,req,res,admin?"ADMIN":"CUSTOMER");
    async function authorize(tx:Prisma.TransactionClient){
      await assertNppRunning(tx);
      if(admin){await requireOwner(tx,actor.id);await assertCurrentAdmin(tx,actor);}
    }
    if(req.method==="GET"){
      send(res,200,await db.$transaction(async tx=>{await authorize(tx);return read(tx);}));
      return true;
    }
    const b=await json(req);
    keys(b,["revision","shortName","logoKey"]);
    const revision=b.revision;
    if(typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<0||revision>=2147483647)throw invalid();
    const branding=parseBranding({shortName:b.shortName,logoKey:b.logoKey});
    await verify([branding.logoKey]);
    const value=await db.$transaction(async tx=>{
      await authorize(tx);
      const next=revision+1, payload=JSON.stringify(branding);
      const data={revision:next,draftJson:payload,publishedJson:payload,publishedRevision:next};
      if(revision===0){
        try{await tx.homeContent.create({data:{id:ID,...data}});}
        catch(e){if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")throw conflict();throw e;}
      }else{
        const changed=await tx.homeContent.updateMany({where:{id:ID,revision},data});
        if(changed.count!==1)throw conflict();
      }
      return {revision:next,...branding};
    });
    send(res,200,value);return true;
  };
}
