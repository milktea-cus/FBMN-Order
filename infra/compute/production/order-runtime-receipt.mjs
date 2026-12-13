// Persistent, non-secret Order runtime receipts on the existing master issue.
// The built-in job token writes only after an exact owner/main authorization.
// A caller cannot select a version by supplying an ID in a command.
const prefix='FBMN_ORDER_RUNTIME_RECEIPT_V1 ';
const repoId=1487165614,ownerId=301684921,botId=41898282;
const need=(ok,code='order_receipt_invalid')=>{if(!ok)throw Error(code);};
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const ver=v=>typeof v==='string'&&/^cpv_[a-z0-9]+$/.test(v);
const runId=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&Number.isSafeInteger(Number(v));
const fields=['candidate','creatorRunId','previousSource','predecessor','runId','schemaVersion','serviceId','source','stage','workflowSha'].sort().join(',');
export function validateReceipt(x,serviceId){
 need(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===fields&&x.schemaVersion===1&&
  x.serviceId===serviceId&&ver(x.candidate)&&ver(x.predecessor)&&x.candidate!==x.predecessor&&
  sha(x.source)&&sha(x.previousSource)&&x.source!==x.previousSource&&sha(x.workflowSha)&&
  runId(x.runId)&&runId(x.creatorRunId)&&['candidate','accepted','discarded'].includes(x.stage)&&
  (x.stage!=='candidate'||x.runId===x.creatorRunId&&x.workflowSha===x.source));
 return x;
}
function bot(c){return c?.user?.id===botId&&c.user.login==='github-actions[bot]'&&c.user.type==='Bot';}
function runProof(run,id,head,currentRun){
 need(run?.id===Number(id)&&run.head_sha===head&&run.head_branch==='main'&&run.event==='issue_comment'&&
  run.path==='.github/workflows/order-deploy.yml'&&run.run_attempt===1&&run.actor?.id===ownerId&&
  run.repository?.id===repoId&&run.head_repository?.id===repoId&&
  (run.status==='completed'&&['success','failure','cancelled','timed_out'].includes(run.conclusion)||id===currentRun&&run.status==='in_progress'),'order_receipt_run');
 return run;
}
export async function receiptStore(gh,{serviceId,currentRun,workflowSha}){
 need(runId(currentRun)&&sha(workflowSha));
 // Always verify the immutable attempt that actually authorized the write.
 // Rerunning a completed workflow changes its aggregate run metadata even
 // when the owner-only mutation job is skipped on every later attempt.
 const readRun=async(id,head)=>runProof(await gh('/actions/runs/'+id+'/attempts/1'),id,head,currentRun);
 async function verify(comment){
  need(bot(comment)&&Number.isSafeInteger(comment.id)&&comment.id>0&&typeof comment.body==='string'&&
   comment.body.startsWith(prefix)&&comment.body.length<=4096&&comment.created_at===comment.updated_at);
  let x;try{x=validateReceipt(JSON.parse(comment.body.slice(prefix.length)),serviceId);}catch{throw Error('order_receipt_invalid');}
  const run=await readRun(x.runId,x.workflowSha);
  const written=Date.parse(comment.created_at),started=Date.parse(run.run_started_at??run.created_at);
  need(Number.isFinite(written)&&Number.isFinite(started)&&written>=started&&
   (x.runId===currentRun||written<=Date.parse(run.updated_at)+120000),'order_receipt_run');
  if(x.creatorRunId!==x.runId)await readRun(x.creatorRunId,x.source);
  else need(x.workflowSha===x.source,'order_receipt_run');
  return x;
 }
 async function latest(){
  let last=null;
  for(let page=1;page<=100;page++){
   const rows=await gh('/issues/2/comments?per_page=100&page='+page);
   need(Array.isArray(rows)&&rows.length<=100,'order_receipt_list');
   for(const c of rows)if(bot(c)&&typeof c.body==='string'&&c.body.startsWith(prefix)&&(!last||c.id>last.id))last=c;
   if(rows.length<100)return last?verify(last):null;
  }
  throw Error('order_receipt_list');
 }
 async function save(stage,entry){
  const x=validateReceipt({...entry,schemaVersion:1,serviceId,stage,creatorRunId:entry.creatorRunId??currentRun,
   runId:currentRun,workflowSha},serviceId);
  // Readback before promotion/retirement; no overwrite of existing receipts.
  await readRun(currentRun,workflowSha);
  const body=prefix+JSON.stringify(x),comment=await gh('/issues/2/comments',{method:'POST',body:JSON.stringify({body})});
  need(bot(comment)&&Number.isSafeInteger(comment.id)&&comment.body===body,'order_receipt_write');
  const stored=await gh('/issues/comments/'+comment.id);
  need(stored.body===body,'order_receipt_write');
  return verify(stored);
 }
 return {latest,save};
}
