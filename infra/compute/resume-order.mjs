// Resume only the exact accepted, schema-compatible Order deployment.
// Legacy CLI remains pinned to successful rollout 49116557227.
// An accepted receipt may permit its exact still-running predecessor until
// stable readiness is restored. No DB, release or predecessor mutation here.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const target=Object.freeze({
 serviceId:'cps_mzp3zeom4lzm4lze5j4c71y3',
 projectId:'proj_ljz0slruw02mndemnp92loz2',
 name:'fbmn-order',region:'ap-southeast-1',
 origin:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',
 version:'cpv_bshfnqdwe3vafvfu2owdkga7',source:'0ae9b50970a3b0c7f1c35f83a655bac3abc5b485'
});
const need=(ok,code)=>{if(!ok)throw Error(code);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const value=(result,code)=>{need(result?.isOk(),code);return result.value;};
const originOf=v=>typeof v==='string'?(v.startsWith('https://')?v:'https://'+v).replace(/\/$/,''):null;

export async function resumeOrder(sdk,{recheck,probe,pause=sleep,emit=()=>{},accepted=null}){
 const selected=accepted===null?target:{...target,version:accepted.version,source:accepted.source};
 const predecessor=accepted?.predecessor??null;
 need(predecessor===null||typeof predecessor==='string'&&/^cpv_[a-z0-9]+$/.test(predecessor)&&predecessor!==selected.version,'version_identity_mismatch');
 need(/^cpv_[a-z0-9]+$/.test(selected.version??'')&&/^[a-f0-9]{40}$/.test(selected.source??''),'version_identity_mismatch');
 async function inspect(){
  const app=value(await sdk.showApp({appId:selected.serviceId}),'service_read_failed');
  need(app.id===selected.serviceId&&app.projectId===selected.projectId&&app.name===selected.name&&app.region===selected.region,
    'service_identity_mismatch');
  need(app.latestDeploymentId==null||app.latestDeploymentId===selected.version,'different_live_version');
  need(app.appEndpointDomain==null||originOf(app.appEndpointDomain)===selected.origin,'service_origin_mismatch');
  const list=value(await sdk.listDeployments({appId:selected.serviceId}),'history_read_failed');
  need(Array.isArray(list)&&list.length<=1000&&new Set(list.map(v=>v.id)).size===list.length&&
    list.some(v=>v.id===selected.version)&&list.every(v=>v&&(v.serviceId==null||v.serviceId===selected.serviceId)&&
      (v.id===selected.version||v.status==='stopped'||v.id===predecessor&&v.status==='running')),'unexpected_version_history');
  if(predecessor!==null){
   const previous=value(await sdk.showDeployment({deploymentId:predecessor}),'version_read_failed');
   need(previous.id===predecessor&&previous.serviceId===selected.serviceId&&
    ['running','stopped'].includes(previous.status)&&list.some(v=>v.id===predecessor&&v.status===previous.status),'version_identity_mismatch');
  }
  const d=value(await sdk.showDeployment({deploymentId:selected.version}),'version_read_failed');
  need(d.id===selected.version&&d.serviceId===selected.serviceId,'version_identity_mismatch');
  const status=['running','stopped','starting','provisioning'].includes(d.status)?d.status:'other';
  emit({status,attached:app.latestDeploymentId===selected.version});
  need(status!=='other','version_status_refused');
  return {app,status};
 }
 await recheck();
 let state=await inspect();
 if(state.status==='stopped'){
  await recheck();
  state=await inspect();
  if(state.status==='stopped')value(await sdk.startDeployment({deploymentId:selected.version}),'version_start_failed');
 }
 for(let i=0;i<40;i++){
  state=await inspect();
  if(state.status==='running')break;
  if(i===39)throw Error('version_start_timeout');
  await pause(3000);
 }
 if(state.app.latestDeploymentId!==selected.version){
  await recheck();
  state=await inspect();
  need(state.status==='running','version_not_running');
  if(state.app.latestDeploymentId!==selected.version)
    value(await sdk.promote({appId:selected.serviceId,deploymentId:selected.version,timeoutSeconds:120,
      signal:AbortSignal.timeout(150000)}),'version_attach_failed');
 }
 for(let i=0;i<16;i++){
  state=await inspect();
  if(state.status==='running'&&state.app.latestDeploymentId===selected.version&&
    originOf(state.app.appEndpointDomain)===selected.origin&&await probe()){
   await recheck();return;
  }
  if(i<15)await pause(2000);
 }
 throw Error('api_readiness_unverified');
}
async function json(url,options,code){
 const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
 need(r.ok,code);
 const reader=r.body?.getReader();need(reader,code);
 const chunks=[];let size=0;
 try{
  for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;
   need(size<=65536,code);chunks.push(x.value);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function credential(env){
 const u=new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
 need(u.protocol==='https:'&&u.hostname.endsWith('.actions.githubusercontent.com')&&!u.username&&!u.password&&!u.port&&
  env.ACTIONS_ID_TOKEN_REQUEST_TOKEN&&!env.PRISMA_SERVICE_TOKEN,'oidc_context');
 u.searchParams.set('audience','prisma-cloud');
 const oidc=await json(u.toString(),{headers:{Authorization:'Bearer '+env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}},'oidc_failed');
 need(typeof oidc.value==='string'&&/^[A-Za-z0-9._-]+$/.test(oidc.value),'oidc_invalid');
 const x=await json('https://api.prisma.io/v1/auth/github-actions/token',{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({token:oidc.value})},'provider_auth_failed');
 need(typeof x.data?.workspaceId==='string'&&x.data.workspaceId.replace(/^wksp_/,'')==='www1zvqhcflbnjgrtfvr7yrz'&&
  typeof x.data.value==='string'&&/^[A-Za-z0-9._~-]{20,8192}$/.test(x.data.value),'provider_scope_mismatch');
 return x.data.value;
}
async function probe(){
 try{
  const read=async path=>fetch(target.origin+path,{headers:{Accept:'application/json','Cache-Control':'no-cache',
    'X-Tando-Client':'android'},redirect:'error',signal:AbortSignal.timeout(8000)});
  const ready=await read('/readyz');const body=ready.ok?await ready.json():null;
  if(!ready.ok)await ready.body?.cancel();
  if(ready.status!==200||body?.status!=='ready')return false;
  const health=await read('/healthz');const exact=health.status===200&&health.headers.get('x-tando-revision')===target.source;
  await health.body?.cancel();if(!exact)return false;
  const me=await read('/api/v1/me');const active=me.status===401;await me.body?.cancel();return active;
 }catch{return false;}
}
async function main(env){
 const proof=JSON.parse(readFileSync(resolve(env.RUNNER_TEMP,'fbmn-order-resume-proof.json'),'utf8'));
 need(env.GITHUB_REPOSITORY==='milktea-cus/FBMN-Order'&&env.GITHUB_REF==='refs/heads/main'&&
  env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_ACTOR_ID==='301684921'&&proof.sha===env.GITHUB_SHA&&
  proof.version===target.version&&proof.source===target.source&&proof.serviceId===target.serviceId,'protected_proof_mismatch');
 const recheck=async()=>{
  const x=await json('https://api.github.com/repos/milktea-cus/FBMN-Order/git/ref/heads/main',
   {headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'}},'main_read_failed');
  need(x.object?.sha===proof.sha,'main_advanced');
 };
 await recheck();
 const token=await credential(env);
 const {ComputeClient}=await import('@prisma/compute-sdk');
 const {createManagementApiClient}=await import('@prisma/management-api-sdk');
 const sdk=new ComputeClient(createManagementApiClient({token}));
 await resumeOrder(sdk,{recheck,probe,emit:x=>console.log('FBMN Order recovery state '+JSON.stringify(x))});
 console.log('FBMN Order production ready '+JSON.stringify({version:target.version,sourceSha:target.source}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 main(process.env).catch(e=>{const m=e?.message;console.error('FBMN Order resume refused: '+
  (typeof m==='string'&&/^[a-z_]{1,64}$/.test(m)?m:'provider_or_contract_failed'));process.exitCode=1;});
