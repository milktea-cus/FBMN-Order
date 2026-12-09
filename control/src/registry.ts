import {randomUUID} from "node:crypto";
import type {Prisma,PrismaClient,Instance,Command} from "@prisma/client";
import {object,exact,string,identifier,instanceId,integer,email,subject,boolean,code,newCode,newSecret,digest,publicLogo,readyInventory,inventoryFor,resources,invalid,conflict,missing,checkedOrigin,type Metadata} from "./validation";

export type Tx=Prisma.TransactionClient;
export type Actor={subject:string;email:string};
export type Owner={id:string;email:string;active:boolean};
export type PendingOwner={commandId:string;expiresAt:string};
export type InitialOwner=Owner&{expiresAt:string};
export const fresh=(n:Instance,now:Date)=>!!n.lastHeartbeat&&now.getTime()-n.lastHeartbeat.getTime()<=90000;
export function owner(n:Instance):Owner|null{return n.ownerJson?JSON.parse(n.ownerJson):null;}
export function pendingOwner(n:Instance):PendingOwner|null{return n.pendingOwnerJson?JSON.parse(n.pendingOwnerJson):null;}
export function initialOwner(n:Instance):InitialOwner|null{return n.initialOwnerJson?JSON.parse(n.initialOwnerJson):null;}
export function expected(n:Instance):Metadata{return inventoryFor(JSON.parse(n.expectedJson));}
export async function getInstance(tx:Tx,id:string){
  const n=await tx.instance.findUnique({where:{id}});if(!n)throw missing();return n;
}
export async function audit(tx:Tx,id:string,actor:string,kind:string,detail:Record<string,unknown>={}){
  await tx.audit.create({data:{instanceId:id,actor,kind,detail:JSON.stringify(detail)}});
}
export function commandView(c:Command){
  return {commandId:c.id,instanceId:c.instanceId,revision:c.revision,type:c.type,
    issuedAt:c.issuedAt.toISOString(),expiresAt:c.expiresAt.toISOString(),payload:JSON.parse(c.payloadJson)};
}
function consoleLinks(m:Metadata){
  const cf="https://dash.cloudflare.com/"+m.cloudflareAccountId;
  return {repo:"https://github.com/"+m.repoFullName,issue:"https://github.com/"+m.repoFullName+"/issues/"+m.releaseIssue,
    prisma:"https://console.prisma.io/"+m.prismaProjectId+"/dashboard",turso:"https://app.turso.tech/",
    cloudflare:cf,pages:cf+"/pages",r2:cf+"/r2/overview",workers:cf+"/workers-and-pages",
    neon:"https://console.neon.tech/app/projects/"+m.neonProjectId,
    firebase:"https://console.firebase.google.com/project/"+m.firebaseAdminProjectId+"/overview"};
}
export function view(n:Instance,now=new Date()){
  const inventory=expected(n);
  return {id:n.id,inventory,observed:n.observedJson?JSON.parse(n.observedJson):null,
    verification:{source:"operator_verified_manifest",at:n.verifiedAt,by:n.verifiedBy,evidence:n.evidence},
    contact:n.contact,logoKey:n.logoKey,enrolled:!!n.enrolledAt,credentialId:n.credentialId,generation:n.generation,
    relayGeneration:n.relayGeneration,connection:fresh(n,now)?"ONLINE":n.enrolledAt?"OFFLINE":"UNPAIRED",
    heartbeat:n.lastHeartbeat,buildSha:n.buildSha,actualPaused:n.actualPaused,desiredPaused:n.desiredPaused,
    accessRevision:n.accessRevision,cursor:n.cursor,heartbeatCursor:n.heartbeatCursor,owner:owner(n),pendingOwner:pendingOwner(n),initialOwnerAttestation:initialOwner(n),console:consoleLinks(inventory)};
}
export class Registry {
  constructor(readonly db:PrismaClient,readonly linkOrigin:string,readonly clock:()=>Date=()=>new Date()){}
  async create(raw:unknown,actor:Actor){
    const b=object(raw);exact(b,["instanceId","inventory","verificationRef","logoKey","contact"]);
    const id=instanceId(b.instanceId),m=readyInventory(inventoryFor(b.inventory)),ref=identifier(b.verificationRef);
    const logoKey=publicLogo(b.logoKey),contact=b.contact===null?null:string(b.contact,200);
    // Independent proof must have been checked by the platform operator; this is
    // an attestation, NOT an automatic provider API ownership verification.
    const now=this.clock(),route=newCode();
    return this.db.$transaction(async tx=>{
      if(await tx.instance.count()>=1000||await tx.instance.findUnique({where:{id}}))throw conflict();
      const keys=resources(m);
      if(new Set(keys).size!==keys.length||await tx.resource.findFirst({where:{key:{in:keys}}}))throw conflict();
      const n=await tx.instance.create({data:{id,expectedJson:JSON.stringify(m),verifiedAt:now,verifiedBy:actor.subject,evidence:ref,logoKey,contact}});
      await tx.resource.createMany({data:keys.map(key=>({key,instanceId:id}))});
      await tx.routeCode.create({data:{code:route,instanceId:id,revision:1}});
      await audit(tx,id,actor.subject,"CREATE",{verificationRef:ref});
      return {...view(n,now),route:{code:route,state:"PENDING",link:this.linkOrigin+"/npp/"+route,revision:1}};
    });
  }
  async list(query:string="",offset=0,filter="ALL"){
    const q=query.trim().toLowerCase();
    // Cap the registry page, no unbounded public search or enumeration.
    const rows=await this.db.instance.findMany({orderBy:{id:"asc"},take:1001});
    if(rows.length>1000)throw conflict(); // MVP registry capacity, never silently truncate.
    if(!["ALL","ONLINE","OFFLINE","UNPAIRED","PAUSED"].includes(filter))throw invalid();
    const now=this.clock();
    const routeIds=q?(await this.db.routeCode.findMany({where:{code:{contains:q.toUpperCase()},state:{in:["PENDING","ACTIVE"]}},select:{instanceId:true}})).map(r=>r.instanceId):[];
    const matches=rows.filter(n=>{
      const m=expected(n),observed=n.observedJson?JSON.parse(n.observedJson):{};
      const connection=fresh(n,now)?"ONLINE":n.enrolledAt?"OFFLINE":"UNPAIRED";
      return (filter==="ALL"||connection===filter||(filter==="PAUSED"&&(n.actualPaused||n.desiredPaused)))&&
        (!q||n.id.includes(q)||String(m.displayName).toLowerCase().includes(q)||routeIds.includes(n.id)||
        String(observed.adminVersion??m.adminVersion??"").toLowerCase().includes(q)||String(n.buildSha??"").includes(q));
    });
    return {instances:matches.slice(offset,offset+50).map(n=>view(n,now)),total:matches.length};
  }
  async detail(id:string){
    const n=await getInstance(this.db,id);
    const [routes,commands,logs]=await Promise.all([
      this.db.routeCode.findMany({where:{instanceId:id},orderBy:{revision:"desc"}}),
      this.db.command.findMany({where:{instanceId:id},orderBy:{revision:"desc"},take:100}),
      this.db.audit.findMany({where:{instanceId:id},orderBy:{createdAt:"desc"},take:100})
    ]);
    return {...view(n,this.clock()),routes:routes.map(r=>({code:r.code,state:r.state,revision:r.revision,link:this.linkOrigin+"/npp/"+r.code})),
      commands:commands.map(c=>({...commandView(c),status:c.status,errorCode:c.errorCode,ackAt:c.ackAt})),
      audit:logs.map(a=>({kind:a.kind,actor:a.actor,createdAt:a.createdAt,detail:JSON.parse(a.detail)}))};
  }
  async pairing(id:string,actor:Actor){
    const value=newSecret(),now=this.clock(),until=new Date(now.getTime()+600000);
    await this.db.$transaction(async tx=>{
      const n=await getInstance(tx,id);
      if(n.enrolledAt||n.generation!==0)throw conflict();
      await tx.instance.update({where:{id},data:{pairHash:digest(value),pairExpiresAt:until}});
      await audit(tx,id,actor.subject,"PAIR_ISSUED",{expiresAt:until.toISOString()});
    });
    // Shown only on creation. No retrieval, logging or export of the secret.
    return {enrollmentSecret:value,expiresAt:until.toISOString()};
  }
  async attestInitialOwner(id:string,raw:unknown,actor:Actor){
    const b=object(raw);exact(b,["ownerId","email","active","verificationRef"]);
    const ref=identifier(b.verificationRef),now=this.clock();
    const attestation:InitialOwner={id:identifier(b.ownerId),email:email(b.email),active:boolean(b.active),
      expiresAt:new Date(now.getTime()+600000).toISOString()};
    return this.db.$transaction(async tx=>{
      const n=await getInstance(tx,id);
      // Only onboarding an already paused, never-observed NPP. Not an Owner
      // provisioning/transfer command or a way to rewrite actual Owner state.
      if(n.lastHeartbeat||n.cursor!==0||n.ownerJson||await tx.command.findFirst({where:{instanceId:id}}))throw conflict();
      await tx.instance.update({where:{id},data:{initialOwnerJson:JSON.stringify(attestation)}});
      await audit(tx,id,actor.subject,"INITIAL_OWNER_ATTESTED",{verificationRef:ref,ownerId:attestation.id,
        active:attestation.active,expiresAt:attestation.expiresAt});
      return {initialOwnerAttestation:attestation};
    });
  }
  async enqueue(id:string,raw:unknown,actor:Actor){
    const b=object(raw);exact(b,["type","payload"]);
    const type=string(b.type,32),p=object(b.payload),now=this.clock();
    return this.db.$transaction(async tx=>{
      const n=await getInstance(tx,id);
      if(!n.enrolledAt||!n.lastHeartbeat||n.heartbeatCursor!==n.cursor||await tx.command.findFirst({where:{instanceId:id,status:"PENDING"}}))throw conflict();
      // Acknowledgement is not a heartbeat. Require fresh actual state for
      // commands that grant or restore authority; restrictive commands may queue offline.
      if(!fresh(n,now)&&!["PAUSE","OWNER_LOCK"].includes(type))throw conflict();
      const current=owner(n);
      let payload:Record<string,unknown>,desiredPaused=n.desiredPaused;
      if(type==="PAUSE"||type==="RESUME"){
        exact(p,["expectedAccessRevision"]);
        if(integer(p.expectedAccessRevision)!==n.accessRevision||type==="RESUME"&&(!current?.active||pendingOwner(n)))throw conflict();
        payload={expectedAccessRevision:n.accessRevision};desiredPaused=type==="PAUSE";
      }else if(type==="OWNER_LOCK"||type==="OWNER_UNLOCK"){
        exact(p,["expectedOwnerId"]);
        if(!current||identifier(p.expectedOwnerId)!==current.id)throw conflict();
        payload={expectedOwnerId:current.id};
      }else if(type==="OWNER_INVITE"||type==="OWNER_REPLACE"){
        exact(p,["expectedOwnerId","email","subject","verificationRef"]);
        if((type==="OWNER_INVITE")!==(!current)||p.expectedOwnerId!==(current?.id??null)||pendingOwner(n))throw conflict();
        const ref=identifier(p.verificationRef);
        // Owner identity must be attested from that NPP's provider. NPP itself
        // independently checks the exact verified subject/email and fresh session.
        payload={expectedOwnerId:current?.id??null,email:email(p.email),subject:subject(p.subject),
          claimUntil:new Date(now.getTime()+86400000).toISOString()};
        await audit(tx,id,actor.subject,"OWNER_IDENTITY_ATTESTED",{verificationRef:ref});
      }else throw invalid();
      const last=await tx.command.findFirst({where:{instanceId:id},orderBy:{revision:"desc"}});
      if((last?.revision??0)!==n.cursor)throw conflict();
      const c=await tx.command.create({data:{id:randomUUID(),instanceId:id,revision:integer(n.cursor+1),type,payloadJson:JSON.stringify(payload),
        issuedAt:now,expiresAt:new Date(now.getTime()+900000)}});
      await tx.instance.update({where:{id},data:{desiredPaused}});
      await audit(tx,id,actor.subject,"COMMAND_QUEUED",{commandId:c.id,type,revision:c.revision});
      return {...commandView(c),status:c.status};
    });
  }
  async route(id:string,raw:unknown,actor:Actor){
    const b=object(raw);exact(b,["action","expectedRevision","expectedCode","expectedState"]);const action=string(b.action,16),now=this.clock();
    const revision=integer(b.expectedRevision),expectedCode=code(b.expectedCode),state=string(b.expectedState,16);
    return this.db.$transaction(async tx=>{
      const n=await getInstance(tx,id);
      const latest=await tx.routeCode.findFirst({where:{instanceId:id},orderBy:{revision:"desc"}});
      if(!latest||latest.revision!==revision||latest.code!==expectedCode||latest.state!==state)throw conflict();
      const current=latest.state==="REVOKED"?null:latest;
      if(action==="ACTIVATE"){
        if(!current||current.state!=="PENDING"||!fresh(n,now)||!n.enrolledAt||!owner(n)?.active||
          n.actualPaused||n.desiredPaused||n.heartbeatCursor!==n.cursor||pendingOwner(n)||!n.observedJson||
          await tx.command.findFirst({where:{instanceId:id,status:"PENDING"}}))throw conflict();
        const lastResume=await tx.command.findFirst({where:{instanceId:id,type:"RESUME",status:"APPLIED"},orderBy:{revision:"desc"}});
        if(!lastResume||lastResume.revision>n.cursor)throw conflict();
        await tx.routeCode.update({where:{code:current.code},data:{state:"ACTIVE"}});
        await audit(tx,id,actor.subject,"ROUTE_ACTIVATED",{revision:current.revision});
        return {code:current.code,state:"ACTIVE",revision:current.revision};
      }
      if(!["ROTATE","REVOKE"].includes(action))throw invalid();
      if(current)await tx.routeCode.updateMany({where:{instanceId:id,state:{in:["PENDING","ACTIVE"]}},data:{state:"REVOKED"}});
      const last=await tx.routeCode.findFirst({where:{instanceId:id},orderBy:{revision:"desc"}});
      const next=action==="ROTATE"?await tx.routeCode.create({data:{code:newCode(),instanceId:id,revision:integer((last?.revision??0)+1)}}):null;
      await audit(tx,id,actor.subject,"ROUTE_"+action,{revision:next?.revision??last?.revision??0});
      return next?{code:next.code,state:next.state,revision:next.revision}:{state:"REVOKED"};
    });
  }
  async resolve(value:unknown){
    const b=object(value);exact(b,["code","protocolVersion"]);
    if(b.protocolVersion!==1)throw invalid();const c=code(b.code);
    const row=await this.db.routeCode.findUnique({where:{code:c},include:{instance:true}});
    if(!row||row.state!=="ACTIVE"||row.instance.actualPaused||row.instance.desiredPaused||!row.instance.enrolledAt)throw missing();
    const n=row.instance,m=readyInventory(expected(n)),issuer=String(m.neonAuthUrl).replace(/\/$/,"");
    // Return ONLY the public v1 Customer contract, not registry/provider IDs.
    return {route:{status:"active",instanceId:n.id,code:c,name:m.displayName,apiOrigin:m.apiOrigin,
      authOrigin:checkedOrigin(new URL(issuer).origin),authIssuer:issuer,imageOrigin:m.imageOrigin,
      ...(n.logoKey?{logoKey:n.logoKey}:{}),revision:row.revision,expiresAt:new Date(this.clock().getTime()+3600000).toISOString(),
      protocolVersion:1,apiVersion:1}};
  }
}
