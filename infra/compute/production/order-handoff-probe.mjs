// Isolated Node HTTP probe. Only fixed classifications and status codes
// leave this child process, never response bodies, headers or credentials.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const pins=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const maxAttempts=16, requestTimeoutMs=8000, retryDelayMs=2000;
// At most two requests per recovery/old attempt and five per business
// attempt. Leave time for process startup, response parsing and final JSON.
export function orderProbeTimeoutMs(mode){
 const requests=mode==='business'?5:['old','recovery'].includes(mode)?2:0;
 if(!requests)throw Error('order_probe_input');
 return maxAttempts*requests*requestTimeoutMs+(maxAttempts-1)*retryDelayMs+15000;
}
const need=(v)=>{if(!v)throw Error('order_probe_input');};
const kinds=new Set(['ready','http','transport','content_type','body_size','json','proof','input','child']);
const stages=new Set(['input','readiness','commissioning','health','release','denied','paused','complete']);
export function validateProbeInput(x){
 need(x&&typeof x.base==='string'&&['old','recovery','business'].includes(x.mode));
 const u=new URL(x.base);
 need(u.origin===x.base&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.prisma\.(?:build|app)$/.test(u.hostname));
 need(x.mode==='old'?x.base===pins.origin:true);
 need(x.mode==='business'?/^[a-f0-9]{64}$/.test(x.key??''):x.key===undefined);
 need(x.expectedRevision===undefined||x.mode==='business'&&/^[a-f0-9]{40}$/.test(x.expectedRevision));
 need(x.expectedAccess===undefined||x.mode==='business'&&['paused','running'].includes(x.expectedAccess));
 return x;
}
function isReadiness502(result){
 return result?.stage==='readiness'&&result.kind==='http'&&result.status===502;
}
export function parseOrderProbeOutput(raw){
 try{
  const x=JSON.parse(raw);
  if(x&&Object.keys(x).sort().join(',')==='attempts,kind,readiness502s,stage,status'&&Number.isSafeInteger(x.attempts)&&x.attempts>=0&&x.attempts<=maxAttempts&&
   Number.isSafeInteger(x.readiness502s)&&x.readiness502s>=0&&x.readiness502s<=x.attempts&&
   (isReadiness502(x)?x.readiness502s>=1:x.readiness502s<x.attempts||x.attempts===0)&&
   kinds.has(x.kind)&&stages.has(x.stage)&&Number.isInteger(x.status)&&x.status>=0&&x.status<=599&&
   (x.kind!=='ready'||x.stage==='complete'&&x.status===200&&x.attempts>=1))return x;
 }catch{}
 return null;
}
async function readJson(base,path,headers,request){
 let status=0,reader;
 try{
  const r=await request(base+path,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(requestTimeoutMs),headers:{Accept:'application/json',...headers}});
  status=r.status;
  if(r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json'){
   // The non-JSON status is enough; do not read an unbounded HTML body.
   // An already failed response stream must still be classified as transport.
   await r.body?.cancel();return {status,kind:status===200?'content_type':'http'};
  }
  reader=r.body?.getReader();if(!reader)return {status,kind:'json'};
  const chunks=[];let size=0;
  for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>4096)return {status,kind:'body_size'};chunks.push(x.value);}
  let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return {status,kind:'json'};}
  return {status,kind:'json',value,revision:r.headers.get('x-tando-revision')};
 }catch{return {status,kind:'transport'};}
 finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
async function once(input,request){
 const {base,mode,key}=input;
 const businessRevision=input.expectedRevision??pins.sourceSha;
 async function check(stage,path,status,predicate,headers={}){
  const r=await readJson(base,path,headers,request);
  if(r.status===status&&r.kind==='json'&&predicate(r))return null;
  // A response stream can fail after its HTTP headers arrive. Preserve
  // transport/size errors instead of treating them as a completed HTTP probe.
  const kind=['transport','body_size'].includes(r.kind)?r.kind:
   r.status!==status&&r.status!==0?'http':r.kind==='json'?'proof':r.kind;
  return {stage,status:r.status,kind};
 }
 let fail=await check('readiness','/readyz',200,r=>r.value?.status==='ready');
 if(fail)return fail;
 if(mode!=='business'){
  fail=await check('commissioning','/api/v1/commissioning',200,r=>r.value?.status==='ready'&&r.value.instance==='fbmn-order'&&
    r.value.sourceSha===(mode==='old'?pins.oldSha:pins.sourceSha)&&r.value.schemaSha256===pins.schema&&r.value.businessEnabled===false);
  if(fail)return fail;
 }else{
  fail=await check('health','/healthz',200,r=>r.revision===businessRevision);
  if(fail)return fail;
  fail=await check('release','/api/v1/release-check',200,r=>r.value?.revision===businessRevision&&r.value.webPush==='ready',
   {Origin:pins.pages,'X-Tando-Client':'web','X-Tando-Push-Edge':key});
  if(fail)return fail;
  fail=await check('denied','/api/v1/release-check',403,r=>r.value?.error==='forbidden');
  if(fail)return fail;
  // Initial commissioning/maintenance expects a paused NPP. A compatible
  // update of an already active NPP instead proves the normal auth denial.
  const running=input.expectedAccess==='running';
  fail=await check('paused','/api/v1/me',running?401:503,r=>r.value?.error===(running?'unauthorized':'npp_paused'));
  if(fail)return fail;
 }
 return {stage:'complete',kind:'ready',status:200};
}
export async function verifyOrderReadiness(input,{request=fetch,pause=sleep}={}){
 validateProbeInput(input);
 let result,readiness502s=0;
 for(let attempts=1;attempts<=maxAttempts;attempts++){
  const outcome=await once(input,request);
  if(isReadiness502(outcome))readiness502s++;
  result={attempts,readiness502s,...outcome};
  if(result.kind==='ready')return result;
  if(attempts<maxAttempts)await pause(retryDelayMs);
 }
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 let result;
 try{result=await verifyOrderReadiness(JSON.parse(readFileSync(0,'utf8')));}
 catch{result={attempts:0,readiness502s:0,kind:'input',stage:'input',status:0};}
 console.log(JSON.stringify(result));
 if(result.kind!=='ready')process.exitCode=1;
}
