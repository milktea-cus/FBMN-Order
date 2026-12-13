import {test} from 'node:test';
import assert from 'node:assert/strict';
import {producerAttempt} from './fetch-first-schema-ci.mjs';
const sha='a'.repeat(40),run={id:123,run_attempt:3};
const job=(name,attempt,conclusion='success',upload='success')=>({name,run_id:run.id,head_sha:sha,run_attempt:attempt,status:'completed',conclusion,steps:[{name:'Retain exactly the tested production API and deployment SDK',status:'completed',conclusion:upload}]});
const payload=jobs=>({jobs,total_count:jobs.length});
test('use actual successful artifact producer attempt after partial CI rerun',()=>{
 assert.equal(producerAttempt(payload([job('control',1),job('android',3)]),run,sha,'fbmn-control'),1);
 assert.equal(producerAttempt(payload([job('scope',2),job('backend',3,'skipped','skipped')]),run,sha,'fbmn-order'),2);
 assert.equal(producerAttempt(payload([job('scope',1,'success','skipped'),job('backend',3)]),run,sha,'fbmn-order'),3);
});
test('reject missing, failed, ambiguous or wrong-run producer',()=>{
 for(const jobs of [[],[job('control',3,'failure')],[job('control',3,'success','skipped')],[{...job('control',3),run_id:124}],[job('scope',3),job('backend',3)]]){
  assert.throws(()=>producerAttempt(payload(jobs),run,sha,jobs[0]?.name==='scope'?'fbmn-order':'fbmn-control'),/ci_artifact_producer_/);
 }
 assert.throws(()=>producerAttempt({jobs:[],total_count:1},run,sha,'fbmn-control'),/ci_artifact_jobs_incomplete/);
});
