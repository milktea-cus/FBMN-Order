import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";

const source=await readFile(new URL("../../apps/mobile/web/tando_auth.js",import.meta.url),"utf8");
const handle="web.customer1.12345678-1234-4234-8234-123456789abc";

function fixture() {
  let now=0,serial=0,held=true;
  const timers=new Map(), queue=[], calls=[], fences=[];
  const lock={
    request:async(name,{signal},work)=>{
      assert.equal(name,"tando-cookie-session-v1");
      if(held){
        await new Promise((resolve,reject)=>{
          if(signal.aborted){reject(Error("aborted"));return;}
          signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true});
          queue.push(()=>{if(!signal.aborted)resolve();});
        });
      }
      held=true;
      try{return await work();}finally{held=false;queue.shift()?.();}
    }
  };
  const context={isSecureContext:true,navigator:{locks:lock},location:{origin:"https://app.example.invalid"},
    URL,AbortController,TextDecoder,
    setTimeout:(fn,ms)=>{timers.set(++serial,{fn,at:now+ms});return serial;},
    clearTimeout:id=>timers.delete(id),
    fetch:async(url,init)=>{
      calls.push({path:url.pathname,headers:init.headers});
      if(url.pathname.endsWith("/logout")){
        return Response.json({ok:true,outcome:"superseded"});
      }
      return Response.json({session:handle});
    },
    tandoOfflineFence:(op,scope)=>fences.push([op,scope]),
    tandoOfflineRequest:async()=>JSON.stringify({state:"ok",value:"different_scope"}),
  };
  runInNewContext(source,context);
  return {request:context.tandoBrowserRequest,calls,fences,
    advance(ms){now+=ms;for(const [id,t] of timers){if(t.at<=now){timers.delete(id);t.fn();}}},
    release(){held=false;queue.shift()?.();}};
}

test("bound logout survives waiting behind a slow login without early cleanup acknowledgement",async()=>{
  const f=fixture();
  let completed=false;
  const result=f.request("/api/v1/auth/logout","POST","{}",handle).then(s=>{completed=true;return JSON.parse(s);});
  f.advance(60000);
  await Promise.resolve();
  assert.equal(completed,false);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.fences,[]);
  f.release();
  assert.deepEqual(await result,{status:200,body:{ok:true,outcome:"superseded"}});
  assert.deepEqual(f.fences,[["logout",handle]]);
  assert.equal(f.calls[0].headers["X-Tando-Login-Id"],handle.slice(-36));
});

test("session snapshot has the same bounded cleanup acquisition budget; ordinary requests still time out",async()=>{
  const f=fixture();
  const snapshot=f.request("/api/v1/auth/session","GET",null,null).then(JSON.parse);
  f.advance(60000);
  f.release();
  assert.deepEqual(await snapshot,{status:200,body:{session:handle}});
  const ordinary=fixture();
  const result=ordinary.request("/api/v1/me","GET",null,handle).then(JSON.parse);
  ordinary.advance(31000);
  assert.deepEqual(await result,{status:503,body:{error:"unavailable"}});
  assert.deepEqual(ordinary.calls,[]);
});
