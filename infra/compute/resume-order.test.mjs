import test from 'node:test';
import assert from 'node:assert/strict';
import {resumeOrder,target} from './resume-order.mjs';
function fixture({status='stopped',attached=true,other=false,provisioning=false}={}){
 let provisioningReads=0;
 const calls=[];
 const ok=value=>({isOk:()=>true,value});
 const sdk={
  async showApp(){return ok({id:target.serviceId,projectId:target.projectId,name:target.name,region:target.region,
    latestDeploymentId:attached?target.version:null,appEndpointDomain:target.origin});},
  async listDeployments(){return ok([{id:target.version,serviceId:target.serviceId,status},...(other?[{id:'cpv_other',status:'running'}]:[])]);},
  async showDeployment(){
   const result=ok({id:target.version,serviceId:target.serviceId,status});
   if(status==='provisioning'&&++provisioningReads===1)status='running';
   return result;
  },
  async startDeployment({deploymentId}){calls.push(['start',deploymentId]);status=provisioning?'provisioning':'running';return ok(undefined);},
  async promote({deploymentId}){calls.push(['attach',deploymentId]);attached=true;return ok(undefined);}
 };
 return {sdk,calls};
}
const opts={recheck:async()=>{},probe:async()=>true,pause:async()=>{}};
test('resume only the existing stopped live version',async()=>{
 const f=fixture();await resumeOrder(f.sdk,opts);
 assert.deepEqual(f.calls,[['start',target.version]]);
});
test('reattach only the exact retained version',async()=>{
 const f=fixture({attached:false});await resumeOrder(f.sdk,opts);
 assert.deepEqual(f.calls,[['start',target.version],['attach',target.version]]);
});
test('wait through provisioning before attaching the retained version',async()=>{
 const f=fixture({attached:false,provisioning:true});
 let waits=0;
 await resumeOrder(f.sdk,{...opts,pause:async()=>{waits++;}});
 assert.equal(waits,1);
 assert.deepEqual(f.calls,[['start',target.version],['attach',target.version]]);
});
test('healthy live version requires no mutation',async()=>{
 const f=fixture({status:'running'});await resumeOrder(f.sdk,opts);
 assert.deepEqual(f.calls,[]);
});
test('refuse unknown active version',async()=>{
 const f=fixture({other:true});await assert.rejects(resumeOrder(f.sdk,opts),/unexpected_version_history/);
 assert.deepEqual(f.calls,[]);
});
test('do not report ready when the public API is unavailable',async()=>{
 const f=fixture({status:'running'});await assert.rejects(resumeOrder(f.sdk,{...opts,probe:async()=>false}),/api_readiness_unverified/);
 assert.deepEqual(f.calls,[]);
});

test('accepted successor can restart with only its exact predecessor still running',async()=>{
 const version='cpv_successor',predecessor='cpv_previous',source='a'.repeat(40),calls=[];
 let status='stopped',attached=false,extra=false,foreign=false;
 const ok=value=>({isOk:()=>true,value});
 const sdk={
  showApp:async()=>ok({id:target.serviceId,projectId:target.projectId,name:target.name,region:target.region,latestDeploymentId:attached?version:null,appEndpointDomain:target.origin}),
  listDeployments:async()=>ok([{id:version,serviceId:target.serviceId,status},{id:predecessor,serviceId:target.serviceId,status:'running'},...(extra?[{id:'cpv_unknown',status:'running'}]:[])]),
  showDeployment:async({deploymentId})=>ok({id:deploymentId,serviceId:deploymentId===predecessor&&foreign?'cps_other':target.serviceId,status:deploymentId===version?status:'running'}),
  startDeployment:async({deploymentId})=>{assert.equal(deploymentId,version);calls.push('start');status='running';return ok(null);},
  promote:async({deploymentId})=>{assert.equal(deploymentId,version);calls.push('attach');attached=true;return ok(null);}
 };
 const accepted={version,source,predecessor};
 extra=true;await assert.rejects(()=>resumeOrder(sdk,{...opts,accepted}),/unexpected_version_history/);
 extra=false;foreign=true;await assert.rejects(()=>resumeOrder(sdk,{...opts,accepted}),/version_identity_mismatch/);
 assert.deepEqual(calls,[]);
 foreign=false;await resumeOrder(sdk,{...opts,accepted});
 assert.deepEqual(calls,['start','attach']);
});
