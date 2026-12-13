import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyOrderReadiness,parseOrderProbeOutput,orderProbeTimeoutMs} from './order-handoff-probe.mjs';
import {classifyOrderLogs,classifyOrderLogPage,readOrderLogs} from './order-handoff-logs.mjs';
const p=JSON.parse(readFileSync(new URL('./order-handoff-target.json',import.meta.url),'utf8'));
const fixture='https://candidate.sin.prisma.build';
const reply=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json',...headers}});
const recovery={status:'ready',instance:'fbmn-order',sourceSha:p.sourceSha,schemaSha256:p.schema,businessEnabled:false};
test('isolated HTTP probe retries and verifies exact recovery receipt',async()=>{
 let n=0;
 const r=await verifyOrderReadiness({base:fixture,mode:'recovery'},{pause:async()=>{},request:async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.deepEqual(opts.headers,{Accept:'application/json'});
  if(++n===1)throw Error('private transport detail');
  return url.endsWith('/readyz')?reply({status:'ready'}):reply(recovery);
 }});
 assert.deepEqual(r,{attempts:2,readiness502s:0,stage:'complete',kind:'ready',status:200});
 assert.deepEqual(parseOrderProbeOutput(JSON.stringify(r)),r);
});
test('wrong source, missing readiness and unsafe domains remain blocked',async()=>{
 const args={base:fixture,mode:'recovery'};
 for(const [request,stage,kind,status] of [
  [async()=>reply({status:'not_ready'},503),'readiness','http',503],
  [async()=>reply({status:'ready'}),'commissioning','proof',200],
  [async()=>new Response('upstream failure',{status:502}),'readiness','http',502],
  [async()=>new Response('x'.repeat(4097),{headers:{'Content-Type':'application/json'}}),'readiness','body_size',200],
 ]){
  const r=await verifyOrderReadiness(args,{request,pause:async()=>{}});
  assert.deepEqual(r,{attempts:16,readiness502s:stage==='readiness'&&kind==='http'&&status===502?16:0,stage,kind,status});
 }
 await assert.rejects(()=>verifyOrderReadiness({...args,base:'https://evil.example'},{request:()=>{throw Error('unexpected');}}));
 assert.equal(parseOrderProbeOutput('{"attempts":1,"kind":"ready","stage":"complete","status":200,"raw":"secret"}'),null);
});
test('retirement evidence counts every actual readiness 502, never mixed probe outcomes',async()=>{
 const args={base:fixture,mode:'recovery'},http502=()=>new Response('upstream failure',{status:502});
 const all=await verifyOrderReadiness(args,{request:async()=>http502(),pause:async()=>{}});
 assert.equal(all.readiness502s,16);
 assert.deepEqual(parseOrderProbeOutput(JSON.stringify(all)),all);
 for(const first of [
  async()=>{throw Error('fixture transport');},
  async()=>reply({},503),
  async()=>reply({status:'ready'}),
  async()=>new Response(new ReadableStream({start(c){c.error(Error('fixture interrupted body'));}}),
   {status:502,headers:{'Content-Type':'application/json'}}),
  async()=>new Response(new ReadableStream({start(c){c.error(Error('fixture interrupted HTML'));}}),
   {status:502,headers:{'Content-Type':'text/html'}}),
  async()=>new Response('x'.repeat(4097),{status:502,headers:{'Content-Type':'application/json'}})
 ]){
  let attempts=0;
  const mixed=await verifyOrderReadiness(args,{pause:async()=>{},request:async url=>{
   if(!url.endsWith('/readyz'))return reply({...recovery,sourceSha:'0'.repeat(40)});
   return ++attempts===1?first():http502();
  }});
  assert.deepEqual(mixed,{...all,readiness502s:15});
  assert.deepEqual(parseOrderProbeOutput(JSON.stringify(mixed)),mixed);
 }
 const interrupted=await verifyOrderReadiness(args,{pause:async()=>{},request:async()=>new Response(
  new ReadableStream({start(c){c.error(Error('fixture body interrupted'));}}),
  {status:502,headers:{'Content-Type':'application/json'}})});
 assert.deepEqual(interrupted,{attempts:16,readiness502s:0,stage:'readiness',status:502,kind:'transport'});
 for(const forged of [{...all,readiness502s:17},{...all,readiness502s:-1},{...all,readiness502s:0},
  {...all,kind:'transport'},{...all,stage:'commissioning'},{...all,readiness502s:undefined}]){
  assert.equal(parseOrderProbeOutput(JSON.stringify(forged)),null);
 }
});
test('business check verifies exact source, edge and pause fence',async()=>{
 const key='a'.repeat(64),input={base:fixture,mode:'business',key};
 const request=async(url,opts)=>{
  if(url.endsWith('/readyz'))return reply({status:'ready'});
  if(url.endsWith('/healthz'))return reply({status:'ok'},200,{'X-Tando-Revision':p.sourceSha});
  if(url.endsWith('/api/v1/me'))return reply({error:'npp_paused'},503);
  if(!opts.headers['X-Tando-Push-Edge'])return reply({error:'forbidden'},403);
  assert.equal(opts.headers['X-Tando-Push-Edge'],key);assert.equal(opts.headers.Origin,p.pages);
  return reply({revision:p.sourceSha,webPush:'ready'});
 };
 assert.deepEqual(await verifyOrderReadiness(input,{request,pause:async()=>{}}),{attempts:1,readiness502s:0,stage:'complete',kind:'ready',status:200});
 const r=await verifyOrderReadiness(input,{pause:async()=>{},request:async(u,o)=>u.endsWith('/api/v1/me')?reply({},200):request(u,o)});
 assert.deepEqual(r,{attempts:16,readiness502s:0,stage:'paused',kind:'http',status:200});
});
test('provider log inspection emits only fixed flags, with exact route and bounded response',async()=>{
 const token='private-token-never-print-12345678';
 const x=await readOrderLogs('cpv_fixture',token,async(url,o)=>{
  assert.equal(url,'https://api.prisma.io/v1/deployments/cpv_fixture/logs');assert.equal(o.redirect,'error');
  assert.equal(o.headers.Authorization,'Bearer '+token);
  return new Response('{"type":"log","message":"FBMN_ORDER_CONFIGURATION_REFUSED '+token+'"}\n{"type":"terminal","kind":"end"}\n');
 });
 assert.equal(x.kind,'classified');assert.equal(x.records,1);assert.equal(x.markers.configRefused,true);assert.equal(x.markers.runtimeRefused,false);
 assert.ok(!JSON.stringify(x).includes(token));
 assert.equal(classifyOrderLogs('FBMN_ORDER_RECOVERY_READY').recoveryReady,true);
 assert.deepEqual(await readOrderLogs('cpv_fixture',token,async()=>new Response(token,{status:403})),{status:403,kind:'http'});
 const big=await readOrderLogs('cpv_fixture',token,async()=>new Response('x'.repeat(300000)));
 assert.equal(big.truncated,true);
 await assert.rejects(()=>readOrderLogs('../unsafe',token));
});

test('caller deadline covers the full worst-case retry budget for each mode',()=>{
 assert.equal(orderProbeTimeoutMs('old'),301000);
 assert.equal(orderProbeTimeoutMs('recovery'),301000);
 assert.equal(orderProbeTimeoutMs('business'),685000);
 assert.throws(()=>orderProbeTimeoutMs('unknown'));
});
test('terminal provider errors and incomplete pages never report a successful log read',async()=>{
 const token='private-token-never-print-12345678';
 const terminal=JSON.stringify({type:'terminal',kind:'error',message:token});
 const log=JSON.stringify({type:'log',message:'FBMN_ORDER_CONFIGURATION_REFUSED'});
 assert.deepEqual(await readOrderLogs('cpv_fixture',token,async()=>new Response(log+'\n'+terminal+'\n')),
  {status:200,kind:'provider_error',truncated:false});
 const incomplete=classifyOrderLogPage(log+'\n',false);
 assert.equal(incomplete.kind,'incomplete');assert.equal(incomplete.markers.configRefused,true);
 assert.equal(classifyOrderLogPage(log+'\n{"type":"terminal"',true).kind,'incomplete');
 assert.equal(classifyOrderLogPage(log+'\n{"type":"terminal","kind":"end"}\n',false).kind,'classified');
});

test('business upgrade requires explicitly expected revision, without changing recovery pins',async()=>{
 const expectedRevision='c'.repeat(40),key='a'.repeat(64),input={base:fixture,mode:'business',key,expectedRevision};
 const request=async(url,opts)=>{
  if(url.endsWith('/readyz'))return reply({status:'ready'});
  if(url.endsWith('/healthz'))return reply({status:'ok'},200,{'x-tando-revision':expectedRevision});
  if(url.endsWith('/release-check'))return opts.headers['X-Tando-Push-Edge']?reply({revision:expectedRevision,webPush:'ready'}):reply({error:'forbidden'},403);
  return reply({error:'npp_paused'},503);
 };
 assert.equal((await verifyOrderReadiness(input,{request,pause:async()=>{}})).kind,'ready');
 assert.equal((await verifyOrderReadiness({...input,expectedRevision:p.sourceSha},{request,pause:async()=>{}})).stage,'health');
 await assert.rejects(()=>verifyOrderReadiness({base:fixture,mode:'recovery',expectedRevision},{request}));
});
