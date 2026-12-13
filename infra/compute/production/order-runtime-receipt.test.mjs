import test from 'node:test';
import assert from 'node:assert/strict';
import {receiptStore,validateReceipt} from './order-runtime-receipt.mjs';
const serviceId='cps_fixture',source='a'.repeat(40),previousSource='b'.repeat(40),workflowSha=source,currentRun='1234';
const entry={predecessor:'cpv_old',previousSource,candidate:'cpv_new',source};
const bot={id:41898282,login:'github-actions[bot]',type:'Bot'},date='2026-12-13T15:30:00Z';
function fixture(){
 let comments=[],run={id:1234,head_sha:source,head_branch:'main',event:'issue_comment',path:'.github/workflows/order-deploy.yml',
  run_attempt:1,actor:{id:301684921},repository:{id:1487165614},head_repository:{id:1487165614},
  status:'in_progress',run_started_at:date,updated_at:date};
 const gh=async(path,init={})=>{
  if(path==='/actions/runs/1234')return {...run,run_attempt:2,run_started_at:'2026-12-13T15:40:00Z'};
  if(path==='/actions/runs/1234/attempts/1')return run;
  if(path==='/issues/2/comments'&&init.method==='POST'){
   const c={id:comments.length+1,user:bot,body:JSON.parse(init.body).body,created_at:date,updated_at:date};
   comments.push(c);return c;
  }
  if(path.startsWith('/issues/2/comments?'))return comments;
  if(path.startsWith('/issues/comments/'))return comments.find(c=>c.id===Number(path.split('/').at(-1)));
  throw Error('unexpected path');
 };
 return {store:receiptStore(gh,{serviceId,currentRun,workflowSha}),comments,run};
}
test('retains candidate and accepted record with exact workflow evidence',async()=>{
 const f=fixture();const store=await f.store;
 assert.equal(await store.latest(),null);
 const candidate=await store.save('candidate',entry);
 const accepted=await store.save('accepted',candidate);
 assert.deepEqual(await store.latest(),accepted);
 assert.equal(accepted.creatorRunId,currentRun);
});
test('rejects altered receipt, wrong workflow or wrong target',async()=>{
 const f=fixture(),store=await f.store;
 const candidate=await store.save('candidate',entry);
 assert.throws(()=>validateReceipt({...candidate,serviceId:'cps_other'},serviceId),/order_receipt_invalid/);
 f.run.path='.github/workflows/ci.yml';await assert.rejects(()=>store.latest(),/order_receipt_run/);
 f.run.path='.github/workflows/order-deploy.yml';f.comments[0].updated_at='2026-12-13T15:31:00Z';
 await assert.rejects(()=>store.latest(),/order_receipt_invalid/);
});

test('retained attempt-one receipt stays valid after a skipped rerun',async()=>{
 const f=fixture(),store=await f.store;
 const candidate=await store.save('candidate',entry);
 f.run.status='completed';f.run.conclusion='success';
 assert.deepEqual(await store.latest(),candidate);
 f.run.run_attempt=2;
 await assert.rejects(()=>store.latest(),/order_receipt_run/);
});
