// Actual pinned SDK mapping; only its API transport is mocked. No credentials.
import assert from 'node:assert/strict';
import {ComputeClient} from '@prisma/compute-sdk';
import {verifyInitialApiService} from './production-api-service.mjs';
const expected={id:'cps_fixture',projectId:'proj_fixture',name:'fbmn-control',region:'ap-southeast-1'};
const raw={...expected,type:'app',url:null,region:{id:expected.region,name:'Singapore'},branchId:'br_fixture',latestDeploymentId:null,appEndpointDomain:null,createdAt:'2026-12-11T00:00:00.000Z'};
let record=raw,reads=0,expectedReads=0;
globalThis.fetch=async()=>{throw Error('network_forbidden_in_sdk_contract_check');};
const client={GET:async()=>{reads++;return {data:{data:record},response:Response.json({data:record})};}};
const sdk=new ComputeClient(client);
async function mapped(){
  const result=await sdk.showApp({appId:expected.id});
  assert.ok(result.isOk(),'real SDK must map the API service record');
  assert.equal(reads,++expectedReads);
  return result.value;
}
const fields=['latestDeploymentId','appEndpointDomain'];
for(const omitted of [[],[fields[0]],[fields[1]],fields]){
  record={...raw};for(const field of omitted)delete record[field];
  const app=await mapped();
  for(const field of fields)assert.equal(app[field],omitted.includes(field)?undefined:null);
  verifyInitialApiService(app,expected);
}
// Both actual deployment logs showed latestDeploymentId=null and domain present.
// Reproduce that state through the real SDK, not a null-to-undefined hypothesis.
for(const domain of ['reserved.prisma.build','https://reserved.prisma.app/']){
  record={...raw,appEndpointDomain:domain};
  const app=await mapped();
  assert.equal(app.latestDeploymentId,null);assert.equal(app.appEndpointDomain,domain);
  assert.equal(app.latestDeploymentId==null&&app.appEndpointDomain==null,false);
  verifyInitialApiService(app,expected);
  record={...record,latestDeploymentId:'cpv_live'};
  const live=await mapped();
  assert.throws(()=>verifyInitialApiService(live,expected),/unexpected_live_version/);
}
console.log('FBMN pinned SDK: reserved domain with null live ID accepted; old domain-as-liveness guard reproduced');
for(const latestDeploymentId of ['cpv_live','',false,0]){
  record={...raw,latestDeploymentId,appEndpointDomain:'reserved.prisma.build'};
  const app=await mapped();
  assert.throws(()=>verifyInitialApiService(app,expected),/unexpected_live_version/);
}
for(const appEndpointDomain of ['cpv_not_a_domain','',false,0,'https://evil.example','reserved.prisma.app.evil.example','https://reserved.prisma.app@evil.example','https://reserved.prisma.app/path']){
  record={...raw,appEndpointDomain};
  const app=await mapped();
  assert.throws(()=>verifyInitialApiService(app,expected),/deployment_origin_invalid/);
}
console.log('FBMN pinned SDK: live IDs and unsafe domains still denied; no provider requests');
