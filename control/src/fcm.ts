import {createPrivateKey,sign} from "node:crypto";
import {limitedJson} from "./http";
import {object,invalid} from "./validation";
const oauth="https://oauth2.googleapis.com/token",scope="https://www.googleapis.com/auth/firebase.messaging";
const b64=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
export function customerSender(raw:unknown,project:string,request:typeof fetch=fetch){
  const a=object(raw);
  if(!/^[a-z][a-z0-9-]{1,62}$/.test(project)||/tando|tan-do/.test(project)||a.type!=="service_account"||a.project_id!==project||
    typeof a.client_email!=="string"||!a.client_email.endsWith("@"+project+".iam.gserviceaccount.com")||
    typeof a.private_key!=="string")throw invalid();
  const email=a.client_email,key=createPrivateKey(a.private_key);
  if(key.asymmetricKeyType!=="rsa")throw invalid();
  let cache:{token:string;until:number}|null=null;
  async function access(){
    if(cache&&cache.until>Date.now()+minute)return cache.token;
    const now=Math.floor(Date.now()/1000);
    const unsigned=b64({alg:"RS256",typ:"JWT"})+"."+b64({iss:email,scope,aud:oauth,iat:now,exp:now+3600});
    const assertion=unsigned+"."+sign("RSA-SHA256",Buffer.from(unsigned),key).toString("base64url");
    const r=await request(oauth,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
      body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
    if(!r.ok){await r.body?.cancel();throw invalid();}
    const b=object(await limitedJson(r));
    if(typeof b.access_token!=="string"||b.access_token.length>4096||typeof b.expires_in!=="number"||b.expires_in<60||b.expires_in>7200)throw invalid();
    cache={token:b.access_token,until:Date.now()+b.expires_in*1000};return cache.token;
  }
  const minute=60000;
  return async(m:{token:string;instanceId:string;bindingRevision:number}):Promise<"accepted"|"unregistered"|"retry">=>{
    try{
      const r=await request("https://fcm.googleapis.com/v1/projects/"+project+"/messages:send",{method:"POST",
        redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:"Bearer "+await access(),"Content-Type":"application/json"},
        body:JSON.stringify({message:{token:m.token,data:{kind:"refresh",instanceId:m.instanceId,bindingRevision:String(m.bindingRevision)},android:{priority:"NORMAL",ttl:"60s"}}})});
      if(r.ok){await r.body?.cancel();return "accepted";}
      if(r.status===401)cache=null;
      if(r.status===404){
        const b=object(await limitedJson(r)),e=object(b.error);
        if(Array.isArray(e.details)&&e.details.some(x=>x&&typeof x==="object"&&x.errorCode==="UNREGISTERED"&&x["@type"]==="type.googleapis.com/google.firebase.fcm.v1.FcmError"))return "unregistered";
      }else await r.body?.cancel();
    }catch{}
    return "retry";
  };
}
