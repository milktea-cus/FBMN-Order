import {createHash,createPublicKey,randomUUID,verify} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import type {PrismaClient} from "@prisma/client";
import {parseImageOrigin} from "./config";
import {authenticatedAccount} from "./accounts";
import {assertNppRunning} from "./admin-access";
import {ApiError,NeonAuth,checkOrigin,sessionToken} from "./neon-auth";
import {json} from "./request-fields";
import {decodeRelayReference,relayPrefix,relayReference} from "./relay-reference";
import type {PushSender} from "./push-worker";

export type RelayEndpoint="status"|"challenge"|"register"|"revoke";
export type CustomerRelayConfig={instanceId:string;origin:string;credential:string};
const endpoints=new Set<string>(["status","challenge","register","revoke"]);
const invalid=()=>new ApiError(400,"invalid_relay_proof");
const unavailable=()=>new ApiError(503,"relay_unavailable");
const digest=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
const secret=(v:string|undefined):v is string=>!!v&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,"base64url").toString("base64url")===v;
export function readCustomerRelayConfig(env:NodeJS.ProcessEnv):CustomerRelayConfig|null {
  const origin=env.FBMN_CUSTOMER_RELAY_ORIGIN,credential=env.FBMN_CUSTOMER_RELAY_TOKEN;
  if(origin===undefined&&credential===undefined&&env.NODE_ENV!=="production")return null;
  // A protected public destination pin, never a caller-supplied host/profile.
  if(!origin||!parseImageOrigin(origin)||!secret(credential)||
      !env.FBMN_INSTANCE_ID||!/^[a-z][a-z0-9-]{1,62}$/.test(env.FBMN_INSTANCE_ID)||
      [env.FBMN_CONTROL_ORIGIN,env.FBMN_AUTH_ORIGIN,env.FBMN_IMAGE_ORIGIN].includes(origin)||
      [env.FBMN_CONTROL_WRAP_KEY,env.FBMN_CONTROL_ENROLLMENT_SECRET,env.TURSO_AUTH_TOKEN].includes(credential))
    throw Error("Independent Customer Relay configuration required");
  return {instanceId:env.FBMN_INSTANCE_ID,origin,credential};
}
function text(b:Record<string,unknown>,key:string,pattern:RegExp,max:number):string {
  const v=b[key];if(typeof v!=="string"||v.length>max||!pattern.test(v))throw invalid();return v;
}
function b64(b:Record<string,unknown>,key:string):Buffer {
  const v=text(b,key,/^[A-Za-z0-9_-]+$/,200),bytes=Buffer.from(v,"base64url");
  if(bytes.toString("base64url")!==v)throw invalid();return bytes;
}
export function validateRelayProof(endpoint:RelayEndpoint,b:Record<string,unknown>,instanceId:string,userId:string,now=Date.now()) {
  const hasToken=endpoint==="register"||endpoint==="challenge";
  const hasChallenge=endpoint==="register"&&(Object.hasOwn(b,"challengeId")||Object.hasOwn(b,"challengeNonce"));
  const fields=["instanceId","requestId","issuedAt","userId","installationId","publicKey","expectedRevision","signature",
    ...(hasToken?["token"]:[]),...(hasChallenge?["challengeId","challengeNonce"]:[])];
  if(Object.keys(b).length!==fields.length||fields.some(k=>!Object.hasOwn(b,k))||b.instanceId!==instanceId||b.userId!==userId)
    throw invalid();
  const install=text(b,"installationId",/^[a-f0-9]{64}$/,64),requestId=text(b,"requestId",/^[A-Za-z0-9_-]+$/,100);
  const issued=text(b,"issuedAt",/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,24),time=Date.parse(issued);
  const revision=b.expectedRevision;
  if(!Number.isFinite(time)||new Date(time).toISOString()!==issued||Math.abs(now-time)>60000||
      typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<0||revision>=2147483647)throw invalid();
  const token=hasToken?text(b,"token",/^[A-Za-z0-9:_-]{20,4096}$/,4096):null;
  const challengeId=hasChallenge?text(b,"challengeId",/^[A-Za-z0-9_-]+$/,100):null;
  const nonce=hasChallenge?text(b,"challengeNonce",/^[A-Za-z0-9_-]{43}$/,43):null;
  if(nonce!==null&&!secret(nonce))throw invalid();
  try {
    const bytes=b64(b,"publicKey"),key=createPublicKey({key:bytes,format:"der",type:"spki"});
    const message=JSON.stringify(["fbmn-relay-v1",endpoint,instanceId,requestId,issued,install,userId,revision,token,
      ...(hasChallenge?[challengeId,nonce]:[])]);
    if(digest(bytes)!==install||key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1"||
        !verify("sha256",Buffer.from(message),key,b64(b,"signature")))throw invalid();
  }catch{throw invalid();}
  return {installationId:install,revision};
}
async function responseJson(response:Response):Promise<Record<string,unknown>> {
  const reader=response.body?.getReader();if(!reader)throw unavailable();
  const chunks:Uint8Array[]=[];let size=0;
  try {
    while(true){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;
      if(size>16384)throw unavailable();chunks.push(item.value);}
    const value:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if(!value||typeof value!=="object"||Array.isArray(value))throw unavailable();
    return value as Record<string,unknown>;
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class CustomerRelay {
  constructor(readonly config:CustomerRelayConfig,readonly request:typeof fetch=fetch){}
  async call(endpoint:RelayEndpoint|"enqueue",body:Record<string,unknown>):Promise<Record<string,unknown>> {
    if(!endpoints.has(endpoint)&&endpoint!=="enqueue")throw invalid();
    try {
      const r=await this.request(this.config.origin+"/v1/relay/"+endpoint,{method:"POST",redirect:"error",cache:"no-store",
        signal:AbortSignal.timeout(12000),headers:{"Content-Type":"application/json",Authorization:"Bearer "+this.config.credential},
        body:JSON.stringify(body)});
      const value=await responseJson(r);
      if(!r.ok){
        // Broken server credentials must not sign out the Customer.
        const error=value.error;
        const code=typeof error==="string"?error:typeof error==="object"&&error!==null&&"code" in error?error.code:undefined;
        if(r.status===409&&(code==="state_conflict"||code==="token_proof_required"))throw new ApiError(409,code);
        if(r.status===404&&endpoint==="enqueue")throw new ApiError(404,"relay_binding_missing");
        throw unavailable();
      }
      if(endpoint==="challenge"){
        if(Object.keys(value).length!==2||typeof value.challengeId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(value.challengeId)||
          typeof value.expiresAt!=="string"||!Number.isFinite(Date.parse(value.expiresAt)))throw unavailable();
      }else if(endpoint==="enqueue"){
        if(Object.keys(value).length!==1||!["PENDING","SENDING","ACCEPTED","CANCELED"].includes(String(value.state)))throw unavailable();
      }else if(Object.keys(value).length!==2||!Number.isSafeInteger(value.bindingRevision)||
        Number(value.bindingRevision)<0||Number(value.bindingRevision)>2147483647||typeof value.active!=="boolean")throw unavailable();
      return value;
    }catch(e){if(e instanceof ApiError)throw e;throw unavailable();}
  }
  readonly sender:PushSender=async message=>{
    const binding=decodeRelayReference(message.token);
    if(message.channel!=="CUSTOMER"||!binding)return "retry";
    try{
      await this.call("enqueue",{instanceId:this.config.instanceId,requestId:randomUUID(),issuedAt:new Date().toISOString(),
        userId:message.recipientId,installationId:binding.installationId,bindingRevision:binding.revision,
        deliveryId:digest(JSON.stringify([message.notificationId,binding.installationId,binding.revision]))});
      return "accepted";
    }catch(e){return e instanceof ApiError&&e.status===404?"unregistered":"retry";}
  };
}
type Send=(res:ServerResponse,status:number,data:Record<string,unknown>)=>void;
export function customerRelayRoutes(db:PrismaClient,neon:NeonAuth,relay:CustomerRelay|null) {
  return async(req:IncomingMessage,res:ServerResponse,send:Send):Promise<boolean>=>{
    const path=req.url?.split("?")[0]??"",prefix="/api/v1/me/relay/";
    if(!path.startsWith(prefix))return false;
    const endpoint=path.slice(prefix.length);
    if(!endpoints.has(endpoint))throw new ApiError(404,"not_found");
    if(req.method!=="POST"){res.setHeader("Allow","POST");throw new ApiError(405,"method_not_allowed");}
    checkOrigin(req,neon.config.origin);
    const token=sessionToken(req);if(!token)throw new ApiError(401,"unauthorized");
    const account=await authenticatedAccount(db,neon,token,req,res);
    if(account.role!=="CUSTOMER")throw new ApiError(403,"forbidden");
    if(!relay)throw unavailable();
    const b=await json(req),action=endpoint as RelayEndpoint;
    const proof=validateRelayProof(action,b,relay.config.instanceId,account.id);
    const id=relayPrefix+proof.installationId;
    if(action==="revoke"){
      // Fence local cleanup with the signed epoch too. A delayed logout must
      // never disable a newer registration of the same user and installation.
      if(proof.revision>0)await db.deviceToken.updateMany({where:{id,userId:account.id,channel:"CUSTOMER",
        token:relayReference(proof.installationId,proof.revision)},data:{active:false}});
    }else if(action==="challenge"||action==="register")await assertNppRunning(db);
    // Signed status is read-only, scoped to this authenticated Customer and
    // installation. Like revoke, it must remain available during PAUSE so
    // logout can reconcile a registration committed just before PAUSE.
    // Challenge, registration (including its transaction) and delivery remain gated.
    const result=await relay.call(action,b);
    if(action==="register"){
      if(result.active!==true||result.bindingRevision!==proof.revision+1)throw unavailable();
      const reference=relayReference(proof.installationId,proof.revision+1);
      await db.$transaction(async tx=>{
        await assertNppRunning(tx);
        const user=await tx.user.findUnique({where:{id:account.id},select:{active:true,role:true}});
        if(!user?.active||user.role!=="CUSTOMER")throw new ApiError(403,"forbidden");
        const old=await tx.deviceToken.findUnique({where:{id}});
        const previous=old?decodeRelayReference(old.token):null;
        if(old&&(!previous||previous.revision>=proof.revision+1))throw new ApiError(409,"state_conflict");
        const data={userId:account.id,channel:"CUSTOMER" as const,active:true,token:reference};
        await tx.deviceToken.upsert({where:{id},create:{id,...data},update:data});
      });
    }
    send(res,200,result);return true;
  };
}
