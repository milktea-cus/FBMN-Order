import {isIP} from "node:net";
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";

export class Fault extends Error { constructor(readonly status:number,readonly code:string){super(code);} }
export const invalid=()=>new Fault(400,"invalid_request");
export const conflict=()=>new Fault(409,"state_conflict");
export const denied=()=>new Fault(401,"unauthorized");
export const missing=()=>new Fault(404,"not_found");
export function object(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw invalid();
  return v as Record<string,unknown>;
}
export function exact(v:Record<string,unknown>,keys:readonly string[]){
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw invalid();
}
export function string(v:unknown,max=200):string{
  if(typeof v!=="string"||!v||v.length>max||v.trim()!==v||/[\x00-\x1f\x7f]/.test(v))throw invalid();
  return v;
}
export function integer(v:unknown,min=1):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>2147483647)throw invalid();
  return v;
}
export function identifier(v:unknown):string{
  const s=string(v,100);if(!/^[A-Za-z0-9_-]+$/.test(s))throw invalid();return s;
}
export function instanceId(v:unknown):string{
  const s=string(v,63);if(!/^[a-z][a-z0-9-]{1,62}$/.test(s))throw invalid();return s;
}
export function email(v:unknown):string{
  const s=string(v,254);if(s!==s.toLowerCase()||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))throw invalid();return s;
}
export function subject(v:unknown):string{
  const s=string(v,200);if(/\s/.test(s))throw invalid();return s;
}
export function boolean(v:unknown):boolean{if(typeof v!=="boolean")throw invalid();return v;}
export function instant(v:unknown):Date{
  const s=string(v,24),n=Date.parse(s);
  if(!Number.isFinite(n)||new Date(n).toISOString()!==s)throw invalid();
  return new Date(n);
}
export function secret(v:unknown):string{
  if(typeof v!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(v)||Buffer.from(v,"base64url").toString("base64url")!==v)throw invalid();
  return v;
}
export const newSecret=()=>randomBytes(32).toString("base64url");
export const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
export function matches(s:string,hash:string|null|undefined):boolean{
  return !!hash&&/^[a-f0-9]{64}$/.test(hash)&&timingSafeEqual(Buffer.from(digest(s),"hex"),Buffer.from(hash,"hex"));
}
export function code(v:unknown):string{
  const s=string(v,48);if(!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(s))throw invalid();return s;
}
export const newCode=()=>randomBytes(12).toString("hex").toUpperCase();
export function validOrigin(v:string):boolean{
  try{
    const u=new URL(v);
    return v===u.origin&&u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(u.hostname)&&!isIP(u.hostname)&&
      u.hostname.split(".").every(l=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))&&
      /^[a-z]/.test(u.hostname.split(".").at(-1)!)&&
      !/\.(localhost|local|internal|invalid|test)$/.test(u.hostname)&&
      !/tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(v);
  }catch{return false;}
}
export type Metadata=Record<string,string|number>;
const id=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export function checkedOrigin(v:unknown):string {
  if(typeof v!=="string"||!validOrigin(v))throw invalid();
  return v;
}
export function inventoryFor(v:unknown):Metadata {
  const raw=object(v);
  const out:Metadata={};
  const numbers=["repoId","repoOwnerId","releaseIssue"];
  const origins=["apiOrigin","pagesOrigin","imageOrigin","releaseOrigin"];
  const ids=["prismaProjectId","prismaServiceId","pagesProject","imageWorker","imageBucket","releaseWorker","releaseBucket",
    "neonProjectId","firebaseAdminProjectId","databaseProjectId","databaseId","backupReference"];
  const allowed=new Set([...numbers,...origins,...ids,"repoFullName","displayName","tursoUrl","neonAuthUrl",
    "cloudflareAccountId","adminApplicationId","adminSignerSha256","firebaseAdminAppId","adminVersion","backupStatus","backupAt"]);
  for(const [k,x] of Object.entries(raw)){
    if(!allowed.has(k))throw invalid();
    if(numbers.includes(k)){
      if(typeof x!=="number"||!Number.isSafeInteger(x)||x<1)throw invalid();
      out[k]=x;continue;
    }
    if(origins.includes(k)){out[k]=checkedOrigin(x);continue;}
    if(typeof x!=="string"||!x||x.length>256||/[\x00-\x1f\x7f]/.test(x))throw invalid();
    let ok=false;
    if(ids.includes(k))ok=id.test(x);
    else if(k==="repoFullName")ok=/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(x);
    else if(k==="displayName")ok=x.length<=100&&x===x.trim();
    else if(k==="tursoUrl")ok=/^libsql:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.turso\.io$/.test(x);
    // Match readNeonConfig's supported provider host/path forms, retaining
    // canonical HTTPS syntax (no userinfo, port, query or fragment).
    else if(k==="neonAuthUrl")ok=/^https:\/\/[a-z0-9-]+\.neonauth\.[a-z0-9.-]+\.neon\.(tech|build)\/[a-zA-Z0-9_-]+\/auth\/?$/.test(x);
    else if(k==="cloudflareAccountId")ok=/^[a-f0-9]{32}$/.test(x);
    else if(k==="adminApplicationId")ok=/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(x)&&!["vn.fbmn.order","vn.fbmn.control"].includes(x);
    else if(k==="adminSignerSha256")ok=/^[a-f0-9]{64}$/.test(x);
    else if(k==="firebaseAdminAppId")ok=/^1:\d+:android:[a-f0-9]+$/.test(x);
    else if(k==="adminVersion")ok=/^\d+(?:\.\d+){0,3}(?:\+\d+)?$/.test(x);
    else if(k==="backupStatus")ok=["verified","unverified","failed"].includes(x);
    else if(k==="backupAt")ok=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x));
    if(!ok||/tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(x))throw invalid();
    out[k]=x;
  }
  for(const k of ["repoId","repoOwnerId","releaseIssue","repoFullName","displayName","apiOrigin","pagesOrigin","tursoUrl","neonAuthUrl","adminApplicationId"])
    if(!Object.hasOwn(out,k))throw invalid();
  return out;
}

const dynamic=new Set(["adminVersion","backupReference","backupStatus","backupAt"]);
export function sameTargets(expected:Metadata,observed:Metadata){
  const keys=new Set([...Object.keys(expected),...Object.keys(observed)]);
  return [...keys].every(k=>dynamic.has(k)||expected[k]===observed[k]);
}
export function readyInventory(m:Metadata){
  // Every route-critical target and independent provider identity is required.
  for(const k of ["imageOrigin","releaseOrigin","prismaProjectId","prismaServiceId","databaseProjectId","databaseId",
    "cloudflareAccountId","pagesProject","imageWorker","imageBucket","releaseWorker","releaseBucket","neonProjectId",
    "firebaseAdminProjectId","firebaseAdminAppId","adminSignerSha256"])
    if(!Object.hasOwn(m,k))throw invalid();
  if(new Set([m.apiOrigin,m.pagesOrigin,m.imageOrigin,m.releaseOrigin,new URL(String(m.neonAuthUrl)).origin]).size!==5||
     m.imageBucket===m.releaseBucket||m.imageWorker===m.releaseWorker)throw invalid();
  if(String(m.displayName).length>80)throw invalid();
  return m;
}
export function publicLogo(v:unknown):string|null{
  if(v===null)return null;
  const s=string(v,240);
  if(!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.(webp|png|jpg|jpeg)$/.test(s))throw invalid();
  return s;
}
export function resources(m:Metadata){
  // Account IDs may be shared by provider design; resources within them may not.
  return [
    "repo:"+m.repoId,"repo-name:"+String(m.repoFullName).toLowerCase(),
    "prisma-project:"+m.prismaProjectId,"prisma-service:"+m.prismaServiceId,
    "db:"+m.databaseId,"db-url:"+m.tursoUrl,
    "neon-project:"+m.neonProjectId,"neon-url:"+String(m.neonAuthUrl).replace(/\/$/,""),
    "firebase:"+m.firebaseAdminProjectId,"firebase-app:"+m.firebaseAdminAppId,
    "android:"+m.adminApplicationId,"signer:"+m.adminSignerSha256,
    ...["apiOrigin","pagesOrigin","imageOrigin","releaseOrigin"].map(k=>"origin:"+m[k]),
    ...["pagesProject","imageWorker","releaseWorker","imageBucket","releaseBucket"].map(k=>k.replace(/^(image|release)/,"")+":"+m.cloudflareAccountId+":"+m[k]),
  ];
}
