// Dependency-free stop-only recovery. No plan, database credential, artifact,
// version creation, restart, promotion, or deletion. The REST contract is
// pinned to prisma/prisma-cli 0cdd743a3abc9f5999dd8f99965068494776036a,
// packages/cli/tests/service-testkit.ts and src/lib/app/app-provider.ts.
// Raw GET details use {data:{...}}, lists {data:[],pagination:{...}};
// region is the raw object {id}, not the CLI's normalized string.
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {context,credential} from './prisma-inventory.mjs';
import {pinFor,verifyMainCi} from './prisma-service-prepare.mjs';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
const require=(ok,code)=>{if(!ok)throw Error(code);};
const ok=value=>({isOk:()=>true,isErr:()=>false,value});
const failed=()=>({isOk:()=>false,isErr:()=>true});
const projectMatches=(value,pin)=>value===pin.id||value==='proj_'+pin.id;
export const noLive=(row,pin,name)=>row?.id===pin.serviceId&&row.name===name&&row.region?.id==='ap-southeast-1'&&row.latestDeploymentId===null&&
 (row.appEndpointDomain==null||typeof row.appEndpointDomain==='string'&&row.appEndpointDomain.length<=270&&/^(?:https:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+prisma\.(?:build|app)\/?$/.test(row.appEndpointDomain));
export async function reconcileVersion(name,id,token,request=fetch,options={}){
 const pin=pinFor(name);
 require(typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id),'version_id_invalid');
 const project='proj_'+pin.id;
 const get=async(path,method='GET')=>{
  const response=await request('https://api.prisma.io'+path,{method,headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
  require(response.ok,'provider_read_or_stop_failed');
  if(method==='POST'){await response.body?.cancel();return;}
  return response.json();
 };
 // These bounded lists use the same cursor contract as the pinned CLI.
 async function list(path,params={}){
  const rows=[];let cursor;
  for(let page=0;page<20;page++){
   const query=new URLSearchParams(params);
   if(cursor)query.set('cursor',cursor);
   const result=await get(path+(query.size?'?'+query.toString():''));
   require(Array.isArray(result?.data)&&typeof result?.pagination?.hasMore==='boolean','provider_list_shape_invalid');
   rows.push(...result.data);
   if(!result.pagination.hasMore)return rows;
   const next=result.pagination.nextCursor;
   require(typeof next==='string'&&next.length>0&&next!==cursor,'provider_cursor_invalid');
   cursor=next;
  }
  throw Error('provider_list_incomplete');
 }
 const branches=await list('/v1/projects/'+project+'/branches');
 const main=branches.filter(row=>row?.gitName==='main');
 require(main.length===1&&main[0].id===pin.branchId&&main[0].role==='production','production_branch_mismatch');
 const services=await list('/v1/apps',{projectId:project,branchGitName:'main'});
 require(services.length===1&&noLive(services[0],pin,name)&&services[0].branchId===pin.branchId,'version_stop_refused');
 const versions=await list('/v1/apps/'+pin.serviceId+'/deployments');
 require(versions.filter(v=>v?.id===id&&v.serviceId===pin.serviceId).length===1,'version_ownership_mismatch');
 // The existing cleanup helper retries the first detail read, verifies exact
 // ownership and no live deployment, and polls stopped status. Adapter is
 // restricted to the one verified app and version.
 const sdk={
  async showApp({appId}){
   require(appId===pin.serviceId,'version_stop_refused');
   const {data}=await get('/v1/apps/'+appId);
   require(noLive(data,pin,name)&&projectMatches(data.projectId,pin),'version_stop_refused');
   return ok({id:data.id,latestDeploymentId:data.latestDeploymentId});
  },
  async showDeployment({deploymentId}){
   require(deploymentId===id,'version_stop_refused');
   const {data}=await get('/v1/deployments/'+id);
   require(data?.id===id&&data.serviceId===pin.serviceId&&typeof data.status==='string','version_ownership_mismatch');
   return ok({id:data.id,serviceId:data.serviceId,status:data.status});
  },
  async stopDeployment({deploymentId}){
   require(deploymentId===id,'version_stop_refused');
   // Recheck app immediately before the only allowed mutation.
   await sdk.showApp({appId:pin.serviceId});
   const version=await sdk.showDeployment({deploymentId:id});
   if(version.value.status==='stopped')return ok(null);
   try{await get('/v1/deployments/'+id+'/stop','POST');return ok(null);}
   catch{return failed();}
  }
 };
 await stopOwnedVersion(sdk,id,pin.serviceId,options);
 await sdk.showApp({appId:pin.serviceId});
 return {serviceId:pin.serviceId,deploymentId:id,versionStopped:true,schemaState:'UNKNOWN',productionAuthorized:false};
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const name=context(env,event,'reconcile-db'),pin=pinFor(name);
 const id=event.comment.body.slice(('/turso reconcile '+env.GITHUB_SHA+' ').length);
 await verifyMainCi(env,name);
 const proof=JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-policy.json'),'utf8'));
 require(proof?.instance===name&&proof.sourceSha===env.GITHUB_SHA&&proof.operation==='reconcile'&&
  proof.versionId===id&&proof.serviceId===pin.serviceId&&proof.productionAuthorized===false,'protected_policy_missing');
 const token=await credential(env,fetch,'reconcile-db');
 console.log(JSON.stringify({repository:env.GITHUB_REPOSITORY,...await reconcileVersion(name,id,token)}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(error=>{
 const safe=new Set(['version_id_invalid','provider_read_or_stop_failed','provider_list_shape_invalid','provider_cursor_invalid','provider_list_incomplete','production_branch_mismatch','version_stop_refused','version_ownership_mismatch','version_stop_failed','version_stop_unverified','protected_policy_missing','main_advanced','main_ci_not_green','untrusted_context']);
 console.error('FBMN reconcile refused: '+(safe.has(error?.message)?error.message:'provider_or_contract_failed'));process.exitCode=1;
});
