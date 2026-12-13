#!/usr/bin/env node
// Consume exactly the archive tested and uploaded by the successful main CI.
// No npm installs, package lifecycle scripts, or mutable cache in this job.
import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {context} from './prisma-inventory.mjs';
import {verifyMainCi} from './prisma-service-prepare.mjs';
import {validatePlan} from './first-schema-core.mjs';
const require=(ok,code)=>{if(!ok)throw Error(code);};
const hashFile=async path=>{const h=createHash('sha256');for await(const chunk of createReadStream(path))h.update(chunk);return h.digest('hex');};
// GitHub returns the most recent attempt of each job, including a successful
// producer carried forward by a partial rerun of a different job.
export function producerAttempt(payload,run,sha,instance){
 require(Array.isArray(payload?.jobs)&&payload.total_count===payload.jobs.length,'ci_artifact_jobs_incomplete');
 const allowed=instance==='fbmn-control'?['control']:['backend','scope'];
 const candidates=payload.jobs.filter(j=>allowed.includes(j.name)&&
  j.run_id===run.id&&j.head_sha===sha&&j.status==='completed'&&j.conclusion==='success'&&
  Number.isSafeInteger(j.run_attempt)&&j.run_attempt>=1&&j.run_attempt<=run.run_attempt&&
  j.steps?.filter(s=>s.name==='Retain exactly the tested production API and deployment SDK'&&s.status==='completed'&&s.conclusion==='success').length===1);
 require(candidates.length>0,'ci_artifact_producer_missing');
 const latest=Math.max(...candidates.map(j=>j.run_attempt));
 require(candidates.filter(j=>j.run_attempt===latest).length===1,'ci_artifact_producer_ambiguous');
 return latest;
}
async function main(env){
 const event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
 const operation=event.comment?.body==='/activate fbmn control '+env.GITHUB_SHA?'activate-business':event.comment?.body==='/provision fbmn platform '+env.GITHUB_SHA?'provision-platform':event.comment?.body==='/deploy fbmn auth '+env.GITHUB_SHA?'activate-auth':'deploy-api';
 const name=context(env,event,operation);
 return fetchVerifiedApiArchive(env,name);
}
// Cross-repository platform handoff calls this only after its independent
// owner/environment/target proof; the artifact checks are identical.
export async function fetchVerifiedApiArchive(env,name){
 const runs=await verifyMainCi(env,name);
 const run=runs[0];
 require(Number.isSafeInteger(run.id)&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>=1&&
  run.repository?.id===Number(env.GITHUB_REPOSITORY_ID)&&run.head_repository?.id===Number(env.GITHUB_REPOSITORY_ID)&&
  run.path==='.github/workflows/ci.yml','ci_artifact_run_mismatch');
 const api='https://api.github.com/repos/'+env.GITHUB_REPOSITORY;
 const auth={Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'};
 const jobs=await fetch(api+'/actions/runs/'+run.id+'/jobs?filter=latest&per_page=100',{headers:auth,redirect:'error',signal:AbortSignal.timeout(20000)});
 require(jobs.ok,'ci_artifact_jobs_failed');
 const attempt=producerAttempt(await jobs.json(),run,env.GITHUB_SHA,name);
 const artifactName='fbmn-production-api-'+env.GITHUB_SHA+'-'+attempt;
 const result=await fetch(api+'/actions/runs/'+run.id+'/artifacts?per_page=100',{headers:auth,redirect:'error',signal:AbortSignal.timeout(20000)});
 require(result.ok,'ci_artifact_list_failed');
 const payload=await result.json();
 require(Array.isArray(payload.artifacts)&&payload.total_count===payload.artifacts.length,'ci_artifact_list_incomplete');
 const matches=payload.artifacts.filter(a=>a.name===artifactName);
 require(matches.length===1,'ci_artifact_missing');
 const artifact=matches[0];
 require(Number.isSafeInteger(artifact.id)&&artifact.expired===false&&/^sha256:[a-f0-9]{64}$/.test(artifact.digest??'')&&
  Number.isSafeInteger(artifact.size_in_bytes)&&artifact.size_in_bytes>0&&artifact.size_in_bytes<=1073741824,'ci_artifact_metadata_invalid');
 // GitHub's documented artifact download redirects to a signed storage URL.
 // Authorization is sent ONLY to api.github.com, never to storage.
 const redirect=await fetch(api+'/actions/artifacts/'+artifact.id+'/zip',{headers:auth,redirect:'manual',signal:AbortSignal.timeout(20000)});
 const location=redirect.headers.get('location');
 require(redirect.status===302&&location,'ci_artifact_redirect_invalid');
 const target=new URL(location);
 // The signed redirect comes from the authenticated GitHub API. Accept its
 // HTTPS storage origin without guessing a cloud storage hostname; no GitHub
 // token is forwarded and the actual ZIP is checked against the API digest.
 require(target.protocol==='https:'&&!target.username&&!target.password&&!target.port,'ci_artifact_storage_invalid');
 const body=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(180000)});
 require(body.ok&&body.body,'ci_artifact_download_failed');
 const zip=join(env.RUNNER_TEMP,'fbmn-production-api-ci.zip');
 let size=0;
 const limited=async function*(source){for await(const chunk of source){size+=chunk.byteLength;require(size<=1073741824,'ci_artifact_size_invalid');yield chunk;}};
 await pipeline(Readable.fromWeb(body.body),limited,createWriteStream(zip,{flags:'wx'}));
 require('sha256:'+await hashFile(zip)===artifact.digest,'ci_artifact_digest_mismatch');
 const unpack=spawnSync('python3',['-c',[
  'import sys,zipfile,shutil',
  'from pathlib import Path',
  'with zipfile.ZipFile(sys.argv[1]) as z:',
  '    assert z.namelist() == ["fbmn-production-api.tar.gz"]',
  '    entry=z.getinfo("fbmn-production-api.tar.gz")',
  '    assert 0 < entry.file_size <= 1073741824',
  '    with z.open(entry) as src, open(sys.argv[2],"xb") as dst: shutil.copyfileobj(src,dst)',
 ].join('\n'),zip,join(env.RUNNER_TEMP,'fbmn-production-api.tar.gz')],{encoding:'utf8',timeout:180000});
 require(unpack.status===0,'ci_artifact_zip_invalid');
 const untar=spawnSync('tar',['--no-same-owner','--no-same-permissions','-xzf',join(env.RUNNER_TEMP,'fbmn-production-api.tar.gz'),'-C',env.RUNNER_TEMP],{encoding:'utf8',timeout:180000});
 require(untar.status===0,'ci_artifact_extract_failed');
 const plan=validatePlan(JSON.parse(readFileSync(join(env.RUNNER_TEMP,'fbmn-first-schema-plan.json'),'utf8')));
 require(plan.instance===name&&plan.sourceSha===env.GITHUB_SHA,'ci_artifact_source_mismatch');
 console.log('FBMN production API CI artifact verified: run '+run.id+', producer attempt '+attempt+', artifact '+artifact.id);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.env).catch(error=>{const code=error?.message;console.error('FBMN artifact refused: '+(/^ci_artifact_[a-z_]+$/.test(code??'')?code:'verification_failed'));process.exitCode=1;});
