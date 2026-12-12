import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {startConnectorLoop} from "../src/control-connector";
import {createApi,readinessFlight} from "../src/server";

test("external wake shares timer flight, rate limit and resumed wall clock",async()=>{
  let clock=100000,calls=0,resolveRun:()=>void=()=>{},rejectRun:()=>void=()=>{};
  let scheduled:()=>void=()=>{},delay=0,cancelled=0;
  const loop=startConnectorLoop(()=>{calls++;return new Promise<void>((resolve,reject)=>{
    resolveRun=resolve;rejectRun=()=>reject(Error("fixture"));
  });},{now:()=>clock,schedule:(ms,cb)=>{delay=ms;scheduled=cb;return ()=>{cancelled++;};}});
  const first=loop.runNow();assert.equal(first,loop.runNow());
  await Promise.resolve();assert.equal(calls,1);
  resolveRun();assert.equal(await first,true);assert.equal(delay,15000);
  for(let i=0;i<10;i++)assert.equal(await loop.runNow(),true);
  assert.equal(calls,1);
  clock+=100000;
  const resumed=loop.runNow();await Promise.resolve();assert.equal(calls,2);
  assert.ok(cancelled>0);rejectRun();assert.equal(await resumed,false);assert.equal(delay,30000);
  assert.equal(await loop.runNow(),false);assert.equal(calls,2);
  clock+=30000;scheduled();const third=loop.runNow();await Promise.resolve();assert.equal(calls,3);
  rejectRun();assert.equal(await third,false);assert.equal(delay,45000);
  clock+=45000;const fourth=loop.runNow();await Promise.resolve();resolveRun();assert.equal(await fourth,true);
  assert.equal(delay,15000);await loop.stop();assert.equal(await loop.runNow(),false);
});
test("readiness retries only read and shares unresolved work",async()=>{
  let calls=0,release:()=>void=()=>{};
  const check=readinessFlight(async()=>{
    calls++;if(calls===1)throw Error("fixture transport");
    await new Promise<void>(r=>{release=r;});
  },async()=>{});
  const a=check();assert.equal(a,check());
  for(let i=0;i<8;i++)await Promise.resolve();
  assert.equal(calls,2);assert.equal(check(),a);release();await a;
  const b=check();await Promise.resolve();assert.equal(calls,3);release();await b;
});
test("maintenance is input-free, isolated from business auth and recovery",async()=>{
  let count=0,ok=true,reads=0;
  const api=createApi(async()=>{reads++;},undefined,undefined,async()=>{count++;return ok;});
  api.listen(0,"127.0.0.1");await once(api,"listening");
  const addr=api.address();assert.ok(addr&&typeof addr!=="string");const base="http://127.0.0.1:"+addr.port;
  try{
    assert.equal((await fetch(base+"/maintenance/tick")).status,405);
    assert.equal((await fetch(base+"/maintenance/tick?owner=bad",{method:"POST"})).status,404);
    assert.equal((await fetch(base+"/maintenance/tick",{method:"POST",body:"{}"})).status,400);
    assert.equal((await fetch(base+"/maintenance/tick",{method:"POST",headers:{Authorization:"Bearer fixture"}})).status,400);
    assert.equal(count,0);
    const good=await fetch(base+"/maintenance/tick",{method:"POST"});assert.equal(good.status,200);assert.deepEqual(await good.json(),{status:"synced"});
    ok=false;const bad=await fetch(base+"/maintenance/tick",{method:"POST"});assert.equal(bad.status,503);
    assert.deepEqual(await bad.json(),{status:"retry"});assert.equal(count,2);
    assert.equal((await fetch(base+"/readyz")).status,200);assert.equal(reads,1);
    assert.equal((await fetch(base+"/healthz")).status,200);assert.equal(count,2);
  }finally{const closed=once(api,"close");api.close();api.closeAllConnections();await closed;}
  const recovery=createApi(async()=>{});recovery.listen(0,"127.0.0.1");await once(recovery,"listening");
  const a=recovery.address();assert.ok(a&&typeof a!=="string");
  try{assert.equal((await fetch("http://127.0.0.1:"+a.port+"/maintenance/tick",{method:"POST"})).status,404);}
  finally{const closed=once(recovery,"close");recovery.close();recovery.closeAllConnections();await closed;}
});
test("maintenance caps concurrent HTTP waiters",async()=>{
  let count=0,release:()=>void=()=>{};
  const held=new Promise<boolean>(r=>{release=()=>r(true);});
  const api=createApi(async()=>{},undefined,undefined,()=>{count++;return held;});
  api.listen(0,"127.0.0.1");await once(api,"listening");
  const a=api.address();assert.ok(a&&typeof a!=="string");const url="http://127.0.0.1:"+a.port+"/maintenance/tick";
  try{
    const reqs=[fetch(url,{method:"POST"}),fetch(url,{method:"POST"})];
    for(let i=0;i<100&&count<2;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(count,2);
    const excess=await fetch(url,{method:"POST"});assert.equal(excess.status,429);assert.equal(count,2);
    release();for(const x of await Promise.all(reqs))assert.equal(x.status,200);
  }finally{release();const closed=once(api,"close");api.close();api.closeAllConnections();await closed;}
});
