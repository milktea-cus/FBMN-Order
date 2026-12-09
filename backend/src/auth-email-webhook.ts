import {createHash, createPublicKey, verify, type KeyObject} from "node:crypto";
import type {IncomingMessage, ServerResponse} from "node:http";
import {ApiError, type NeonConfig} from "./neon-auth";
import {parseImageOrigin} from "./config";
import {readJsonBytes} from "./request-fields";
import {authEmailBrand, renderAuthEmail, type OtpPurpose} from "./auth-email-brand";

export const otpWebhookPath = "/webhooks/neon-auth";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const keyId = /^[A-Za-z0-9_-]{1,128}$/;
const b64url = /^[A-Za-z0-9_-]+$/;
const maxAge = 5 * 60_000;
const futureSkew = 30_000;
const jwksTtl = 10 * 60_000;
const minRefresh = 10_000;
const resendUrl = "https://api.resend.com/emails";
type Send = (res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
type Headers = IncomingMessage["headers"];
const invalid = () => new ApiError(401,"invalid_webhook_signature");
const invalidEvent = () => new ApiError(400,"invalid_webhook_event");
const unavailable = () => new ApiError(503,"auth_email_unavailable");
const asRecord = (v:unknown):Record<string,unknown>|undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : undefined;
function header(headers:Headers,name:string) {
  const value = headers["neon-better-auth-"+name];
  if(typeof value!=="string")throw invalid();
  return value;
}
function decode(value:string,max:number) {
  if(value.length>max||!b64url.test(value))throw invalid();
  const bytes=Buffer.from(value,"base64url");
  if(bytes.toString("base64url")!==value)throw invalid();
  return bytes;
}
function jsonRecord(bytes:Buffer) {
  return asRecord(JSON.parse(bytes.toString("utf8")));
}
function fresh(timestamp:number, now:number) {
  return Number.isFinite(timestamp) && timestamp >= now-maxAge && timestamp <= now+futureSkew;
}
function isoTime(value:unknown):number {
  if(typeof value!=="string"||value.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(value))return NaN;
  return Date.parse(value);
}
function recipient(value:unknown):value is string {
  return typeof value==="string"&&value.length<=254&&
    /^[A-Za-z0-9.!#$%&'*+\/=?^_~{}|-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value);
}
type VerifiedOtp = {id:string; email:string; purpose:OtpPurpose; code:string; expires:number};
export function createOtpVerifier(baseUrl:string, transport:typeof fetch=fetch, clock:()=>number=Date.now) {
  // Only the configured issuer supplies verification keys. Never follow a key URL
  // from the webhook header or accept a redirect. Cache and coalesce refreshes.
  const endpoint = new URL(baseUrl).hostname.split(".")[0]!;
  let keys = new Map<string,KeyObject>();
  let expires = 0, windowStart = -Infinity, attempts = 0;
  let loadedInWindow = false;
  let refresh:Promise<void>|undefined;
  async function load() {
    try {
      const res=await transport(baseUrl+"/.well-known/jwks.json",{
        headers:{Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(1500),
      });
      if(!res.ok){await res.body?.cancel();throw unavailable();}
      const body=asRecord(await res.json());
      if(!Array.isArray(body?.keys)||body.keys.length>64)throw unavailable();
      const next=new Map<string,KeyObject>();
      for(const item of body.keys){
        const k=asRecord(item);
        if(!k||k.kty!=="OKP"||k.crv!=="Ed25519"||
          (k.alg!==undefined&&k.alg!=="EdDSA")||(k.use!==undefined&&k.use!=="sig")||
          typeof k.kid!=="string"||!keyId.test(k.kid)||typeof k.x!=="string"||k.x.length!==43)continue;
        if(next.has(k.kid)||decode(k.x,43).length!==32)throw unavailable();
        next.set(k.kid,createPublicKey({key:{kty:"OKP",crv:"Ed25519",x:k.x},format:"jwk"}));
      }
      if(!next.size)throw unavailable();
      keys=next;expires=clock()+jwksTtl;loadedInWindow=true;
    } catch {throw unavailable();}
  }
  async function find(kid:string) {
    if(clock()<expires&&keys.has(kid))return keys.get(kid)!;
    if(!refresh) {
      const now=clock();
      if(now-windowStart>=minRefresh){
        windowStart=now;attempts=0;loadedInWindow=false;
      }
      // Successful loads throttle unknown-kid traffic for the entire window.
      // Failed loads permit up to three coalesced attempts (Neon's delivery
      // retry budget), even when the first request failed immediately.
      if(!loadedInWindow&&attempts<3){
        attempts++;
        refresh=load().finally(()=>{refresh=undefined;});
      }
    }
    if(refresh)await refresh;
    if(clock()>=expires||!loadedInWindow)throw unavailable();
    const found=keys.get(kid);
    if(!found)throw invalid();
    return found;
  }
  return async (raw:Buffer, headers:Headers):Promise<VerifiedOtp>=>{
    const signature=header(headers,"signature"), kid=header(headers,"signature-kid"),
      stamp=header(headers,"timestamp");
    if(signature.length>1024||!keyId.test(kid)||!/^\d{13}$/.test(stamp)||!fresh(Number(stamp),clock()))throw invalid();
    const [head,middle,sig,...extra]=signature.split(".");
    if(!head||middle!==""||!sig||extra.length)throw invalid();
    let protectedHeader:Record<string,unknown>|undefined;
    try{protectedHeader=jsonRecord(decode(head,512));}catch{throw invalid();}
    if(!protectedHeader||protectedHeader.alg!=="EdDSA"||protectedHeader.kid!==kid||
      Object.keys(protectedHeader).some(k=>!["alg","kid","typ"].includes(k))||
      (protectedHeader.typ!==undefined&&protectedHeader.typ!=="JWT"&&protectedHeader.typ!=="JWS"))throw invalid();
    const sigBytes=decode(sig,86);
    if(sigBytes.length!==64)throw invalid();
    // Neon detached JWS: header + "." + base64url(timestamp + "." + base64url(raw bytes)).
    const signed=head+"."+Buffer.from(stamp+"."+raw.toString("base64url")).toString("base64url");
    const key=await find(kid);
    if(!verify(null,Buffer.from(signed),key,sigBytes)||!fresh(Number(stamp),clock()))throw invalid();
    let event:Record<string,unknown>|undefined;
    try{event=jsonRecord(raw);}catch{throw invalidEvent();}
    const context=asRecord(event?.context), user=asRecord(event?.user), data=asRecord(event?.event_data);
    const id=event?.event_id, purpose=data?.otp_type, code=data?.otp_code, email=user?.email,
      eventTime=isoTime(event?.timestamp), expiry=isoTime(data?.expires_at);
    if(!event||typeof id!=="string"||!uuid.test(id)||id!==header(headers,"event-id")||
      event.event_type!=="send.otp"||header(headers,"event-type")!=="send.otp"||
      !/^[123]$/.test(header(headers,"delivery-attempt"))||
      context?.endpoint_id!==endpoint||!fresh(eventTime,clock())||
      !recipient(email)||typeof code!=="string"||!/^\d{6}$/.test(code)||
      (purpose!=="sign-in"&&purpose!=="email-verification"&&purpose!=="forget-password")||
      (data?.delivery_preference!==undefined&&data.delivery_preference!=="email")||
      !Number.isFinite(expiry)||expiry<=clock())throw invalidEvent();
    return {id,email,purpose,code,expires:expiry};
  };
}
export function createOtpWebhook(config:NeonConfig|undefined,resendKey:string|undefined,
  imageOrigin:string|undefined,transport:typeof fetch=fetch,clock:()=>number=Date.now) {
  // The existing RESEND_API_KEY is the only mail secret. Missing settings keep
  // this route unavailable; they do not change Neon's existing SMTP delivery.
  if(!config||!resendKey||!imageOrigin)return undefined;
  const brandOrigin=parseImageOrigin(imageOrigin);
  if(!brandOrigin||resendKey.length>512||!/^re_[A-Za-z0-9_-]+$/.test(resendKey))return undefined;
  const verifyOtp=createOtpVerifier(config.baseUrl,transport,clock);
  // Resend's 24-hour idempotency window exceeds the accepted signed event's
  // lifetime. The issuer + event UUID is stable across retries/replicas/restarts.
  // Never persist or log the OTP; a retry uses identical message content.
  return async (req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    if(req.url?.split("?")[0]!==otpWebhookPath)return false;
    if(req.url!==otpWebhookPath)throw new ApiError(404,"not_found");
    if(req.method!=="POST"){res.setHeader("Allow","POST");throw new ApiError(405,"method_not_allowed");}
    const raw=await readJsonBytes(req,32768);
    const event=await verifyOtp(raw,req.headers);
    if(event.expires<=clock())throw invalidEvent();
    const message=renderAuthEmail(event.purpose,event.code,brandOrigin);
    const key="fbmn-neon-otp/"+createHash("sha256").update(config.baseUrl+"\n"+event.id).digest("hex");
    try {
      const response=await transport(resendUrl,{
        method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(2500),
        headers:{Authorization:"Bearer "+resendKey,"Content-Type":"application/json","Idempotency-Key":key},
        body:JSON.stringify({from:authEmailBrand.from,to:[event.email],reply_to:authEmailBrand.email,...message}),
      });
      if(!response.ok){await response.body?.cancel();throw unavailable();}
      const data=asRecord(await response.json());
      if(typeof data?.id!=="string"||!data.id)throw unavailable();
    }catch{throw unavailable();}
    send(res,200,{ok:true});
    return true;
  };
}
