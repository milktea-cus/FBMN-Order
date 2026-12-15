// Order-owned compatible production rollout. No Control API, repo, credential
// or receipt is consulted. Preserve the active NPP configuration and data.
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createPrivateKey} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {verifyLiveApiService} from './production-api-service.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
import {makeHandoffProof,launcher,orderHttpPort} from './order-handoff-boot.mjs';
import {verifyOrderReadiness} from './order-handoff-probe.mjs';
import {validatePlan,previousOrderInvitationPlan} from './first-schema-core.mjs';
import {schemaState,ensureCustomerInvitationSchema} from './catalog-unit-price-schema.mjs';
import {orderProvider} from './turso-order-provider.mjs';
import {cliResult,rows,workspace,platformCliPath} from './prisma-inventory.mjs';
import {verifyProject,verifyBranch} from './prisma-service-prepare.mjs';
import {receiptStore} from './order-runtime-receipt.mjs';

const pins=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
export const target=Object.freeze({id:pins.serviceId,projectId:pins.projectId,name:'fbmn-order',region:'ap-southeast-1',origin:pins.origin});
const need=(ok,code)=>{if(!ok)throw Error(code);};
const version=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const value=(r,code)=>{need(r?.isOk(),code);return r.value;};
const secret=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const edge=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function vapid(v){
 try{const k=JSON.parse(v);return k.kty==='EC'&&k.crv==='P-256'&&typeof k.d==='string'&&createPrivateKey({key:k,format:'jwk'}).asymmetricKeyDetails.namedCurve==='prime256v1';}
 catch{return false;}
}
export function runtimeInputs(env){
 const required={
  FBMN_ORDER_CONTROL_WRAP_KEY:secret,
  FBMN_FIRST_NPP_RELAY_TOKEN:secret,
  FBMN_ORDER_WEB_PUSH_EDGE_KEY:edge,
  FBMN_ORDER_WEB_PUSH_VAPID_JWK:vapid
 };
 for(const [name,check] of Object.entries(required))need(check(env[name]),'missing_or_invalid_'+name);
 need(env.FBMN_FIRST_NPP_RELAY_TOKEN!==env.FBMN_ORDER_CONTROL_WRAP_KEY,'order_credential_scope');
 return {FBMN_PRODUCTION_ENABLED:'true',FBMN_EXPECTED_TURSO_URL:pins.database,
  FBMN_EXPECTED_NEON_AUTH_URL:pins.neon,FBMN_EXPECTED_AUTH_ORIGIN:pins.pages,FBMN_EXPECTED_IMAGE_ORIGIN:pins.image,
  FBMN_CONTROL_ORIGIN:pins.control,FBMN_CUSTOMER_RELAY_ORIGIN:pins.relay,FBMN_CUSTOMER_RELAY_TOKEN:env.FBMN_FIRST_NPP_RELAY_TOKEN,
  FBMN_CONTROL_WRAP_KEY:env.FBMN_ORDER_CONTROL_WRAP_KEY,FBMN_WEB_PUSH_EDGE_KEY:env.FBMN_ORDER_WEB_PUSH_EDGE_KEY,
  FBMN_WEB_PUSH_VAPID_JWK:env.FBMN_ORDER_WEB_PUSH_VAPID_JWK};
}

export function candidateOrigin(raw){
 need(typeof raw==='string','order_candidate_origin');
 const u=new URL(raw.startsWith('https://')?raw:'https://'+raw);
 need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname)&&u.origin!==target.origin,'order_candidate_origin');
 return u.origin;
}
export async function inspectLive(sdk,expected=null,other=null){
 const app=value(await sdk.showApp({appId:target.id}),'order_service_read');
 const live=app.latestDeploymentId;
 verifyLiveApiService(app,target,{id:live,origin:target.origin});
 need(expected===null||live===expected,'order_live_changed');
 const history=value(await sdk.listDeployments({appId:target.id}),'order_history_read');
 need(Array.isArray(history)&&history.length<=1000&&new Set(history.map(v=>v.id)).size===history.length&&
  history.every(v=>v&&version(v.id)&&(v.serviceId==null||v.serviceId===target.id)&&typeof v.status==='string')&&
  history.some(v=>v.id===live&&v.status==='running')&&
  history.every(v=>v.id===live||v.id===other||v.status==='stopped')&&
  (other===null||history.some(v=>v.id===other)),'order_unknown_active_version');
 const d=value(await sdk.showDeployment({deploymentId:live}),'order_version_read');
 need(d.id===live&&d.serviceId===target.id&&d.status==='running','order_live_not_running');
 return live;
}
// Reconcile only a persisted SDK-owned candidate or its proven predecessor.
// Never infer authority to stop/restart a version from its presence in history.
export async function settleReceipt(sdk,record,{mode,source,recheck,ancestry,probe,inspectSchema,saveReceipt,resume,stop=stopOwnedVersion}){
 if(!record)return;
 await recheck();
 await ancestry(record.previousSource,source);
 await ancestry(record.source,source);
 const app=value(await sdk.showApp({appId:target.id}),'order_service_read');
 need(app.id===target.id&&app.projectId===target.projectId&&app.name===target.name&&app.region===target.region,'order_service_identity');
 const live=app.latestDeploymentId??null;
 let chosen,revision,other,nextStage;
 if(record.stage==='accepted'){
  chosen=record.candidate;revision=record.source;other=record.predecessor;
 }else if(record.stage==='discarded'){
  chosen=record.predecessor;revision=record.previousSource;other=record.candidate;
 }else{
  need(live===record.predecessor||live===record.candidate,'order_recovery_ambiguous');
  chosen=live;
  const promoted=live===record.candidate;
  revision=promoted?record.source:record.previousSource;
  other=promoted?record.predecessor:record.candidate;
  nextStage=promoted?'accepted':'discarded';
 }
 need(live===null||live===chosen,'order_recovery_ambiguous');
 const selected=value(await sdk.showDeployment({deploymentId:chosen}),'order_version_read');
 const extra=value(await sdk.showDeployment({deploymentId:other}),'order_version_read');
 need(selected.id===chosen&&selected.serviceId===target.id&&extra.id===other&&extra.serviceId===target.id,'order_version_identity');
 if(live===null||selected.status!=='running'){
  const pendingRetirement=record.stage==='accepted'&&extra.status==='running';
  need(mode==='deploy'&&record.stage!=='candidate'&&(extra.status==='stopped'||pendingRetirement),'order_recovery_required');
  // Never stop the predecessor to make restart possible. Its exact identity
  // is permitted only by the already accepted receipt. Retire it below only
  // after the selected successor has actually recovered stable readiness.
  await recheck();
  await resume({version:chosen,source:revision,...(pendingRetirement?{predecessor:other}:{})});
 }
 await inspectLive(sdk,chosen,other);
 let access;
 try{
  access=await probe(target.origin,revision);
  need(['running','paused'].includes(access),'order_access');
 }catch(error){
  // A fresh authorized deploy may recover a failed, selected candidate
  // only while its exact predecessor is still healthy and running.
  // Acceptance is recorded before any migration. Never roll back an
  // accepted deployment, unknown version, or ambiguous provider selection.
  if(mode!=='deploy'||record.stage!=='candidate'||live!==record.candidate||
     extra.status!=='running'||typeof inspectSchema!=='function')throw error;
  const schema=await inspectSchema();
  need(['current','previous'].includes(schema),'order_recovery_schema');
  await recheck();await inspectLive(sdk,record.candidate,record.predecessor);
  const previous=value(await sdk.showDeployment({deploymentId:record.predecessor}),'order_version_read');
  need(previous.id===record.predecessor&&previous.serviceId===target.id&&previous.status==='running','order_recovery_predecessor');
  const previousOrigin=candidateOrigin(previous.previewDomain);
  const previousAccess=await probe(previousOrigin,record.previousSource,undefined,true);
  need(['running','paused'].includes(previousAccess),'order_recovery_predecessor');
  await recheck();await inspectLive(sdk,record.candidate,record.predecessor);
  need(await inspectSchema()===schema,'order_recovery_schema');
  await recheck();
  value(await sdk.promote({appId:target.id,deploymentId:record.predecessor,timeoutSeconds:120,signal:AbortSignal.timeout(150000)}),'order_recovery_promotion_unknown');
  await inspectLive(sdk,record.predecessor,record.candidate);
  need(await probe(target.origin,record.previousSource,previousAccess)===previousAccess,'order_recovery_predecessor');
  await recheck();await inspectLive(sdk,record.predecessor,record.candidate);
  need(await inspectSchema()===schema,'order_recovery_schema');
  await stop(sdk,record.candidate,target.id,{expectedLive:record.predecessor});
  await inspectLive(sdk,record.predecessor);
  await saveReceipt('discarded',record);
  return {restored:true,version:record.predecessor,sourceSha:record.previousSource};
 }
 if(extra.status!=='stopped'||nextStage){
  need(mode==='deploy','order_recovery_required');
  await recheck();await inspectLive(sdk,chosen,other);
  // When live is already the proven candidate, persist acceptance before
  // predecessor retirement so an interrupted stop is retryable.
  if(nextStage==='accepted')await saveReceipt(nextStage,record);
  if(extra.status!=='stopped')await stop(sdk,other,target.id,{expectedLive:chosen});
  await inspectLive(sdk,chosen);
  if(nextStage==='discarded'){
   await saveReceipt(nextStage,record);
   // A candidate-stage receipt with its predecessor selected can also be
   // an interrupted restoration. Finish settlement only; never recreate
   // the discarded candidate during that same recovery command.
   return {restored:true,version:chosen,sourceSha:revision};
  }
 }
 await inspectLive(sdk,chosen);
}
export async function rollout(sdk,{source,mode,recheck,revision,ancestry,probe,inspectSchema,deploy,migrate,observeInvitation,saveReceipt=async(_,entry)=>entry,authorizeCleanup=async()=>{},stop=stopOwnedVersion,emit=()=>{}}){
 need(sha(source)&&['check','deploy'].includes(mode),'order_command');
 await recheck();
 let live=await inspectLive(sdk);
 const previous=live,prior=await revision(target.origin);
 need(sha(prior),'order_live_revision');
 await ancestry(prior,source);
 const access=await probe(target.origin,prior);
 need(['running','paused'].includes(access),'order_access');
 let state=await inspectSchema();
 need(['current','previous'].includes(state),'order_schema');
 emit({stage:'preflight',version:live,sourceSha:prior,schema:state,access});
 if(mode==='check')return {version:live,sourceSha:prior,schema:state,checkOnly:true};
 async function verifyLive(id,rev,other=null){
  await recheck();await inspectLive(sdk,id,other);
  need(await probe(target.origin,rev,access)===access,'order_access_changed');
 }
 if(prior!==source){
  await verifyLive(previous,prior);
  const d=await deploy();
  need(version(d?.deploymentId)&&d.deploymentId!==previous&&d.appId===target.id&&
   d.projectId?.replace(/^proj_/,'')===target.projectId.replace(/^proj_/,'')&&d.appName===target.name&&
   d.region===target.region&&d.promoted===false,'order_candidate_identity');
  const candidate=d.deploymentId;
  emit({stage:'candidate',version:candidate,sourceSha:source});
  let promotionAttempted=false,record=null;
  try{
   record=await saveReceipt('candidate',{predecessor:previous,previousSource:prior,candidate,source});
   await inspectLive(sdk,previous,candidate);
   const detail=value(await sdk.showDeployment({deploymentId:candidate}),'order_candidate_read');
   need(detail.id===candidate&&detail.serviceId===target.id&&detail.status!=='stopped','order_candidate_identity');
   need(await probe(candidateOrigin(detail.previewDomain),source,access)===access,'order_candidate_access');
   await verifyLive(previous,prior,candidate);
   promotionAttempted=true;
   value(await sdk.promote({appId:target.id,deploymentId:candidate,timeoutSeconds:120,signal:AbortSignal.timeout(150000)}),'order_promotion_unknown');
  }catch(error){
   // Stop only the exact SDK-returned unpromoted candidate. Once promotion
   // was attempted, the live identity is ambiguous: never auto-rollback.
   // The exact candidate was created by this already authorized owner run.
   // Cleanup revalidates actor and ownership, not the superseded main SHA.
   if(!promotionAttempted){
    await authorizeCleanup();
    await inspectLive(sdk,previous,candidate);
    need(await probe(target.origin,prior,access)===access,'order_access_changed');
    await stop(sdk,candidate,target.id,{expectedLive:previous});
    await inspectLive(sdk,previous);
    if(record)await saveReceipt('discarded',record);
   }
   throw error;
  }
  live=candidate;
  await verifyLive(live,source,previous);
  await saveReceipt('accepted',record);
  // The verified compatible runtime accepts both exact schemas. Retiring
  // its predecessor now allows safe same-SHA retries after a DDL failure.
  await stop(sdk,previous,target.id,{expectedLive:live});
  await inspectLive(sdk,live);
 }
 const exactLive=async()=>verifyLive(live,source);
 await exactLive();
 state=await inspectSchema();
 if(state==='previous'){
  await migrate(exactLive);
  state=await inspectSchema();
 }
 need(state==='current','order_schema_not_current');
 await exactLive();
 // Report independently of schema/business availability. A Control outage
 // must not roll back the NPP backend. Never expose the invitation itself.
 let invitation;
 if(observeInvitation){
  try{invitation=await observeInvitation();}catch{invitation='unverified';}
  if(!['synced','denied','pending','unverified'].includes(invitation))invitation='unverified';
 }
 const receipt={version:live,sourceSha:source,schema:state,checkOnly:false,...(invitation?{invitation}: {})};
 emit({stage:'complete',...receipt});return receipt;
}

// Return only a fixed readiness classification, no Owner IDs, codes or links.
// A matching local row proves persistence, not that a revoked QR is redeemable.
export async function invitationReadiness(db){
 const result=await db.execute(`SELECT CASE
  WHEN a.paused=1 OR g.userId IS NULL OR g.role<>'OWNER' OR u.role<>'ADMIN' OR u.active<>1 OR p.id IS NOT NULL THEN 'denied'
  WHEN c.id IS NULL OR i.id IS NULL OR i.instanceId<>c.instanceId OR i.ownerId IS NOT g.userId OR i.ownerLockRevision IS NOT g.lockRevision OR i.accessRevision<>a.revision THEN 'pending'
  WHEN i.code IS NULL THEN 'denied'
  ELSE 'synced' END AS status
  FROM npp_access_state a
  LEFT JOIN control_connector_state c ON c.id='local' AND c.enrolled=1
  LEFT JOIN admin_grants g ON g.ownerSlot='OWNER'
  LEFT JOIN users u ON u.id=g.userId
  LEFT JOIN control_owner_invites p ON p.id='local' AND (CASE WHEN typeof(p.expiresAt) IN ('integer','real') THEN p.expiresAt > (julianday('now')-2440587.5)*86400000 ELSE julianday(p.expiresAt)>julianday('now') END)
  LEFT JOIN control_customer_invitation i ON i.id='local'
  WHERE a.id='local'`);
 return result.rows.length===1&&['synced','denied','pending'].includes(result.rows[0].status)?result.rows[0].status:'unverified';
}

async function readSmall(url,init={},request=fetch){
 const r=await request(url,{...init,redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
 const reader=r.body?.getReader();let size=0;const chunks=[];
 if(reader)try{for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;
  need(size<=65536,'order_response_size');chunks.push(x.value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 let body=null;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
 return {status:r.status,body,headers:r.headers};
}

async function main(env){
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-order-deploy-proof.json'),'utf8'));
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 need(env.GITHUB_REPOSITORY===pins.repo&&env.GITHUB_REPOSITORY_ID===String(pins.repoId)&&
  env.GITHUB_ACTOR_ID==='301684921'&&env.GITHUB_REPOSITORY_OWNER_ID==='301684921'&&
  env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_EVENT_NAME==='issue_comment'&&
  proof.sha===env.GITHUB_SHA&&sha(proof.sha)&&proof.runId===env.GITHUB_RUN_ID&&
  ['check','deploy'].includes(proof.mode)&&event.comment?.body==='/'+proof.mode+' fbmn order '+proof.sha&&
  proof.serviceId===target.id&&proof.projectId===target.projectId&&proof.database===pins.database,'order_proof');
 const root=env.RUNNER_TEMP,appPath=join(root,'fbmn-production-api');
 const plan=validatePlan(JSON.parse(readFileSync(join(root,'fbmn-first-schema-plan.json'),'utf8')));
 need(plan.instance===target.name&&plan.sourceSha===proof.sha&&equal(plan,JSON.parse(readFileSync(join(appPath,'plan.json'),'utf8'))),'order_artifact');
 previousOrderInvitationPlan(plan);
 const profile=JSON.parse(readFileSync(join(appPath,'dist/instance.public.json'),'utf8'));
 need(equal(profile,JSON.parse(readFileSync(join(env.GITHUB_WORKSPACE,'backend/instance.public.json'),'utf8')))&&
  profile.instanceId===target.name&&profile.controlOrigin===pins.control&&profile.inventory?.tursoUrl===pins.database,'order_artifact');
 const ghHeaders={Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'};
 async function gh(path,init={}){
  const r=await fetch('https://api.github.com/repos/'+pins.repo+path,{...init,headers:{...ghHeaders,...(init.body?{'Content-Type':'application/json'}:{})},redirect:'error',signal:AbortSignal.timeout(20000)});
  need(r.ok,'order_github_read');return r.json();
 }
 const recheck=async()=>need((await gh('/git/ref/heads/main')).object?.sha===proof.sha,'main_advanced');
 const ancestry=async(prior,source)=>{
  if(prior===source)return;
  const x=await gh('/compare/'+prior+'...'+source);
  need(x.status==='ahead'&&x.merge_base_commit?.sha===prior,'order_source_not_ancestor');
 };
 const wanted=runtimeInputs(env);
 const provider=await orderProvider(env.FBMN_TURSO_PLATFORM_TOKEN);
 const {credential,resumeOrder}=await import('./resume-order.mjs');
 await recheck();
 const token=await credential(env);
 const {ComputeClient,PreBuilt}=await import('@prisma/compute-sdk');
 const {createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token}));
 const temp=mkdtempSync(join(tmpdir(),'fbmn-order-deploy-'));
 try{
  mkdirSync(join(temp,'home'));
  const child={PATH:env.PATH,HOME:join(temp,'home'),TMPDIR:temp,CI:'true',NO_COLOR:'1',
   PRISMA_SERVICE_TOKEN:token,PRISMA_WORKSPACE_ID:workspace};
  const read=(args,phase)=>cliResult(spawnSync('bun',[platformCliPath(root),...args],{cwd:temp,env:child,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024}),phase);
  const project=verifyProject(read(['project','list','--json'],'projects'),target.name);
  verifyBranch(read(['branch','list','--project',project,'--json'],'branches'),target.name);
  const services=rows(read(['service','list','--project',project,'--branch','main','--json'],'services'),'services');
  const currentApp=value(await sdk.showApp({appId:target.id}),'order_service_read');
  need(currentApp.id===target.id&&currentApp.projectId===target.projectId&&currentApp.name===target.name&&currentApp.region===target.region&&
   services.length===1&&services[0].id===target.id&&services[0].name===target.name&&services[0].region===target.region&&
   (services[0].liveVersionId??null)===(currentApp.latestDeploymentId??null)&&
   ([target.origin,target.origin+'/'].includes(services[0].liveUrl)||currentApp.latestDeploymentId==null&&services[0].liveUrl==null),'order_service_inventory');
  const vars=rows(read(['project','env','list','--project',project,'--role','production','--json'],'productionVariables'),'variables').map(v=>v.name??v.key);
  need(new Set(vars).size===vars.length&&['DATABASE_URL','TURSO_AUTH_TOKEN','NEON_AUTH_BASE_URL','RESEND_API_KEY','FBMN_ADMIN_FCM_SERVICE_ACCOUNT',...Object.keys(wanted)].every(k=>vars.includes(k))&&
   !vars.some(k=>/^(TANDO_|FBMN_CUSTOMER_FCM_|FBMN_RELAY_|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$)/.test(k)),'order_runtime_variables');
  const connect=createRequire(join(appPath,'package.json'))('@libsql/client').createClient;
  const oldPlan=previousOrderInvitationPlan(plan);
  const inspectSchema=async()=>{
   const source=await provider.info('fbmn-order');
   need('libsql://'+source.hostname===pins.database,'order_db_target');
   const db=connect({url:pins.database,authToken:await provider.jwt('fbmn-order',true)});
   try{const tx=await db.transaction('read');try{const s=await schemaState(tx,oldPlan,plan);await tx.commit();return s;}finally{tx.close();}}finally{db.close();}
  };
  const revision=async base=>{
   const r=await readSmall(base+'/healthz',{headers:{Accept:'application/json'}});
   need(r.status===200&&sha(r.headers.get('x-tando-revision')),'order_live_revision');
   return r.headers.get('x-tando-revision');
  };
  const probe=async(base,source,expectedAccess,business=base===target.origin)=>{
   need(base===target.origin||candidateOrigin(base)===base,'order_probe_target');
   let access=expectedAccess;
   if(access===undefined){
    const r=await readSmall(base+'/api/v1/me',{headers:{Accept:'application/json','X-Tando-Client':'android'}});
    access=r.status===401&&r.body?.error==='unauthorized'?'running':r.status===503&&r.body?.error==='npp_paused'?'paused':null;
   }
   need(['running','paused'].includes(access),'order_access_probe');
   // A candidate's read-only server must not expose maintenance. Once
   // stable routing moves, wait for the real business server to come up.
   const stable=base===target.origin;
   let routeOk=false;
   if(business)for(let i=0;i<20;i++){
    try{
     const route=await fetch(base+'/maintenance/tick',{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000)});
     routeOk=route.status===405&&route.headers.get('allow')?.toUpperCase()==='POST';await route.body?.cancel();
     if(routeOk)break;
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,2000));
   }
   const result=await verifyOrderReadiness({base,mode:'business',key:wanted.FBMN_WEB_PUSH_EDGE_KEY,expectedRevision:source,expectedAccess:access});
   console.log('FBMN Order readiness '+JSON.stringify({location:stable?'live':'candidate',...result}));
   need(result.kind==='ready','order_readiness');
   if(!business){
    const route=await fetch(base+'/maintenance/tick',{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000)});
    routeOk=route.status===404;await route.body?.cancel();
   }
   need(routeOk,'order_maintenance_route');
   return access;
  };
  const deploy=async()=>{
   await recheck();
   copyFileSync(new URL('./order-handoff-boot.mjs',import.meta.url),join(appPath,'order-handoff-boot.mjs'));
   writeFileSync(join(appPath,'order-handoff-proof.json'),JSON.stringify(makeHandoffProof('business',proof.sha,wanted)),{mode:0o600});
   writeFileSync(join(appPath,'index.js'),launcher);
   return value(await sdk.deploy({appId:target.id,strategy:new PreBuilt({appPath,entrypoint:'index.js'}),portMapping:{http:orderHttpPort},
    skipPromote:true,timeoutSeconds:180,signal:AbortSignal.timeout(240000)}),'order_deploy_unknown');
  };
  const authorizeCleanup=async()=>{
   const [repo,permission,issue]=await Promise.all([gh(''),gh('/collaborators/'+encodeURIComponent(env.GITHUB_ACTOR)+'/permission'),gh('/issues/2')]);
   need(repo.id===pins.repoId&&repo.owner?.id===301684921&&repo.default_branch==='main'&&
     permission.permission==='admin'&&permission.user?.id===301684921&&permission.user?.type==='User'&&issue.number===2&&issue.state==='open'&&!issue.pull_request,'order_cleanup_authorization');
  };
  const store=await receiptStore(gh,{serviceId:target.id,currentRun:proof.runId,workflowSha:proof.sha});
  const retained=await store.latest();
  if(retained){
   const state=await inspectSchema();
   need(['current','previous'].includes(state),'order_schema');
   const settled=await settleReceipt(sdk,retained,{mode:proof.mode,source:proof.sha,recheck,ancestry,probe,inspectSchema,saveReceipt:store.save,
    resume:accepted=>resumeOrder(sdk,{accepted,recheck,probe:async()=>{try{await probe(target.origin,accepted.source);return true;}catch{return false;}}})});
   if(settled?.restored){
    console.log('FBMN Order verified predecessor restored '+JSON.stringify(settled));
    throw Error('order_candidate_restored');
   }
  }
  const receipt=await rollout(sdk,{source:proof.sha,mode:proof.mode,recheck,revision,ancestry,probe,inspectSchema,deploy,authorizeCleanup,saveReceipt:store.save,
   migrate:exactLive=>ensureCustomerInvitationSchema(plan,{provider,connect,runId:env.GITHUB_RUN_ID,recheck:exactLive}),
   observeInvitation:async()=>{
    // Reuse the existing serialized connector wake; no new endpoint or secret.
    // A cooldown or offline Control may leave the snapshot pending for the next pulse.
    try{const r=await fetch(target.origin+'/maintenance/tick',{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000)});await r.body?.cancel();}catch{}
    const db=connect({url:pins.database,authToken:await provider.jwt('fbmn-order',true)});
    try{return await invitationReadiness(db);}finally{db.close();}
   },
   emit:x=>console.log('FBMN Order deployment '+JSON.stringify(x))});
  console.log('FBMN Order '+(receipt.checkOnly?'read-only preflight passed ':'production rollout complete ')+JSON.stringify(receipt));
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 main(process.env).catch(e=>{
  const code=e?.message;
  console.error('FBMN Order deploy refused: '+(typeof code==='string'&&/^(?:order_[a-z_]+|turso_[a-z_]+|rollout_price_[a-z_]+|version_stop_[a-z_]+|main_advanced|missing_or_invalid_FBMN_[A-Z_]+)$/.test(code)?code:'provider_or_contract_failed'));
  process.exitCode=1;
 });
