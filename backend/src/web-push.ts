import {createPrivateKey,createPublicKey,sign,timingSafeEqual} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient} from "@prisma/client";
import {authenticatedAccount} from "./accounts";
import {ApiError,NeonAuth,checkOrigin,sessionToken} from "./neon-auth";
import {field,json,keys} from "./request-fields";
import {parseImageOrigin} from "./config";
import type {PushSender} from "./push-worker";

// Slash namespaces are deliberately outside the legacy native token/UUID
// validators. Browser rows are always inactive to the legacy FCM worker.
export const webTokenPrefix="webpush/";
export const webEndpointPrefix=webTokenPrefix+"endpoint/";
export const webDeviceId=(generation:string)=>webTokenPrefix+generation;
export const revokedWebToken=(generation:string)=>webTokenPrefix+"revoked/"+generation;
export const webPushLeaseMs=7*24*60*60*1000;
const renewMs=12*60*60*1000;
export function validPushEdgeKey(value:unknown):value is string {
  return typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
}
export function trustedPushEdge(expected:string|undefined,supplied:unknown):boolean {
  return validPushEdgeKey(expected)&&validPushEdgeKey(supplied)&&
    timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(supplied,"hex"));
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const b64=(data:unknown)=>Buffer.from(JSON.stringify(data)).toString("base64url");
// Only fixed public browser push-service origins and capability paths;
// never follow redirects or use client-provided headers/URLs elsewhere.
export function pushEndpoint(value:string):URL|null {
  if(value.length>2048||!/^https:\/\//.test(value))return null;
  try{
    const u=new URL(value);
    if(u.href!==value||u.username||u.password||u.port||u.search||u.hash)return null;
    const allowed=(u.origin==="https://web.push.apple.com"&&/^\/[A-Za-z0-9_-]{16,2048}$/.test(u.pathname))
      ||(u.origin==="https://fcm.googleapis.com"&&/^\/fcm\/send\/[A-Za-z0-9_:.-]{16,2048}$/.test(u.pathname))
      ||(u.origin==="https://updates.push.services.mozilla.com"&&/^\/wpush\/v2\/[A-Za-z0-9_-]{16,2048}$/.test(u.pathname));
    return allowed?u:null;
  }catch{return null;}
}
export function webToken(endpoint:string):string {
  if(!pushEndpoint(endpoint))throw new ApiError(400,"invalid_field");
  return webEndpointPrefix+Buffer.from(endpoint).toString("base64url");
}
export function decodeWebToken(token:string):URL|null {
  if(!token.startsWith(webEndpointPrefix)||token.length>4096)return null;
  const encoded=token.slice(webEndpointPrefix.length);
  if(!/^[A-Za-z0-9_-]+$/.test(encoded))return null;
  const value=Buffer.from(encoded,"base64url").toString("utf8");
  if(Buffer.from(value).toString("base64url")!==encoded)return null;
  return pushEndpoint(value);
}

export type WebPushConfig={publicKey:string;sender:PushSender};
export function createWebPushSender(raw:string|undefined,request:typeof fetch=fetch,origin?:string):WebPushConfig|null {
  // Contact URI in the VAPID JWT is this NPP's verified PWA origin,
  // not a host inherited from the original application.
  const subject=parseImageOrigin(origin);
  if(!raw?.trim()||!subject)return null;
  let privateKey:ReturnType<typeof createPrivateKey>,publicKey:string;
  try{
    const jwk=JSON.parse(raw);
    if(jwk.kty!=="EC"||jwk.crv!=="P-256"||typeof jwk.d!=="string")throw Error();
    privateKey=createPrivateKey({key:jwk,format:"jwk"});
    const pub=createPublicKey(privateKey).export({format:"jwk"});
    if(!pub.x||!pub.y||pub.crv!=="P-256")throw Error();
    publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,"base64url"),Buffer.from(pub.y,"base64url")]).toString("base64url");
    if(publicKey.length!==87)throw Error();
  }catch{return null;} // Optional browser configuration must not take down API/FCM.
  const auth=new Map<string,{value:string;expires:number}>();
  const sender:PushSender=async message=>{
    const u=decodeWebToken(message.token);
    if(!u||message.channel!=="CUSTOMER")return "unregistered";
    try{
      const now=Math.floor(Date.now()/1000);
      let entry=auth.get(u.origin);
      if(!entry||entry.expires<=now+3600){
        const expires=now+12*3600;
        const unsigned=b64({typ:"JWT",alg:"ES256"})+"."+b64({aud:u.origin,exp:expires,sub:subject});
        const signature=sign("sha256",Buffer.from(unsigned),{key:privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
        entry={expires,value:"vapid t="+unsigned+"."+signature+", k="+publicKey};
        auth.set(u.origin,entry);
      }
      // Empty RFC 8030 payload: no IDs, account, price, order or customer data.
      // Apple supports empty payloads; the worker always shows a generic notice.
      const response=await request(u.href,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
        headers:{Authorization:entry.value,TTL:"300",Urgency:"normal"},body:new Uint8Array()});
      await response.body?.cancel().catch(()=>{});
      return response.ok?"accepted":response.status===404||response.status===410?"unregistered":"retry";
    }catch{return "retry";}
  };
  return {publicKey,sender};
}

function deviceConflict(error:unknown){
  return !!(error&&typeof error==="object"&&"code" in error&&error.code==="P2002");
}
// Revocation installs a durable, generation-specific tombstone even if an
// earlier registration is still in flight and has not inserted its row.
export async function revokeWebPushDevice(db:PrismaClient,userId:string,gen:string){
  const id=webDeviceId(gen),token=revokedWebToken(gen);
  const where={id,userId,channel:"CUSTOMER" as const,active:false,token:{startsWith:webTokenPrefix}};
  const data={token,active:false};
  if((await db.deviceToken.updateMany({where,data})).count===1)return;
  try{
    await db.deviceToken.create({data:{id,userId,channel:"CUSTOMER",...data}});
  }catch(error){
    if(!deviceConflict(error))throw error;
    // A registration may have won the insert race. Revoke that row too;
    // never overwrite a row belonging to a different account.
    if((await db.deviceToken.updateMany({where,data})).count!==1)
      throw new ApiError(409,"device_conflict");
  }
}
export async function registerWebPushDevice(db:PrismaClient,userId:string,gen:string,endpoint:string){
  const id=webDeviceId(gen),token=webToken(endpoint);
  const matches=await db.deviceToken.findMany({where:{OR:[{id},{token}]}});
  const old=matches.find(d=>d.id===id),other=matches.find(d=>d.token===token);
  if(other&&other.id!==id||old&&(old.userId!==userId||old.channel!=="CUSTOMER"||
      old.active||!old.token.startsWith(webTokenPrefix)))
    throw new ApiError(409,"device_conflict");
  if(old?.token===revokedWebToken(gen))throw new ApiError(409,"session_changed");
  if(old?.token===token&&old.updatedAt.getTime()>=Date.now()-renewMs)return;
  const data={userId,channel:"CUSTOMER" as const,token,active:false};
  if(old){
    // Compare the observed token at the actual write. A concurrent revoke
    // changes it to a tombstone, so even a stale authenticated request loses.
    const changed=await db.deviceToken.updateMany({where:{id,userId,channel:"CUSTOMER",
      active:false,token:old.token,updatedAt:old.updatedAt},data});
    if(changed.count!==1)throw new ApiError(409,"session_changed");
  }else{
    try{await db.deviceToken.create({data:{id,...data}});}
    catch(error){if(deviceConflict(error))throw new ApiError(409,"device_conflict");throw error;}
  }
}

type Send=(res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
export function webPushRoutes(db:PrismaClient,neon:NeonAuth,config:WebPushConfig|null,edgeKey?:string){
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const action=req.url?.split("?")[0]?.slice("/api/v1/me/web-push/".length);
    if(action!=="config"&&action!=="register"&&action!=="revoke")return false;
    // Origin, cookie and login-id alone cannot authenticate the Pages issuer
    // on the publicly reachable Compute endpoint. No browser receives this key.
    if(!trustedPushEdge(edgeKey,req.headers["x-tando-push-edge"]))throw new ApiError(403,"forbidden");
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req),gen=req.headers["x-tando-login-id"];
    if(req.headers["x-tando-client"]!=="web"||typeof gen!=="string"||!uuid.test(gen)||!token)
      throw new ApiError(401,"unauthorized");
    const user=await authenticatedAccount(db,neon,token,req,res,"CUSTOMER");
    if(req.method!==(action==="config"?"GET":"POST"))throw new ApiError(405,"method_not_allowed");
    if(action==="config"){
      send(res,200,{publicKey:config?.publicKey??null});return true;
    }
    const body=await json(req);
    if(action==="revoke"){
      keys(body,[]);
      await revokeWebPushDevice(db,user.id,gen);
      send(res,200,{ok:true});return true;
    }
    keys(body,["endpoint"]);
    if(!config)throw new ApiError(503,"not_configured");
    const endpoint=field(body,"endpoint",2048,16,false);
    await registerWebPushDevice(db,user.id,gen,endpoint);
    send(res,200,{ok:true});return true;
  };
}
