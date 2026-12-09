import type {PrismaClient,Instance} from "@prisma/client";
import {object,exact,string,identifier,instanceId,integer,email,boolean,instant,secret,digest,matches,inventoryFor,sameTargets,invalid,conflict,denied} from "./validation";
import {audit,commandView,expected,owner,initialOwner,pendingOwner,type Owner,type PendingOwner} from "./registry";

const baseKeys=["protocolVersion","instanceId","requestId","credentialId","generation"];
const fields:Record<string,string[]>={confirm:[],enroll:["credential","schemaVersion","inventory"],rotate:["nextCredentialId","nextCredential","nextGeneration"],
  heartbeat:["schemaVersion","inventory","buildSha","apiVersion","cursor","paused","accessRevision","owner","pendingOwner"],
  poll:["cursor"],ack:["commandId","revision","status","errorCode"]};
export class Connector {
  constructor(readonly db:PrismaClient,readonly clock:()=>Date=()=>new Date()){}
  async call(endpoint:string,raw:unknown,bearer:string){
    if(!Object.hasOwn(fields,endpoint))throw invalid();
    const b=object(raw);exact(b,[...baseKeys,...fields[endpoint]!]);
    if(b.protocolVersion!==1)throw invalid();
    const id=instanceId(b.instanceId),requestId=identifier(b.requestId),credentialId=identifier(b.credentialId),generation=integer(b.generation);
    const auth=secret(bearer),now=this.clock();
    const header={protocolVersion:1,instanceId:id,requestId,credentialId,generation};
    return this.db.$transaction(async tx=>{
      const n=await tx.instance.findUnique({where:{id}});
      if(!n)throw denied();
      if(endpoint==="enroll"){
        if(n.enrolledAt||n.generation!==0||generation!==1||!n.pairExpiresAt||n.pairExpiresAt<=now||!matches(auth,n.pairHash))throw denied();
        if(b.schemaVersion!==1||!sameTargets(expected(n),inventoryFor(b.inventory)))throw conflict();
        const hash=digest(secret(b.credential));
        if(matches(auth,hash))throw conflict();
        const changed=await tx.instance.updateMany({where:{id,generation:0,enrolledAt:null,pairHash:n.pairHash},data:{
          generation:1,credentialId,credentialHash:hash,pairHash:null,pairExpiresAt:null,enrolledAt:now}});
        if(changed.count!==1)throw conflict();
        await audit(tx,id,"connector","ENROLLED");
        return {...header,ok:true};
      }
      if(!n.enrolledAt||credentialId!==n.credentialId||generation!==n.generation||!matches(auth,n.credentialHash))throw denied();
      // All authenticated requests except read-only confirm consume an ID. The
      // client retries lost replies with fresh IDs; command ACK is independently idempotent.
      if(endpoint!=="confirm"){
        await tx.requestReceipt.deleteMany({where:{instanceId:id,expiresAt:{lte:now}}});
        const old=await tx.requestReceipt.findUnique({where:{instanceId_requestId:{instanceId:id,requestId}}});
        if(old)throw conflict();
        await tx.requestReceipt.create({data:{instanceId:id,requestId,fingerprint:digest(endpoint),expiresAt:new Date(now.getTime()+86400000)}});
      }
      if(endpoint==="confirm")return {...header,ok:true};
      if(endpoint==="rotate"){
        const nextCredentialId=identifier(b.nextCredentialId),nextGeneration=integer(b.nextGeneration),hash=digest(secret(b.nextCredential));
        if(nextGeneration!==generation+1||nextCredentialId===credentialId||hash===n.credentialHash)throw conflict();
        const changed=await tx.instance.updateMany({where:{id,credentialId,generation},data:{credentialId:nextCredentialId,credentialHash:hash,generation:nextGeneration}});
        if(changed.count!==1)throw conflict();
        await audit(tx,id,"connector","ROTATED",{generation:nextGeneration});
        return {...header,ok:true,nextCredentialId};
      }
      if(endpoint==="heartbeat"){
        if(b.schemaVersion!==1||b.apiVersion!==1||typeof b.buildSha!=="string"||!/^[a-f0-9]{40}$/.test(b.buildSha))throw invalid();
        const inventory=inventoryFor(b.inventory);
        if(!sameTargets(expected(n),inventory)||integer(b.cursor,0)!==n.cursor)throw conflict();
        const paused=boolean(b.paused),accessRevision=integer(b.accessRevision);
        if(accessRevision<n.accessRevision)throw conflict();
        let actual:Owner|null=null,pending:PendingOwner|null=null;
        if(b.owner!==null){
          const v=object(b.owner);exact(v,["id","email","active"]);actual={id:identifier(v.id),email:email(v.email),active:boolean(v.active)};
        }
        if(b.pendingOwner!==null){
          const v=object(b.pendingOwner);exact(v,["commandId","expiresAt"]);
          pending={commandId:identifier(v.commandId),expiresAt:instant(v.expiresAt).toISOString()};
          const cmd=await tx.command.findUnique({where:{id:pending.commandId}});
          if(!cmd||cmd.instanceId!==id||cmd.status!=="APPLIED"||!["OWNER_INVITE","OWNER_REPLACE"].includes(cmd.type)||
            JSON.parse(cmd.payloadJson).claimUntil!==pending.expiresAt)throw conflict();
        }
        const previous=owner(n);
        const first=!n.lastHeartbeat&&n.cursor===0;
        const attested=initialOwner(n);
        if(first){
          if(!paused||pending)throw conflict();
          if(attested){
            if(Date.parse(attested.expiresAt)<=now.getTime()||!actual||actual.id!==attested.id||
              actual.email!==attested.email||actual.active!==attested.active)throw conflict();
            await audit(tx,id,"connector","INITIAL_OWNER_OBSERVED",{ownerId:actual.id,active:actual.active});
          }else if(actual)throw conflict();
        }else if(actual?.id!==previous?.id){
          // An actual new Owner must correspond to a previously acknowledged,
          // exact-email invitation, never a free-form assertion from another NPP.
          if(!actual)throw conflict();
          const latest=await tx.command.findFirst({where:{instanceId:id,type:{in:["OWNER_INVITE","OWNER_REPLACE"]},status:"APPLIED"},orderBy:{revision:"desc"}});
          if(!latest||JSON.parse(latest.payloadJson).email!==actual.email||JSON.parse(latest.payloadJson).expectedOwnerId!==(previous?.id??null))throw conflict();
          await audit(tx,id,"connector","OWNER_OBSERVED",{commandId:latest.id,ownerId:actual.id});
        }else if(actual&&previous&&actual.email!==previous.email)throw conflict();
        await tx.instance.update({where:{id},data:{observedJson:JSON.stringify(inventory),lastHeartbeat:now,buildSha:b.buildSha,
          actualPaused:paused,accessRevision,heartbeatCursor:n.cursor,ownerJson:actual?JSON.stringify(actual):null,pendingOwnerJson:pending?JSON.stringify(pending):null,
          ...(first?{initialOwnerJson:null}:{})}});
        return {...header,ok:true};
      }
      if(endpoint==="poll"){
        const cursor=integer(b.cursor,0);if(cursor!==n.cursor)throw conflict();
        const next=await tx.command.findUnique({where:{instanceId_revision:{instanceId:id,revision:cursor+1}}});
        // Expired commands are still delivered: the NPP records durable FAILED
        // receipts so neither side skips a sequence revision.
        if(next&&next.status!=="PENDING")throw conflict();
        return {...header,ok:true,command:next?commandView(next):null};
      }
      if(endpoint==="ack"){
        const commandId=identifier(b.commandId),revision=integer(b.revision),status=string(b.status,16);
        const errorCode=b.errorCode===null?null:identifier(b.errorCode);
        if(!["APPLIED","FAILED"].includes(status)||(status==="APPLIED")!==(errorCode===null))throw invalid();
        if(errorCode&&!["expired","access_revision_conflict","owner_not_ready","owner_conflict","owner_identity_conflict"].includes(errorCode))throw invalid();
        const cmd=await tx.command.findUnique({where:{id:commandId}});
        if(!cmd||cmd.instanceId!==id||cmd.revision!==revision)throw conflict();
        if(cmd.status!=="PENDING"){
          if(cmd.status!==status||cmd.errorCode!==errorCode)throw conflict();
          return {...header,ok:true};
        }
        if(revision!==n.cursor+1)throw conflict();
        const moved=await tx.instance.updateMany({where:{id,cursor:revision-1},data:{cursor:revision}});
        if(moved.count!==1)throw conflict();
        await tx.command.update({where:{id:commandId},data:{status,errorCode,ackAt:now}});
        await audit(tx,id,"connector","COMMAND_ACK",{commandId,revision,status,errorCode});
        return {...header,ok:true};
      }
      throw invalid();
    });
  }
}
