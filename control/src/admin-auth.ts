import {Fault,denied,invalid,object,exact,subject,email,string,checkedOrigin} from "./validation";
import {limitedJson} from "./http";
import type {Actor} from "./registry";

export class AdminAuth {
  private readonly allowed:Map<string,string>;
  constructor(readonly provider:string,readonly origin:string,raw:unknown,readonly transport:typeof fetch=fetch){
    if(!/^https:\/\/[a-z0-9-]+\.neonauth\.[a-z0-9.-]+\.neon\.(tech|build)\/[a-zA-Z0-9_-]+\/auth$/.test(provider))throw invalid();
    checkedOrigin(origin);
    if(!Array.isArray(raw)||!raw.length||raw.length>20)throw invalid();
    this.allowed=new Map();
    for(const v of raw){const a=object(v);exact(a,["subject","email"]);const id=subject(a.subject),address=email(a.email);
      if(this.allowed.has(id)||[...this.allowed.values()].includes(address))throw invalid();this.allowed.set(id,address);}
  }
  async verify(token:string|undefined,write:boolean):Promise<Actor>{
    if(!token||token.length>2048||!/^[A-Za-z0-9._~%+=/-]+$/.test(token))throw denied();
    let response:Response;
    try{response=await this.transport(this.provider+"/get-session?disableCookieCache=true",{
      headers:{Cookie:"__Secure-neon-auth.session_token="+token,Origin:this.origin,Accept:"application/json"},
      redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});}catch{throw new Fault(503,"auth_unavailable");}
    if(response.status===401||response.status===403){await response.body?.cancel();throw denied();}
    if(!response.ok){await response.body?.cancel();throw new Fault(503,"auth_unavailable");}
    const raw=await limitedJson(response);
    if(raw===null)throw denied();
    const b=object(raw);if(b.user===null||b.session===null)throw denied();
    const u=object(b.user),s=object(b.session);
    const id=subject(u.id),address=email(typeof u.email==="string"?u.email.trim().toLowerCase():u.email);
    const exp=Date.parse(string(s.expiresAt,60)),created=typeof s.createdAt==="string"?Date.parse(s.createdAt):NaN,now=Date.now();
    if(u.emailVerified!==true||s.userId!==id||this.allowed.get(id)!==address||!Number.isFinite(exp)||exp<=now)throw denied();
    if(write&&(!Number.isFinite(created)||created>now||created<now-300000))throw new Fault(403,"reauth_required");
    return {subject:id,email:address};
  }
}
