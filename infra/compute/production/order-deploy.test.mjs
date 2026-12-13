import test from 'node:test';
import assert from 'node:assert/strict';
import {target,rollout,candidateOrigin} from './order-deploy.mjs';
const prior='a'.repeat(40),source='b'.repeat(40),result=value=>({value,isOk:()=>true,isErr:()=>false});
function fixture({schema='current',candidateFail=false,unknown=false}={}){
 let live='cpv_old',current=prior,state=schema;const versions={cpv_old:'running'},calls=[];
 if(unknown)versions.cpv_unknown='running';
 const sdk={
  showApp:async()=>result({...target,latestDeploymentId:live,appEndpointDomain:target.origin}),
  listDeployments:async()=>result(Object.entries(versions).map(([id,status])=>({id,status,serviceId:target.id}))),
  showDeployment:async({deploymentId})=>result({id:deploymentId,serviceId:target.id,status:versions[deploymentId],previewDomain:'candidate.order.prisma.build'}),
  promote:async({deploymentId})=>{calls.push('promote');live=deploymentId;current=source;return result({});}
 };
 const opts={source,mode:'deploy',recheck:async()=>{},revision:async()=>current,ancestry:async()=>{},
  probe:async(base,rev)=>{if(base!==target.origin&&candidateFail)throw Error('candidate_test_failed');assert.equal(rev,base===target.origin?current:source);return 'running';},
  inspectSchema:async()=>state,
  deploy:async()=>{calls.push('deploy');versions.cpv_new='running';return {deploymentId:'cpv_new',appId:target.id,projectId:target.projectId,appName:target.name,region:target.region,promoted:false};},
  stop:async(_,id,serviceId,{expectedLive})=>{assert.equal(serviceId,target.id);assert.equal(expectedLive,live);assert.notEqual(id,live);calls.push('stop:'+id);versions[id]='stopped';},
  migrate:async(check)=>{await check();calls.push('migrate');state='current';}
 };
 return {sdk,opts,calls};
}
test('read-only preflight never deploys, promotes, stops or migrates',async()=>{
 const f=fixture({schema:'previous'});const r=await rollout(f.sdk,{...f.opts,mode:'check'});
 assert.equal(r.checkOnly,true);assert.deepEqual(f.calls,[]);
});
test('deploy exact candidate, verify live, retire only old version and migrate',async()=>{
 const f=fixture({schema:'previous'});const r=await rollout(f.sdk,f.opts);
 assert.equal(r.sourceSha,source);assert.deepEqual(f.calls,['deploy','promote','stop:cpv_old','migrate']);
});
test('same live source and current schema do not mutate',async()=>{
 const f=fixture();const r=await rollout(f.sdk,{...f.opts,source:prior});
 assert.equal(r.version,'cpv_old');assert.deepEqual(f.calls,[]);
});
test('failed candidate is stopped without promotion or DB mutation',async()=>{
 const f=fixture({candidateFail:true});await assert.rejects(()=>rollout(f.sdk,f.opts),/candidate_test_failed/);
 assert.deepEqual(f.calls,['deploy','stop:cpv_new']);
});
test('unknown active version fails closed',async()=>{
 const f=fixture({unknown:true});await assert.rejects(()=>rollout(f.sdk,f.opts),/order_unknown_active_version/);
 assert.deepEqual(f.calls,[]);
});
test('invalid preview domains and same stable domain are refused',()=>{
 for(const raw of ['https://evil.invalid','https://x.prisma.build@evil.invalid',target.origin,'https://x.prisma.build/path'])
  assert.throws(()=>candidateOrigin(raw));
});

test('superseded main can clean up only its own unpromoted candidate',async()=>{
 const f=fixture();let advanced=false,authorized=0;
 const deploy=f.opts.deploy;f.opts.deploy=async()=>{const d=await deploy();advanced=true;return d;};
 f.opts.recheck=async()=>{if(advanced)throw Error('main_advanced');};
 f.opts.authorizeCleanup=async()=>{authorized++;};
 await assert.rejects(()=>rollout(f.sdk,f.opts),/main_advanced/);
 assert.deepEqual(f.calls,['deploy','stop:cpv_new']);assert.equal(authorized,1);
});
test('revoked cleanup authority never stops any version',async()=>{
 const f=fixture({candidateFail:true});f.opts.authorizeCleanup=async()=>{throw Error('order_cleanup_authorization');};
 await assert.rejects(()=>rollout(f.sdk,f.opts),/order_cleanup_authorization/);
 assert.deepEqual(f.calls,['deploy']);
});
