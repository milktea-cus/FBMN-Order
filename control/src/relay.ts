import {createHash,createHmac,createCipheriv,createDecipheriv,createPublicKey,randomBytes,verify} from "node:crypto";
import type {Client,Transaction} from "@libsql/client" with {"resolution-mode":"import"};
import {server,Limiter} from "./http";
import {Fault,object,exact,instanceId,identifier,integer,string,instant,subject,secret,digest,matches,invalid,denied,conflict,missing} from "./validation";
type Sender=(message:{token:string;instanceId:string;bindingRevision:number})=>Promise<"accepted"|"unregistered"|"retry">;
type Scope={id:string;hash:string};
const minute=60000;
function hash(v:unknown){const s=string(v,64);if(!/^[a-f0-9]{64}$/.test(s))throw invalid();return s;}
function b64(v:unknown,max:number){
  const s=string(v,max);if(!/^[A-Za-z0-9_-]+$/.test(s)||Buffer.from(s,"base64url").toString("base64url")!==s)throw invalid();
  return s;
}
export class Relay{
  private scopes=new Map<string,string>();
  private limits=new Limiter();
  constructor(readonly db:Client,scopeData:unknown,readonly wrapKey:Buffer,readonly sender:Sender,readonly clock:()=>number=Date.now){
    if(wrapKey.length!==32||!Array.isArray(scopeData)||!scopeData.length||scopeData.length>1000)throw invalid();
    for(const raw of scopeData){
      const v=object(raw);exact(v,["instanceId","credentialHash"]);
      const id=instanceId(v.instanceId),h=hash(v.credentialHash);
      if(this.scopes.has(id)||[...this.scopes.values()].includes(h))throw invalid();
      this.scopes.set(id,h);
    }
  }
  private user(id:string,v:unknown){
    // Retain only a per-NPP pseudonym, never a Neon session or customer profile.
    return createHmac("sha256",this.wrapKey).update(JSON.stringify([id,subject(v)])).digest("hex");
  }
  private box(token:string,id:string,revision:number){
    const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",this.wrapKey,iv);
    c.setAAD(Buffer.from(JSON.stringify([id,revision])));
    const bytes=Buffer.concat([c.update(token,"utf8"),c.final()]);
    return Buffer.concat([iv,c.getAuthTag(),bytes]).toString("base64url");
  }
  private unbox(box:string,id:string,revision:number){
    const b=Buffer.from(box,"base64url"),c=createDecipheriv("aes-256-gcm",this.wrapKey,b.subarray(0,12));
    c.setAAD(Buffer.from(JSON.stringify([id,revision])));c.setAuthTag(b.subarray(12,28));
    return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString("utf8");
  }
  private proof(b:Record<string,unknown>,endpoint:string,instance:string,requestId:string){
    const install=hash(b.installationId),publicKey=b64(b.publicKey,200);
    const keyBytes=Buffer.from(publicKey,"base64url");
    if(createHash("sha256").update(keyBytes).digest("hex")!==install)throw denied();
    const key=createPublicKey({key:keyBytes,format:"der",type:"spki"});
    if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1")throw denied();
    const userId=subject(b.userId),revision=integer(b.expectedRevision,0);
    const token=endpoint==="register"?string(b.token,4096):null;
    if(token!==null&&!/^[A-Za-z0-9:_-]{20,4096}$/.test(token))throw invalid();
    // Sign a canonical array with the app installation's private P-256 key.
    // A previous NPP can see a signed claim but cannot forge a switch to itself.
    const message=JSON.stringify(["fbmn-relay-v1",endpoint,instance,requestId,b.issuedAt,install,userId,revision,token]);
    if(!verify("sha256",Buffer.from(message),key,Buffer.from(b64(b.signature,200),"base64url")))throw denied();
    return {install,publicKey,userHash:this.user(instance,userId),revision,token};
  }
  private async tx<T>(work:(tx:Transaction)=>Promise<T>):Promise<T>{
    const tx=await this.db.transaction("write");
    try{const result=await work(tx);await tx.commit();return result;}
    catch(e){await tx.rollback().catch(()=>{});throw e;}finally{tx.close();}
  }
  async call(endpoint:string,raw:unknown,bearer:string){
    const b=object(raw);
    const common=["instanceId","requestId","issuedAt","userId","installationId"];
    if(["register","revoke","status"].includes(endpoint))
      exact(b,[...common,"publicKey","expectedRevision","signature",...(endpoint==="register"?["token"]:[])]);
    else if(endpoint==="enqueue")exact(b,[...common,"bindingRevision","deliveryId"]);
    else throw missing();
    const id=instanceId(b.instanceId),requestId=identifier(b.requestId),now=this.clock(),issued=instant(b.issuedAt).getTime();
    if(Math.abs(now-issued)>minute||!matches(secret(bearer),this.scopes.get(id)))throw denied();
    this.limits.check(id,180,now);
    if(["register","revoke","status"].includes(endpoint)){
      const p=this.proof(b,endpoint,id,requestId);
      return this.tx(async tx=>{
        await this.receipt(tx,id,requestId,now);
        const row=(await tx.execute({sql:"SELECT * FROM relay_registration WHERE installation_id=?",args:[p.install]})).rows[0];
        if(row&&row.public_key!==p.publicKey)throw conflict();
        // A fresh signed status request recovers a lost registration response
        // without revealing the previous NPP, user or raw token.
        if(endpoint==="status")return {bindingRevision:row?Number(row.revision):0,active:!!row&&row.instance_id===id&&row.user_hash===p.userHash&&Number(row.active)===1};
        if((row?Number(row.revision):0)!==p.revision)throw conflict();
        const revision=integer(p.revision+1);
        if(endpoint==="revoke"){
          if(!row||row.instance_id!==id||row.user_hash!==p.userHash||Number(row.active)!==1)throw conflict();
          await tx.execute({sql:"UPDATE relay_registration SET active=0,token_box=NULL,revision=?,updated_at=? WHERE installation_id=?",args:[revision,now,p.install]});
        }else{
          const token=p.token!,tokenHash=digest(token);
          const bound=(await tx.execute({sql:"SELECT installation_id FROM relay_token_claim WHERE token_hash=?",args:[tokenHash]})).rows[0];
          if(bound&&bound.installation_id!==p.install)throw conflict();
          await tx.execute({sql:"INSERT OR IGNORE INTO relay_token_claim(token_hash,installation_id) VALUES(?,?)",args:[tokenHash,p.install]});
          // Signed compare-and-swap supports explicit NPP switch and token
          // rotation. Old epoch deliveries no longer match the registration.
          await tx.execute({sql:"INSERT INTO relay_registration(installation_id,public_key,instance_id,user_hash,token_hash,token_box,revision,active,updated_at) VALUES (?,?,?,?,?,?,?,1,?) ON CONFLICT(installation_id) DO UPDATE SET instance_id=excluded.instance_id,user_hash=excluded.user_hash,token_hash=excluded.token_hash,token_box=excluded.token_box,revision=excluded.revision,active=1,updated_at=excluded.updated_at",
            args:[p.install,p.publicKey,id,p.userHash,tokenHash,this.box(token,p.install,revision),revision,now]});
        }
        return {bindingRevision:revision,active:endpoint==="register"};
      });
    }
    const install=hash(b.installationId),userHash=this.user(id,b.userId),revision=integer(b.bindingRevision),deliveryId=identifier(b.deliveryId);
    this.limits.check(id+":"+userHash,30,now);
    return this.tx(async tx=>{
      await this.receipt(tx,id,requestId,now);
      const row=(await tx.execute({sql:"SELECT * FROM relay_registration WHERE installation_id=? AND instance_id=? AND user_hash=? AND revision=? AND active=1",
        args:[install,id,userHash,revision]})).rows[0];
      if(!row)throw missing();
      const prior=(await tx.execute({sql:"SELECT * FROM relay_delivery WHERE instance_id=? AND delivery_id=?",args:[id,deliveryId]})).rows[0];
      if(prior){
        if(prior.installation_id!==install||prior.user_hash!==userHash||Number(prior.revision)!==revision)throw conflict();
        return {state:String(prior.state)};
      }
      await tx.execute({sql:"INSERT INTO relay_delivery(instance_id,delivery_id,installation_id,user_hash,revision,state,expires_at) VALUES (?,?,?,?,?,'PENDING',?)",
        args:[id,deliveryId,install,userHash,revision,now+10*minute]});
      return {state:"PENDING"};
    });
  }
  private async receipt(tx:Transaction,id:string,requestId:string,now:number){
    await tx.execute({sql:"DELETE FROM relay_request WHERE expires_at<=?",args:[now]});
    const old=(await tx.execute({sql:"SELECT request_id FROM relay_request WHERE instance_id=? AND request_id=?",args:[id,requestId]})).rows[0];
    if(old)throw conflict();
    await tx.execute({sql:"INSERT INTO relay_request(instance_id,request_id,expires_at) VALUES(?,?,?)",args:[id,requestId,now+2*minute]});
  }
  async drainOnce(){
    const now=this.clock();
    const job=await this.tx(async tx=>{
      await tx.execute({sql:"UPDATE relay_delivery SET state='CANCELED' WHERE expires_at<=? AND state IN ('PENDING','SENDING')",args:[now]});
      const row=(await tx.execute({sql:"SELECT * FROM relay_delivery WHERE state IN ('PENDING','SENDING') AND lease_until<=? AND expires_at>? ORDER BY expires_at LIMIT 1",args:[now,now]})).rows[0];
      if(!row)return null;
      const reg=(await tx.execute({sql:"SELECT * FROM relay_registration WHERE installation_id=? AND instance_id=? AND user_hash=? AND revision=? AND active=1",
        args:[String(row.installation_id),String(row.instance_id),String(row.user_hash),Number(row.revision)]})).rows[0];
      if(!reg||!reg.token_box||!this.scopes.has(String(row.instance_id))||Number(row.attempts)>=4){
        await tx.execute({sql:"UPDATE relay_delivery SET state='CANCELED' WHERE instance_id=? AND delivery_id=?",args:[String(row.instance_id),String(row.delivery_id)]});
        return null;
      }
      await tx.execute({sql:"UPDATE relay_delivery SET state='SENDING',attempts=attempts+1,lease_until=? WHERE instance_id=? AND delivery_id=?",
        args:[now+30000,String(row.instance_id),String(row.delivery_id)]});
      return {row,reg,lease:now+30000};
    });
    if(!job)return false;
    const {row,reg,lease}=job,id=String(row.instance_id),install=String(row.installation_id),revision=Number(row.revision);
    let result:"accepted"|"unregistered"|"retry"="retry";
    try{
      result=await this.sender({token:this.unbox(String(reg.token_box),install,revision),instanceId:id,bindingRevision:revision});
    }catch{}
    await this.tx(async tx=>{
      await tx.execute({sql:"UPDATE relay_delivery SET state=?,lease_until=? WHERE instance_id=? AND delivery_id=? AND state='SENDING' AND lease_until=?",
        args:[result==="accepted"?"ACCEPTED":result==="unregistered"?"CANCELED":"PENDING",result==="retry"?this.clock()+30000:0,id,String(row.delivery_id),lease]});
      if(result==="unregistered")
        await tx.execute({sql:"UPDATE relay_registration SET active=0,token_box=NULL,revision=revision+1 WHERE installation_id=? AND instance_id=? AND revision=?",args:[install,id,revision]});
      // Generic payloads in-flight across an NPP switch are ignored by the
      // client using instanceId + bindingRevision. No business data leaves relay.
    });
    return true;
  }
}
export function relayService(relay:Relay){
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method!=="POST"||!path.startsWith("/v1/relay/"))throw missing();
    if(!bearer)throw denied();
    return relay.call(path.slice("/v1/relay/".length),body,bearer);
  });
}
