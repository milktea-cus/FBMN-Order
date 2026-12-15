import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {target,rollout,candidateOrigin,settleReceipt,invitationReadiness} from './order-deploy.mjs';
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
test('invitation readiness is reported separately and cannot roll back a successful NPP rollout',async()=>{
 const f=fixture({schema:'previous'});
 const r=await rollout(f.sdk,{...f.opts,observeInvitation:async()=>{f.calls.push('invitation');throw Error('offline');}});
 assert.equal(r.schema,'current');assert.equal(r.invitation,'unverified');
 assert.deepEqual(f.calls,['deploy','promote','stop:cpv_old','migrate','invitation']);
 const check=fixture();
 const preflight=await rollout(check.sdk,{...check.opts,mode:'check',observeInvitation:async()=>{throw Error('must not wake');}});
 assert.equal(preflight.invitation,undefined);
 for(const status of ['synced','denied','pending','unexpected']){
  assert.equal(await invitationReadiness({execute:async()=>({rows:[{status}]})}),status==='unexpected'?'unverified':status);
 }
});
test('readiness ignores expired owner reservations but denies live ones',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE npp_access_state(id,paused,revision); INSERT INTO npp_access_state VALUES('local',0,1);
  CREATE TABLE control_connector_state(id,enrolled,instanceId); INSERT INTO control_connector_state VALUES('local',1,'npp-a');
  CREATE TABLE admin_grants(ownerSlot,userId,role,lockRevision); INSERT INTO admin_grants VALUES('OWNER','owner','OWNER','rev');
  CREATE TABLE users(id,role,active); INSERT INTO users VALUES('owner','ADMIN',1);
  CREATE TABLE control_owner_invites(id,expiresAt);
  CREATE TABLE control_customer_invitation(id,instanceId,ownerId,ownerLockRevision,accessRevision,code);
  INSERT INTO control_customer_invitation VALUES('local','npp-a','owner','rev',1,'ABC');`);
  const local={execute:async sql=>({rows:db.prepare(sql).all()})};
  assert.equal(await invitationReadiness(local),'synced');
  const insert=db.prepare("INSERT INTO control_owner_invites VALUES('local',?)");
  insert.run(new Date(Date.now()-60000).toISOString());
  assert.equal(await invitationReadiness(local),'synced');
  db.exec('DELETE FROM control_owner_invites');insert.run(new Date(Date.now()+60000).toISOString());
  assert.equal(await invitationReadiness(local),'denied');
  db.exec('DELETE FROM control_owner_invites');insert.run(Date.now()-60000);
  assert.equal(await invitationReadiness(local),'synced');
  db.exec('DELETE FROM control_owner_invites');insert.run(Date.now()+60000);
  assert.equal(await invitationReadiness(local),'denied');
 }finally{db.close();}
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

test('receipt is retained before promotion and before retiring predecessor',async()=>{
 const f=fixture();f.opts.saveReceipt=async(stage,entry)=>{f.calls.push('receipt:'+stage);return entry;};
 await rollout(f.sdk,f.opts);
 assert.deepEqual(f.calls,['deploy','receipt:candidate','promote','receipt:accepted','stop:cpv_old']);
});
test('failed candidate is durably discarded only after exact stop',async()=>{
 const f=fixture({candidateFail:true});f.opts.saveReceipt=async(stage,entry)=>{f.calls.push('receipt:'+stage);return entry;};
 await assert.rejects(()=>rollout(f.sdk,f.opts),/candidate_test_failed/);
 assert.deepEqual(f.calls,['deploy','receipt:candidate','stop:cpv_new','receipt:discarded']);
});
test('interrupted candidate is retired on next authorized deploy, not on check',async()=>{
 const f=fixture();const d=await f.opts.deploy();
 const record={stage:'candidate',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 const opts={...f.opts,saveReceipt:async(stage)=>{f.calls.push('receipt:'+stage);},resume:async()=>assert.fail('must not resume')};
 await assert.rejects(()=>settleReceipt(f.sdk,record,{...opts,mode:'check'}),/order_recovery_required/);
 assert.deepEqual(f.calls,['deploy']);
 const out=await settleReceipt(f.sdk,record,opts);
 assert.deepEqual(out,{restored:true,version:'cpv_old',sourceSha:prior});
 assert.deepEqual(f.calls,['deploy','stop:cpv_new','receipt:discarded']);
});
test('interrupted promotion accepts only the exact healthy live candidate then retires predecessor',async()=>{
 const f=fixture();const d=await f.opts.deploy();await f.sdk.promote({deploymentId:d.deploymentId});
 const record={stage:'candidate',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 await settleReceipt(f.sdk,record,{...f.opts,saveReceipt:async(stage)=>{f.calls.push('receipt:'+stage);},resume:async()=>assert.fail('must not resume')});
 assert.deepEqual(f.calls,['deploy','promote','receipt:accepted','stop:cpv_old']);
});
test('no live deployment is recovered only from an accepted exact receipt',async()=>{
 const f=fixture();const d=await f.opts.deploy();await f.sdk.promote({deploymentId:d.deploymentId});await f.opts.stop(f.sdk,'cpv_old',target.id,{expectedLive:'cpv_new'});
 const record={stage:'accepted',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 const app=f.sdk.showApp;let detached=true;
 f.sdk.showApp=async()=>{const x=await app();return detached?result({...x.value,latestDeploymentId:null}):x;};
 const opts={...f.opts,saveReceipt:async()=>assert.fail('no receipt rewrite'),resume:async(accepted)=>{assert.deepEqual(accepted,{version:'cpv_new',source});detached=false;f.calls.push('resume');}};
 await assert.rejects(()=>settleReceipt(f.sdk,{...record,stage:'candidate'},opts),/order_recovery_ambiguous/);
 await settleReceipt(f.sdk,record,opts);
 assert.deepEqual(f.calls,['deploy','promote','stop:cpv_old','resume']);
});

test('known failed promotion can restore only its verified running predecessor on a fresh deploy',async()=>{
 const f=fixture();const d=await f.opts.deploy();await f.sdk.promote({deploymentId:d.deploymentId});
 const record={stage:'candidate',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 const promote=f.sdk.promote;let restored=false;
 f.sdk.promote=async({deploymentId})=>{if(deploymentId==='cpv_old'){restored=true;return promote({deploymentId});}assert.fail('must not promote the bad candidate again');};
 const opts={...f.opts,probe:async(base,rev,expected,business)=>{
  if(base===target.origin&&rev===source)throw Error('order_readiness');
  assert.equal(rev,prior);
  if(base!==target.origin)assert.equal(business,true);else assert.equal(restored,true);
  return 'running';
 },saveReceipt:async(stage)=>{f.calls.push('receipt:'+stage);},resume:async()=>assert.fail('must not restart')};
 await assert.rejects(()=>settleReceipt(f.sdk,record,{...opts,mode:'check'}),/order_readiness/);
 assert.deepEqual(f.calls,['deploy','promote']);
 const out=await settleReceipt(f.sdk,record,opts);
 assert.deepEqual(out,{restored:true,version:'cpv_old',sourceSha:prior});
 assert.deepEqual(f.calls,['deploy','promote','promote','stop:cpv_new','receipt:discarded']);
});
test('failed accepted version or unverified predecessor never triggers rollback',async()=>{
 for(const stage of ['accepted','candidate']){
  const f=fixture();const d=await f.opts.deploy();await f.sdk.promote({deploymentId:d.deploymentId});
  const record={stage,predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
  const opts={...f.opts,probe:async()=>{throw Error('order_readiness');},
   saveReceipt:async()=>assert.fail('must not write receipt'),resume:async()=>assert.fail('must not restart')};
  await assert.rejects(()=>settleReceipt(f.sdk,record,opts),/order_readiness/);
  assert.deepEqual(f.calls,['deploy','promote']);
 }
});

test('accepted stopped successor restarts before retiring its still-running predecessor',async()=>{
 const f=fixture();const d=await f.opts.deploy();await f.sdk.promote({deploymentId:d.deploymentId});
 const record={stage:'accepted',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 const detail=f.sdk.showDeployment,list=f.sdk.listDeployments;
 let stopped=true;
 f.sdk.showDeployment=async(args)=>{const x=await detail(args);return stopped&&args.deploymentId==='cpv_new'?result({...x.value,status:'stopped'}):x;};
 f.sdk.listDeployments=async()=>{const x=await list();return result(x.value.map(v=>stopped&&v.id==='cpv_new'?{...v,status:'stopped'}:v));};
 const opts={...f.opts,saveReceipt:async()=>assert.fail('no acceptance rewrite'),resume:async(accepted)=>{
  assert.deepEqual(accepted,{version:'cpv_new',source,predecessor:'cpv_old'});
  assert.deepEqual(f.calls,['deploy','promote']);
  stopped=false;f.calls.push('resume');
 }};
 await assert.rejects(()=>settleReceipt(f.sdk,record,{...opts,mode:'check'}),/order_recovery_required/);
 assert.deepEqual(f.calls,['deploy','promote']);
 await settleReceipt(f.sdk,record,opts);
 assert.deepEqual(f.calls,['deploy','promote','resume','stop:cpv_old']);
});

test('interrupted predecessor restoration with candidate already stopped ends recovery without redeploy',async()=>{
 const f=fixture();const d=await f.opts.deploy();
 await f.opts.stop(f.sdk,d.deploymentId,target.id,{expectedLive:'cpv_old'});
 const record={stage:'candidate',predecessor:'cpv_old',previousSource:prior,candidate:d.deploymentId,source};
 const opts={...f.opts,saveReceipt:async(stage)=>{f.calls.push('receipt:'+stage);},resume:async()=>assert.fail('must not resume')};
 const settled=await settleReceipt(f.sdk,record,opts);
 assert.deepEqual(settled,{restored:true,version:'cpv_old',sourceSha:prior});
 assert.deepEqual(f.calls,['deploy','stop:cpv_new','receipt:discarded']);
});
