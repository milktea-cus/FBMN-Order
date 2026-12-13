import test from 'node:test';
import assert from 'node:assert/strict';
// Exercise the exact source functions from a separate credential-free module.
// The guard itself is smoke-tested inside the compiled runtime artifact.
import {stableRevision,waitForStable} from './order-stable-routing.mjs';
const origin='https://order.prisma.build',revision='a'.repeat(40);
test('candidate waits for the exact stable source, not another live revision',async()=>{
 let reads=0,pauses=0;
 await waitForStable(origin,revision,{request:async(url,options)=>{
  assert.equal(url,origin+'/healthz');assert.equal(options.redirect,'error');
  return new Response('{}',{status:200,headers:{'x-tando-revision':++reads===3?revision:'b'.repeat(40)}});
 },pause:async()=>{pauses++;}});
 assert.equal(reads,3);assert.equal(pauses,2);
});
test('missing revision, transport error or non-200 never authorizes business startup',async()=>{
 for(const request of [async()=>new Response('{}',{status:200}),async()=>{throw Error('network');},
  async()=>new Response('{}',{status:503,headers:{'x-tando-revision':revision}})])
  assert.equal(await stableRevision(origin,revision,request),false);
});
