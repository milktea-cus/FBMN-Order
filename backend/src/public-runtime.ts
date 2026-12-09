import {lstatSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {inventoryFor,type Metadata} from "./control-connector";
import {object,exact} from "./control-commands";
import {parseImageOrigin,readDatabaseUrl} from "./config";
const invalid=()=>Error("Invalid or conflicting public instance configuration");
export type PublicProfile={schemaVersion:1;instanceId:string;controlOrigin:string;inventory:Metadata};

export function readPublicProfile(raw:unknown):PublicProfile{
  try{
    const b=object(raw);exact(b,["schemaVersion","instanceId","controlOrigin","inventory"]);
    if(b.schemaVersion!==1||typeof b.instanceId!=="string"||!/^[a-z][a-z0-9-]{1,62}$/.test(b.instanceId)||
      typeof b.controlOrigin!=="string"||!parseImageOrigin(b.controlOrigin))throw invalid();
    const m=inventoryFor(b.inventory);
    for(const key of ["prismaWorkspaceId","prismaProjectId","prismaServiceId","repoOwnerType","releaseActorId",
      "databaseProjectId","databaseId","neonProjectId","cloudflareAccountId","pagesProject","imageWorker","imageBucket",
      "releaseWorker","releaseBucket","imageOrigin","releaseOrigin","firebaseAdminProjectId","firebaseAdminAppId","adminSignerSha256"])
      if(!Object.hasOwn(m,key))throw invalid();
    const origins=[m.apiOrigin,m.pagesOrigin,m.imageOrigin,m.releaseOrigin,new URL(String(m.neonAuthUrl)).origin,b.controlOrigin];
    if(new Set(origins).size!==6||m.imageBucket===m.releaseBucket||m.imageWorker===m.releaseWorker)throw invalid();
    return {schemaVersion:1,instanceId:b.instanceId,controlOrigin:b.controlOrigin,inventory:m};
  }catch{throw invalid();}
}
function stable(m:Metadata){return JSON.stringify(Object.entries(m).sort(([a],[b])=>a.localeCompare(b)));}

// Public actual targets only. Never synthesize expected-target policy, production
// enablement, build provenance, provider credentials or the connector wrapping key.
export function applyPublicProfile(env:NodeJS.ProcessEnv,raw:unknown):NodeJS.ProcessEnv{
  const p=readPublicProfile(raw),m=p.inventory;
  // The credential recipient must be independently pinned in protected runtime
  // configuration. A public artifact cannot bootstrap this trust, even on the
  // first enrollment of a fresh database. Reject before any connector preparation.
  if(env.FBMN_CONTROL_ORIGIN?.trim()!==p.controlOrigin)throw invalid();
  const values:Record<string,string>={
    DATABASE_URL:String(m.tursoUrl),FBMN_INSTANCE_ID:p.instanceId,NEON_AUTH_BASE_URL:String(m.neonAuthUrl),
    FBMN_AUTH_ORIGIN:String(m.pagesOrigin),FBMN_IMAGE_ORIGIN:String(m.imageOrigin),
    FBMN_ADMIN_FIREBASE_PROJECT_ID:String(m.firebaseAdminProjectId),FBMN_CONTROL_ORIGIN:p.controlOrigin,
    FBMN_CONTROL_INVENTORY_JSON:JSON.stringify(m),
  };
  if(env.DATABASE_URL!==undefined||env.TURSO_DATABASE_URL!==undefined){
    if(readDatabaseUrl(env)!==values.DATABASE_URL)throw invalid();
  }
  for(const [key,value] of Object.entries(values)){
    const prior=env[key];if(prior===undefined)continue;
    if(key==="FBMN_CONTROL_INVENTORY_JSON"){
      try{if(prior.length>16384||stable(inventoryFor(JSON.parse(prior)))!==stable(m))throw invalid();}catch{throw invalid();}
    }else if(prior.trim()!==value)throw invalid();
  }
  return {...env,...values};
}
export function loadPublicRuntime(env:NodeJS.ProcessEnv,path=resolve(__dirname,"../instance.public.json")):NodeJS.ProcessEnv{
  // Local/CI must keep their explicitly isolated file: DBs. A production profile
  // in a checkout must never silently redirect a developer or test to Turso.
  if(env.NODE_ENV!=="production")return {...env};
  let stat;
  try{stat=lstatSync(path);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return {...env};throw invalid();}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)throw invalid();
  try{return applyPublicProfile(env,JSON.parse(readFileSync(path,"utf8")));}catch{throw invalid();}
}
