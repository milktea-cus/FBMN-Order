import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stopOwnedVersion} from './first-schema-cleanup.mjs';
const ok=value=>({isOk:()=>true,isErr:()=>false,value});
const err={isOk:()=>false,isErr:()=>true};
const app='cps_control',id='cpv_fixture';
function fixture({firstError=false,foreign=false,promoted=false}={}){
 let reads=0,stops=0;
 const sdk={
  async showApp(){return ok({id:app,latestDeploymentId:promoted?id:null});},
  async showDeployment(){if(firstError&&reads++===0)return err;return ok({id,serviceId:foreign?'cps_other':app,status:stops?'stopped':'running'});},
  async stopDeployment(args){assert.equal(args.deploymentId,id);stops++;return ok({});}
 };
 return {sdk,stops:()=>stops};
}
test('cleanup retries transient metadata failure and stops only the owned unpromoted version',async()=>{
 const f=fixture({firstError:true});await stopOwnedVersion(f.sdk,id,app,{pause:async()=>{}});assert.equal(f.stops(),1);
 for(const options of [{foreign:true},{promoted:true}]){
  const f=fixture(options);await assert.rejects(()=>stopOwnedVersion(f.sdk,id,app,{pause:async()=>{}}),/version_stop_refused/);assert.equal(f.stops(),0);
 }
});

test('cleanup refuses to guess when the provider cannot confirm ownership',async()=>{
 const sdk={async showApp(){return ok({id:app,latestDeploymentId:null});},async showDeployment(){return err;},async stopDeployment(){assert.fail('must not stop unknown version');}};
 await assert.rejects(()=>stopOwnedVersion(sdk,id,app,{attempts:2,pause:async()=>{}}),/version_stop_unverified/);
});

test('auth update cleanup never stops live predecessor or a promoted candidate',async()=>{
 const previous='cpv_previous';let active=previous,stops=0;
 const sdk={async showApp(){return ok({id:app,latestDeploymentId:active});},async showDeployment({deploymentId}){return ok({id:deploymentId,serviceId:app,status:stops?'stopped':'running'});},async stopDeployment({deploymentId}){assert.equal(deploymentId,id);stops++;return ok({});}};
 await stopOwnedVersion(sdk,id,app,{expectedLive:previous,pause:async()=>{}});
 assert.equal(stops,1);
 await assert.rejects(()=>stopOwnedVersion(sdk,previous,app,{expectedLive:previous,pause:async()=>{}}),/version_stop_refused/);
 active=id;
 await assert.rejects(()=>stopOwnedVersion(sdk,id,app,{expectedLive:previous,pause:async()=>{}}),/version_stop_refused/);
 assert.equal(stops,1);
});
